// A missão entre navegador e PC (AP04): uma tarefa com passos, aprovação e retomada. **Núcleo puro**:
// não chama ferramenta, não lê arquivo, não agenda. Quem chama passa o estado (pausa global,
// permissão, ambiente) e recebe uma decisão. A única E/S é a persistência no fim do arquivo
// (`salvar_em`, `carregar_de`). O estado vivo (`Missoes`) é carregado na partida (`carregar_na_partida`)
// e cada mudança sai por um gravador em thread única.
//
// Regras centrais:
// - a aprovação vale para o conteúdo visto (`impressao`); qualquer edição de escopo a tira;
// - pedido direto, pontual e autorizado começa na hora; sugestão e recorrência esperam aprovação;
// - `decidir_passo` roda antes de cada passo, na ordem fixa documentada nele;
// - efeito confirmado nunca se repete; efeito incerto é relido antes de qualquer nova tentativa.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewWindow};

use super::dose::{Clock, SystemClock};
use crate::mochi::guardas::canonico;
use crate::mochi::registry::{RiskLevel, ToolRegistry};
use crate::rotinas::modelo::Rotina;

/// Continuidade da missão (D4): onde ela pode rodar quando não está observando a tela.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Modo {
    SomenteNaSessao,
    SegundoPlanoLocal,
    NavegadorPessoal,
    NavegadorIsolado,
    PcDisponivel,
    ServidorFuturo,
}

impl Modo {
    /// Nome em pt-BR para a ficha e para as mensagens de parada.
    pub fn nome(self) -> &'static str {
        match self {
            Modo::SomenteNaSessao => "Somente na sessão",
            Modo::SegundoPlanoLocal => "Segundo plano local",
            Modo::NavegadorPessoal => "Navegador pessoal",
            Modo::NavegadorIsolado => "Navegador isolado",
            Modo::PcDisponivel => "PC disponível",
            Modo::ServidorFuturo => "Servidor futuro",
        }
    }

    /// Chave estável para a impressão: renomear o nome de tela não muda a aprovação.
    fn chave(self) -> &'static str {
        match self {
            Modo::SomenteNaSessao => "sessao",
            Modo::SegundoPlanoLocal => "segundo-plano",
            Modo::NavegadorPessoal => "navegador-pessoal",
            Modo::NavegadorIsolado => "navegador-isolado",
            Modo::PcDisponivel => "pc",
            Modo::ServidorFuturo => "servidor",
        }
    }
}

/// Por que a missão existe. Só `PedidoDireto` pontual e autorizado começa sozinho.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Origem {
    PedidoDireto,
    Sugestao,
    Recorrente,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Risco {
    Baixo,
    Medio,
    Alto,
}

impl Risco {
    fn chave(self) -> &'static str {
        match self {
            Risco::Baixo => "baixo",
            Risco::Medio => "medio",
            Risco::Alto => "alto",
        }
    }
}

/// Prefixo do destino que só lê. Qualquer outro destino é tratado como escrita.
const PREFIXO_LEITURA: &str = "leitura:";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Passo {
    pub id: String,
    pub ferramenta: String,
    pub risco: Risco,
    /// Para onde o passo vai. Destino de leitura começa com `leitura:`.
    pub destino: String,
    /// Só o chat pode executar (o agendador nunca se apresenta como chat).
    pub exclusivo_do_chat: bool,
    /// Manda algo para fora do PC, para outra pessoa ou serviço.
    pub envia_a_terceiros: bool,
    /// O que vai para a ferramenta. Entra na impressão: mudar um valor exige nova aprovação.
    #[serde(default = "sem_argumentos", skip_serializing_if = "sem_valor")]
    pub argumentos: Value,
}

pub(crate) fn sem_argumentos() -> Value {
    Value::Object(serde_json::Map::new())
}

fn sem_valor(argumentos: &Value) -> bool {
    argumentos
        .as_object()
        .is_some_and(serde_json::Map::is_empty)
}

impl Passo {
    /// Escreve ou digita: risco acima de baixo, ou destino que não é de leitura.
    pub(crate) fn escreve(&self) -> bool {
        self.risco != Risco::Baixo || !self.destino.starts_with(PREFIXO_LEITURA)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Missao {
    pub id: String,
    pub versao: u32,
    pub origem: Origem,
    pub modo: Modo,
    pub objetivo: String,
    pub fontes: Vec<String>,
    pub ferramentas_permitidas: Vec<String>,
    pub so_leitura: bool,
    pub passos: Vec<Passo>,
    /// A impressão que o dono aprovou por último.
    pub aprovada_impressao: Option<String>,
    pub pausada: bool,
    pub cancelada: bool,
}

// ── Aprovação ─────────────────────────────────────────────────────────────────

/// SHA-256 do conteúdo em forma canônica: é isto que o dono aprova. Não entram origem, aprovação,
/// pausa, cancelamento nem versão. Fontes e ferramentas entram na ordem recebida, então reordenar
/// também tira a aprovação (escolha conservadora).
pub fn impressao(m: &Missao) -> String {
    let corpo = json!({
        "objetivo": m.objetivo,
        "fontes": m.fontes,
        "ferramentas": m.ferramentas_permitidas,
        "so_leitura": m.so_leitura,
        "modo": m.modo.chave(),
        "passos": m.passos.iter().map(|p| {
            let mut v = json!({
                "id": p.id,
                "f": p.ferramenta,
                "r": p.risco.chave(),
                "d": p.destino,
                "c": p.exclusivo_do_chat,
                "t": p.envia_a_terceiros,
            });
            // Só entra quando usado: a impressão das missões antigas não muda.
            if !sem_valor(&p.argumentos) {
                v["a"] = p.argumentos.clone();
            }
            v
        }).collect::<Vec<_>>(),
    });
    let digest = ring::digest::digest(&ring::digest::SHA256, canonico(&corpo).as_bytes());
    digest.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// A impressão atual é a que o dono aprovou.
pub fn aprovada(m: &Missao) -> bool {
    m.aprovada_impressao.as_deref() == Some(impressao(m).as_str())
}

/// O clique "Aprovar": só vale para a impressão que o dono viu e para missão não cancelada.
pub fn aprovar(m: &mut Missao, impressao_vista: &str) -> Result<(), String> {
    if m.cancelada {
        return Err("A missão foi cancelada e não pode ser aprovada.".into());
    }
    if impressao(m) != impressao_vista {
        return Err("A missão mudou desde que você a viu. Revise e aprove de novo.".into());
    }
    m.aprovada_impressao = Some(impressao_vista.to_string());
    Ok(())
}

// ── Início ────────────────────────────────────────────────────────────────────

#[cfg_attr(not(test), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Inicio {
    Imediato,
    AguardaAprovacao,
    PlanoEmEtapas,
    /// A pergunta que muda a execução. Vem antes do plano: não se planeja sobre dado faltando.
    Perguntar(String),
}

/// Decide como a missão começa. Sugestão e recorrência nunca começam sem aprovação.
#[cfg_attr(not(test), allow(dead_code))]
pub fn iniciar(
    origem: Origem,
    recorrente: bool,
    complexa: bool,
    falta_info_decisiva: Option<String>,
    ja_autorizada: bool,
) -> Inicio {
    if origem != Origem::PedidoDireto || recorrente {
        return Inicio::AguardaAprovacao;
    }
    if let Some(pergunta) = falta_info_decisiva.filter(|p| !p.trim().is_empty()) {
        return Inicio::Perguntar(pergunta);
    }
    if complexa {
        return Inicio::PlanoEmEtapas;
    }
    if ja_autorizada {
        Inicio::Imediato
    } else {
        Inicio::AguardaAprovacao
    }
}

// ── Decisão por passo ─────────────────────────────────────────────────────────

/// Quem pede o passo. O agendador roda sem chat e nunca faz o que só o chat faz.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrigemChamada {
    Agendador,
    #[cfg_attr(not(test), allow(dead_code))]
    Chat,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decisao {
    Executar,
    PedirClique(String),
    PedirDecisaoDoDono(String),
    Parar(String),
    Negar(String),
}

/// Decide um passo. Roda antes de cada passo e na retomada. Ordem fixa: a primeira condição que
/// casa decide. `ambiente_ok` falso para a missão, sem trocar o modo.
pub fn decidir_passo(
    m: &Missao,
    passo: &Passo,
    origem_chamada: OrigemChamada,
    global_pausada: bool,
    permissao_vigente: bool,
    ambiente_ok: bool,
) -> Decisao {
    if global_pausada {
        return Decisao::Parar("A pausa global está ligada. Nenhum passo roda.".into());
    }
    if m.cancelada {
        return Decisao::Parar("A missão foi cancelada.".into());
    }
    if m.pausada {
        return Decisao::Parar("A missão está pausada.".into());
    }
    if !aprovada(m) {
        return Decisao::Negar("A versão atual da missão não tem a sua aprovação.".into());
    }
    if !permissao_vigente {
        return Decisao::Parar("Revalidar o acesso antes de continuar.".into());
    }
    if !ambiente_ok {
        return Decisao::Parar(format!(
            "O ambiente do modo {} não está disponível. O modo não foi trocado.",
            m.modo.nome()
        ));
    }
    if !m.ferramentas_permitidas.contains(&passo.ferramenta) {
        return Decisao::Negar(format!(
            "A ferramenta {} não está entre as permitidas nesta missão.",
            passo.ferramenta
        ));
    }
    if m.so_leitura && passo.escreve() {
        return Decisao::Parar(
            "Missão limitada à leitura: este passo escreve ou digita, então para aqui.".into(),
        );
    }
    if passo.exclusivo_do_chat && origem_chamada == OrigemChamada::Agendador {
        return Decisao::PedirClique("Abra a proposta no chat e confirme.".into());
    }
    if passo.envia_a_terceiros {
        return Decisao::PedirClique(
            "Envio a terceiros exige um clique específico neste passo.".into(),
        );
    }
    if passo.risco == Risco::Alto {
        return Decisao::PedirClique("Risco alto: confirme este passo.".into());
    }
    Decisao::Executar
}

// ── Efeito incerto e retomada ─────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EstadoEfeito {
    NaoTentado,
    Confirmado,
    /// Uma escrita caiu no meio (queda, timeout ou cancelamento). Pode ou não ter ocorrido.
    Incerto,
    ComprovadamenteAusente,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tentativa {
    pub passo_id: String,
    /// `missao:versao:fonte:evento`. Tentativas da mesma ocorrência compartilham a chave.
    pub chave: String,
    pub estado: EstadoEfeito,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Acao {
    AvancarSemRepetir,
    Revalidar,
    Reexecutar,
    PedirDecisaoDoDono,
}

/// O que fazer ao retomar, antes de reler a fonte. Efeito confirmado nunca se repete.
pub fn retomar(t: &Tentativa) -> Acao {
    match t.estado {
        EstadoEfeito::Confirmado => Acao::AvancarSemRepetir,
        EstadoEfeito::Incerto => Acao::Revalidar,
        EstadoEfeito::ComprovadamenteAusente | EstadoEfeito::NaoTentado => Acao::Reexecutar,
    }
}

/// Depois da releitura de um efeito incerto. `Some(false)` ainda pede nova decisão de `decidir_passo`
/// antes de reexecutar. `None` (a releitura não consegue provar) entrega a decisão ao dono.
/// Para os demais estados, vale `retomar`.
pub fn apos_releitura(t: &Tentativa, releitura: Option<bool>) -> Acao {
    if t.estado != EstadoEfeito::Incerto {
        return retomar(t);
    }
    match releitura {
        Some(true) => Acao::AvancarSemRepetir,
        Some(false) => Acao::Reexecutar,
        None => Acao::PedirDecisaoDoDono,
    }
}

/// Reserva a ocorrência antes do primeiro efeito. Devolve `true` se outra tentativa já a reservou.
pub fn ja_reservada(chaves: &mut Vec<String>, chave: &str) -> bool {
    if chaves.iter().any(|c| c == chave) {
        return true;
    }
    chaves.push(chave.to_string());
    false
}

/// A pauta só entra no documento escolhido, e só se ele ainda é o que estava na tela.
#[cfg_attr(not(test), allow(dead_code))]
pub fn verificar_destino(escolhido: &str, atual: &str) -> Result<(), String> {
    if escolhido.trim().is_empty() {
        return Err("Escolha o destino antes de inserir.".into());
    }
    if escolhido != atual {
        return Err(
            "O documento mudou antes da inserção. Nada foi escrito; confira o destino.".into(),
        );
    }
    Ok(())
}

// ── Continuidade, ficha e ciclo de vida ───────────────────────────────────────

/// Dias ativa sem prazo para propor revisão de utilidade.
pub const DIAS_PARA_REVISAR: u32 = 30;

/// O motivo do modo, em pt-BR, para a ficha.
pub fn motivo_do_modo(modo: Modo) -> &'static str {
    match modo {
        Modo::SomenteNaSessao => {
            "Só roda enquanto você inicia uma sessão. Aguarda a próxima sessão sua."
        }
        Modo::SegundoPlanoLocal => {
            "Continua consultas permitidas, sem observar a tela nem disputar o foco."
        }
        Modo::NavegadorPessoal => {
            "Usa o seu perfil pessoal já conectado, em aba própria e só nos domínios autorizados."
        }
        Modo::NavegadorIsolado => {
            "Lê sites públicos em perfil isolado, sem cookies pessoais nem rede privada."
        }
        Modo::PcDisponivel => "Faz operações locais autorizadas que não dependem da tela.",
        Modo::ServidorFuturo => "Depende de projeto e autorização próprios. Fora do piloto local.",
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ficha {
    pub objetivo: String,
    pub resultado_esperado: String,
    pub etapas: Vec<String>,
    pub modo: Modo,
    pub motivo_modo: String,
    pub permissoes: Vec<String>,
    pub proxima_execucao_ms: Option<i64>,
    /// "ativa", "pausada", "cancelada" ou "aguardando aprovação".
    pub estado: String,
    pub revisar_utilidade: bool,
}

fn estado_da_missao(m: &Missao) -> &'static str {
    if m.cancelada {
        "cancelada"
    } else if m.pausada {
        "pausada"
    } else if !aprovada(m) {
        "aguardando aprovação"
    } else {
        "ativa"
    }
}

pub fn montar_ficha(
    m: &Missao,
    resultado_esperado: &str,
    proxima_execucao_ms: Option<i64>,
    sem_prazo: bool,
    dias_ativa: u32,
) -> Ficha {
    Ficha {
        objetivo: m.objetivo.clone(),
        resultado_esperado: resultado_esperado.to_string(),
        etapas: m.passos.iter().map(|p| p.ferramenta.clone()).collect(),
        modo: m.modo,
        motivo_modo: motivo_do_modo(m.modo).to_string(),
        permissoes: m.ferramentas_permitidas.clone(),
        proxima_execucao_ms,
        estado: estado_da_missao(m).to_string(),
        revisar_utilidade: sem_prazo && dias_ativa >= DIAS_PARA_REVISAR,
    }
}

/// Pausa só esta missão. Cancelada não pausa nem volta.
pub fn pausar(m: &mut Missao) {
    if !m.cancelada {
        m.pausada = true;
    }
}

/// Retoma só com a aprovação da versão atual. Revogar a permissão na pausa é pego por `decidir_passo`.
pub fn retomar_missao(m: &mut Missao) -> Result<(), String> {
    if m.cancelada {
        return Err("A missão foi cancelada. Cancelar não volta.".into());
    }
    if !aprovada(m) {
        return Err("A versão atual precisa da sua aprovação antes de retomar.".into());
    }
    m.pausada = false;
    Ok(())
}

/// Irreversível: a missão não volta, nem retomada nem aprovada.
pub fn cancelar(m: &mut Missao) {
    m.cancelada = true;
}

// ── Persistência (AP04.7, parte pura) ─────────────────────────────────────────
//
// Grava, por missão: a versão aceita (o `Missao` inteiro), a impressão da aprovação, pausa e
// cancelamento, as reservas de efeito, os efeitos conhecidos com o estado de cada um e o último
// passo verificado. Não grava texto de mensagens nem nada além do que `Missao` já tem. A permissão
// nunca vai ao disco: volta como não vigente e só vale depois de revalidada pelo chamador.
// Na gravação, a poda (`podar_reservas`) tira as reservas que já não valem.

const ARQUIVO_MISSOES: &str = "missoes.json";

/// O que o chamador guarda de uma missão. `permissao_vigente` nunca vai ao disco: a carga a devolve
/// `false` e só o chamador a põe em `true`, depois de revalidar o acesso.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Registro {
    pub missao: Missao,
    /// Chaves `missao:versao:fonte:evento` já reservadas antes de um efeito (ver `ja_reservada`).
    #[serde(default)]
    pub reservas: Vec<String>,
    /// Efeitos conhecidos e o estado de cada um. Um incerto continua incerto após o reinício.
    #[serde(default)]
    pub tentativas: Vec<Tentativa>,
    /// Id do último passo cujo efeito foi verificado.
    #[serde(default)]
    pub ultimo_passo_verificado: Option<String>,
    /// Quando a missão foi cancelada (ms). Missão cancelada sem este dado (arquivo anterior) não
    /// passa pelo prazo da poda: fica como está.
    #[serde(default)]
    pub cancelada_em_ms: Option<i64>,
    #[serde(skip)]
    pub permissao_vigente: bool,
}

/// Pasta do estado de missões: a mesma do resto do pró-ativo.
pub fn dir() -> PathBuf {
    super::estado::dir()
}

/// Grava com o relógio do sistema. Poda as reservas antes (ver `podar_reservas`).
pub fn salvar_em(dir: &Path, registros: &[Registro]) -> bool {
    salvar_com_relogio(dir, registros, &SystemClock)
}

/// Grava todas as missões por um temporário e uma troca, depois de podar as reservas que já não
/// valem com o relógio dado. Falha deixa o arquivo anterior intacto.
pub fn salvar_com_relogio(dir: &Path, registros: &[Registro], relogio: &dyn Clock) -> bool {
    let podados = podar_reservas(registros, relogio.now_ms());
    serde_json::to_vec(&podados)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join(ARQUIVO_MISSOES), &bytes))
        .is_ok()
}

// ── Poda de reservas ──────────────────────────────────────────────────────────
//
// As reservas crescem a cada ocorrência. A poda roda na gravação e tira só o que já não segura
// decisão nenhuma. Nunca sai a reserva da versão atual nem a de um efeito incerto: repetir efeito
// é proibido, e o incerto ainda precisa ser relido.

/// Dias depois do cancelamento para podar as reservas de uma missão cancelada.
pub const DIAS_CANCELADA_PARA_PODAR: i64 = 30;

const DIA_MS: i64 = 86_400_000;

/// A versão que a chave `missao:versao:fonte:evento` declara. `None` se a chave não é desta missão
/// ou não se lê.
pub fn versao_da_chave(missao_id: &str, chave: &str) -> Option<u32> {
    chave
        .strip_prefix(missao_id)?
        .strip_prefix(':')?
        .split(':')
        .next()?
        .parse()
        .ok()
}

/// Devolve as missões com as reservas podadas. Sai: reserva de versão anterior à atual e, de missão
/// cancelada há `DIAS_CANCELADA_PARA_PODAR` dias ou mais, tudo o que não for da versão atual nem
/// incerto. Chave que não se lê fica, salvo em missão cancelada há tempo.
pub fn podar_reservas(registros: &[Registro], agora_ms: i64) -> Vec<Registro> {
    registros
        .iter()
        .map(|r| {
            let cancelada_ha_muito = r.missao.cancelada
                && r.cancelada_em_ms
                    .is_some_and(|quando| agora_ms - quando >= DIAS_CANCELADA_PARA_PODAR * DIA_MS);
            let incertas: Vec<&str> = r
                .tentativas
                .iter()
                .filter(|t| t.estado == EstadoEfeito::Incerto)
                .map(|t| t.chave.as_str())
                .collect();
            let reservas = r
                .reservas
                .iter()
                .filter(|reserva| {
                    let chave = reserva.as_str();
                    if incertas.contains(&chave) {
                        return true;
                    }
                    match versao_da_chave(&r.missao.id, chave) {
                        Some(versao) if versao == r.missao.versao => true,
                        Some(versao) if versao < r.missao.versao => false,
                        _ => !cancelada_ha_muito,
                    }
                })
                .cloned()
                .collect();
            Registro {
                reservas,
                ..r.clone()
            }
        })
        .collect()
}

/// Lê as missões. Arquivo ausente vira lista vazia; ilegível ou de formato errado (inclusive uma
/// missão com campo desconhecido) é guardado ao lado e vira lista vazia: nada roda. Ao carregar, a
/// aprovação só vale se a impressão recalculada bater com a gravada; senão a missão volta a aguardar
/// aprovação.
pub fn carregar_de(dir: &Path) -> Vec<Registro> {
    let path = dir.join(ARQUIVO_MISSOES);
    let lidos: Vec<Registro> = match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| {
            crate::tasks::store::guardar_ilegivel(&path);
            Vec::new()
        }),
        Err(e) => {
            if e.kind() != std::io::ErrorKind::NotFound {
                crate::tasks::store::guardar_ilegivel(&path);
            }
            Vec::new()
        }
    };
    lidos
        .into_iter()
        .map(|mut r| {
            if !aprovada(&r.missao) {
                r.missao.aprovada_impressao = None;
            }
            // O último passo verificado só conta se a missão ainda tem esse passo.
            let existe = r
                .ultimo_passo_verificado
                .as_ref()
                .is_some_and(|id| r.missao.passos.iter().any(|p| &p.id == id));
            if !existe {
                r.ultimo_passo_verificado = None;
            }
            r
        })
        .collect()
}

// ── Ligação ao ciclo do app ───────────────────────────────────────────────────
//
// Igual ao silêncio: `Missoes` é o único ponto de escrita do estado vivo. Cada mudança que altera
// algo devolve uma `FotoMissoes`, entregue ao gravador de thread única na ordem de chegada. O envio
// sai com a trava segura, para que a ordem de gravação seja a ordem das mudanças. Falha de gravação
// vira registro de log sem conteúdo e nunca bloqueia a UI. Os comandos expostos são só os da ficha (AP04.6, no fim do arquivo).

/// Missões vivas no app. Carregadas na partida; a permissão nunca vem do disco.
pub struct Missoes {
    dir: PathBuf,
    registros: Vec<Registro>,
}

/// O que vai ao disco: as missões no instante da mudança.
#[derive(Debug)]
pub struct FotoMissoes {
    dir: PathBuf,
    registros: Vec<Registro>,
}

impl FotoMissoes {
    /// Grava de forma síncrona. Falha vira `false`, e quem chamou registra sem conteúdo.
    pub fn gravar(&self) -> bool {
        salvar_em(&self.dir, &self.registros)
    }
}

impl Missoes {
    pub fn carregar(dir: PathBuf) -> Self {
        let registros = carregar_de(&dir);
        Self { dir, registros }
    }

    pub fn registros(&self) -> &[Registro] {
        &self.registros
    }

    /// Entra uma missão nova, ou substitui a que tem o mesmo id.
    pub fn adicionar(&mut self, registro: Registro) -> Option<FotoMissoes> {
        let antes = self.registros.clone();
        match self
            .registros
            .iter_mut()
            .find(|r| r.missao.id == registro.missao.id)
        {
            Some(atual) => *atual = registro,
            None => self.registros.push(registro),
        }
        self.foto_se_mudou(&antes)
    }

    /// Entra a missão de uma rotina. Enquanto a anterior, igual, ainda não terminou, não entra outra
    /// nem perde o que já foi feito; terminada, cancelada ou mudada, começa uma versão nova, sem aprovação.
    pub fn adicionar_de_rotina(&mut self, mut nova: Missao) -> Result<Option<FotoMissoes>, String> {
        if let Some(atual) = self.registros.iter().find(|r| r.missao.id == nova.id) {
            let terminou = atual.ultimo_passo_verificado.is_some()
                && atual.ultimo_passo_verificado.as_deref()
                    == atual.missao.passos.last().map(|p| p.id.as_str());
            if !atual.missao.cancelada && !terminou && impressao(&atual.missao) == impressao(&nova)
            {
                return Err("Esta rotina já tem uma missão em andamento.".into());
            }
            nova.versao = atual.missao.versao.saturating_add(1);
        }
        Ok(self.adicionar(Registro {
            missao: nova,
            reservas: Vec::new(),
            tentativas: Vec::new(),
            ultimo_passo_verificado: None,
            cancelada_em_ms: None,
            permissao_vigente: false,
        }))
    }

    pub fn aprovar(
        &mut self,
        id: &str,
        impressao_vista: &str,
    ) -> Result<Option<FotoMissoes>, String> {
        self.mudar(id, |r| aprovar(&mut r.missao, impressao_vista))
    }

    pub fn pausar(&mut self, id: &str) -> Result<Option<FotoMissoes>, String> {
        self.mudar(id, |r| {
            pausar(&mut r.missao);
            Ok(())
        })
    }

    pub fn retomar(&mut self, id: &str) -> Result<Option<FotoMissoes>, String> {
        self.mudar(id, |r| retomar_missao(&mut r.missao))
    }

    /// Cancela e guarda o instante, para a poda. Cancelar de novo não move o instante.
    pub fn cancelar(&mut self, id: &str, agora_ms: i64) -> Result<Option<FotoMissoes>, String> {
        self.mudar(id, |r| {
            cancelar(&mut r.missao);
            if r.cancelada_em_ms.is_none() {
                r.cancelada_em_ms = Some(agora_ms);
            }
            Ok(())
        })
    }

    /// Reserva a ocorrência antes do efeito. O primeiro valor diz se outra tentativa já a reservou.
    pub fn reservar(
        &mut self,
        id: &str,
        chave: &str,
    ) -> Result<(bool, Option<FotoMissoes>), String> {
        let mut ja_existia = false;
        let foto = self.mudar(id, |r| {
            ja_existia = ja_reservada(&mut r.reservas, chave);
            Ok(())
        })?;
        Ok((ja_existia, foto))
    }

    /// Guarda o efeito de um passo. Mesmo passo e mesma chave atualizam o estado, sem duplicar.
    pub fn registrar_tentativa(
        &mut self,
        id: &str,
        tentativa: Tentativa,
    ) -> Result<Option<FotoMissoes>, String> {
        self.mudar(id, |r| {
            let atual = r
                .tentativas
                .iter_mut()
                .find(|t| t.passo_id == tentativa.passo_id && t.chave == tentativa.chave);
            match atual {
                Some(t) => *t = tentativa,
                None => r.tentativas.push(tentativa),
            }
            Ok(())
        })
    }

    /// Último passo com efeito verificado. Só entra se a missão ainda tem esse passo.
    pub fn registrar_ultimo_passo(
        &mut self,
        id: &str,
        passo_id: &str,
    ) -> Result<Option<FotoMissoes>, String> {
        self.mudar(id, |r| {
            if !r.missao.passos.iter().any(|p| p.id == passo_id) {
                return Err("O passo não existe nesta missão.".to_string());
            }
            r.ultimo_passo_verificado = Some(passo_id.to_string());
            Ok(())
        })
    }

    /// Aplica uma mudança a uma missão. Sem diferença, não há o que gravar.
    fn mudar(
        &mut self,
        id: &str,
        f: impl FnOnce(&mut Registro) -> Result<(), String>,
    ) -> Result<Option<FotoMissoes>, String> {
        let antes = self.registros.clone();
        let registro = self
            .registros
            .iter_mut()
            .find(|r| r.missao.id == id)
            .ok_or_else(|| "Missão desconhecida.".to_string())?;
        f(registro)?;
        Ok(self.foto_se_mudou(&antes))
    }

    fn foto_se_mudou(&self, antes: &[Registro]) -> Option<FotoMissoes> {
        (self.registros.as_slice() != antes).then(|| FotoMissoes {
            dir: self.dir.clone(),
            registros: self.registros.clone(),
        })
    }
}

/// Gravador único, igual ao do silêncio: uma thread, na ordem de chegada, sem timer. Se a thread não
/// subir, cada foto vira registro de falha, sem afetar o resto do app.
static GRAVADOR: LazyLock<Option<Sender<FotoMissoes>>> = LazyLock::new(|| {
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new()
        .name("proativo-missao".into())
        .spawn(move || laco_de_gravacao(rx))
        .ok()
        .map(|_| tx)
});

/// Grava cada foto na ordem de chegada, até o canal fechar. Assim a última mudança é a que fica.
fn laco_de_gravacao(rx: Receiver<FotoMissoes>) {
    for foto in rx {
        if !foto.gravar() {
            registrar_falha();
        }
    }
}

fn registrar_falha() {
    crate::log::line("proativo: não foi possível gravar as missões");
}

fn enviar_para_gravacao(foto: FotoMissoes) {
    let enviada = GRAVADOR.as_ref().is_some_and(|tx| tx.send(foto).is_ok());
    if !enviada {
        registrar_falha();
    }
}

/// Estado vivo das missões do app. A trava é folha: nunca se toma outra trava com ela segura.
static MISSOES: LazyLock<Mutex<Missoes>> = LazyLock::new(|| Mutex::new(Missoes::carregar(dir())));

pub(crate) fn trancar() -> MutexGuard<'static, Missoes> {
    MISSOES.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) fn gravar_depois(foto: Option<FotoMissoes>) {
    if let Some(foto) = foto {
        enviar_para_gravacao(foto);
    }
}

/// Carrega as missões salvas. Chamado uma vez na partida (`setup` do app), antes de qualquer mudança.
pub fn carregar_na_partida() {
    LazyLock::force(&MISSOES);
    super::broker::avisar_pendentes();
}

/// Reserva a ocorrência no estado vivo. Devolve `true` se ela já estava reservada.
pub fn reservar_no_app(id: &str, chave: &str) -> Result<bool, String> {
    let mut missoes = trancar();
    let (ja_existia, foto) = missoes.reservar(id, chave)?;
    gravar_depois(foto);
    Ok(ja_existia)
}

pub fn registrar_tentativa_no_app(id: &str, tentativa: Tentativa) -> Result<(), String> {
    let mut missoes = trancar();
    let foto = missoes.registrar_tentativa(id, tentativa)?;
    gravar_depois(foto);
    Ok(())
}

pub fn registrar_ultimo_passo_no_app(id: &str, passo_id: &str) -> Result<(), String> {
    let mut missoes = trancar();
    let foto = missoes.registrar_ultimo_passo(id, passo_id)?;
    gravar_depois(foto);
    Ok(())
}

// ── Ficha e comandos do Hub (AP04.6) ──────────────────────────────────────────
//
// O Hub recebe a ficha sem conteúdo: objetivo, nome das ferramentas das etapas, progresso, modo com
// o motivo, permissões, estado e a impressão a aprovar. Não sai destino, argumento nem texto de
// mensagem. Os comandos só aceitam a janela do Hub; toda mudança passa por `Missoes` e pela mesma
// trava e gravador do resto do módulo.

/// Ficha de uma missão como o Hub a recebe. Não tem destino, argumento nem texto de mensagem.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FichaPublica {
    pub id: String,
    pub objetivo: String,
    /// Vazio enquanto a missão não guarda um resultado esperado próprio.
    pub resultado_esperado: String,
    /// Nome de cada ferramenta da missão, na ordem dos passos.
    pub etapas: Vec<String>,
    /// Passos até o último com efeito verificado, e o total.
    pub progresso_feitos: usize,
    pub progresso_total: usize,
    pub modo: Modo,
    pub motivo_modo: String,
    pub permissoes: Vec<String>,
    pub proxima_execucao_ms: Option<i64>,
    pub estado: String,
    pub revisar_utilidade: bool,
    /// A impressão do conteúdo atual. Aprovar devolve esta mesma impressão.
    pub impressao: String,
}

/// A ficha de uma missão. Sem prazo e sem data de criação no modelo, então a revisão de utilidade
/// fica desligada até o modelo guardar essas informações.
pub fn ficha_publica(r: &Registro) -> FichaPublica {
    let m = &r.missao;
    let base = montar_ficha(m, "", None, true, 0);
    let feitos = r
        .ultimo_passo_verificado
        .as_ref()
        .and_then(|id| m.passos.iter().position(|p| &p.id == id))
        .map_or(0, |i| i + 1);
    FichaPublica {
        id: m.id.clone(),
        objetivo: base.objetivo,
        resultado_esperado: base.resultado_esperado,
        etapas: base.etapas,
        progresso_feitos: feitos,
        progresso_total: m.passos.len(),
        modo: base.modo,
        motivo_modo: base.motivo_modo,
        permissoes: base.permissoes,
        proxima_execucao_ms: base.proxima_execucao_ms,
        estado: base.estado,
        revisar_utilidade: base.revisar_utilidade,
        impressao: impressao(m),
    }
}

/// Ferramentas que só leem. Fora desta lista, o passo conta como alteração e pede clique próprio.
fn so_le(ferramenta: &str) -> bool {
    matches!(
        ferramenta,
        "ping"
            | crate::tasks::ferramentas::BUSCAR_ID
            | crate::computer_use::leitura::ID
            | crate::web::leitura::ID
    )
}

/// A missão de uma rotina aprovada: os mesmos passos e valores, sem herdar a aprovação da rotina.
fn missao_de_rotina(rotina: &Rotina, registro: &ToolRegistry) -> Result<Missao, String> {
    if !rotina.aprovada() {
        return Err("Aprove a rotina antes de acompanhar como missão.".into());
    }
    let mut passos = Vec::with_capacity(rotina.passos.len());
    let mut ferramentas_permitidas: Vec<String> = Vec::new();
    for (i, p) in rotina.passos.iter().enumerate() {
        let n = i + 1;
        let definicao = registro
            .definition(&p.ferramenta)
            .filter(|_| crate::rotinas::modelo::pode_ser_passo_de_rotina(&p.ferramenta))
            .ok_or_else(|| format!("Passo {n}: ferramenta desconhecida ou desligada."))?;
        let risco = match definicao.risk {
            RiskLevel::Low => Risco::Baixo,
            RiskLevel::Medium => Risco::Medio,
            RiskLevel::High => Risco::Alto,
        };
        let prefixo = if so_le(&p.ferramenta) {
            PREFIXO_LEITURA
        } else {
            "acao:"
        };
        if !ferramentas_permitidas.contains(&p.ferramenta) {
            ferramentas_permitidas.push(p.ferramenta.clone());
        }
        passos.push(Passo {
            id: format!("p{n}"),
            ferramenta: p.ferramenta.clone(),
            risco,
            destino: format!("{prefixo}local"),
            exclusivo_do_chat: false,
            envia_a_terceiros: p.ferramenta == crate::web::acao::ID_ENVIO,
            argumentos: p.argumentos.clone(),
        });
    }
    let so_leitura = passos.iter().all(|p| !p.escreve());
    Ok(Missao {
        id: format!("ms-{}", rotina.id),
        versao: 1,
        origem: Origem::PedidoDireto,
        modo: if so_leitura {
            Modo::SegundoPlanoLocal
        } else {
            Modo::PcDisponivel
        },
        objetivo: rotina.nome.clone(),
        fontes: Vec::new(),
        ferramentas_permitidas,
        so_leitura,
        passos,
        aprovada_impressao: None,
        pausada: false,
        cancelada: false,
    })
}

/// Botão "Acompanhar como missão" de uma rotina aprovada. A missão nasce esperando a aprovação do dono.
#[tauri::command]
pub fn proativo_missao_de_rotina(
    window: WebviewWindow,
    runtime: tauri::State<'_, crate::mochi::MochiRuntime>,
    id: String,
    impressao: String,
) -> Result<Vec<FichaPublica>, String> {
    crate::window_guard::only_hub(&window)?;
    let rotina = crate::rotinas::rotinas_em_memoria()
        .into_iter()
        .find(|r| r.id == id)
        .ok_or("Esta rotina não existe mais.")?;
    if rotina.impressao() != impressao {
        return Err("A rotina mudou desde que você a viu. Revise e tente de novo.".into());
    }
    let nova = missao_de_rotina(&rotina, &runtime.registry)?;
    let missao_id = nova.id.clone();
    let foto = trancar().adicionar_de_rotina(nova)?;
    gravar_depois(foto);
    // Pedidos da versão anterior não valem mais.
    super::broker::limpar_confirmacoes_missao(&missao_id);
    let app = window.app_handle();
    super::broker::avisar_pendentes_no_app(Some(app));
    super::broker::emitir_missoes_changed(app);
    Ok(trancar().registros().iter().map(ficha_publica).collect())
}

/// Ação que o Hub pede sobre uma missão. Cancelar é confirmado no front, em dois cliques.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AcaoMissao {
    Aprovar,
    Pausar,
    Retomar,
    Cancelar,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct PedidoMissao {
    pub id: String,
    pub acao: AcaoMissao,
    /// Obrigatória em `Aprovar`: a impressão que o dono viu na ficha.
    #[serde(default)]
    pub impressao: Option<String>,
}

/// Aplica o pedido ao estado vivo. Aprovar exige a impressão vista; retomar exige a aprovação da
/// versão atual (núcleo); cancelar é irreversível. Devolve a foto a gravar, se algo mudou.
pub fn aplicar_acao(
    missoes: &mut Missoes,
    pedido: &PedidoMissao,
    agora_ms: i64,
) -> Result<Option<FotoMissoes>, String> {
    match pedido.acao {
        AcaoMissao::Aprovar => {
            let vista = pedido
                .impressao
                .as_deref()
                .ok_or_else(|| "Revise a missão antes de aprovar.".to_string())?;
            missoes.aprovar(&pedido.id, vista)
        }
        AcaoMissao::Pausar => missoes.pausar(&pedido.id),
        AcaoMissao::Retomar => missoes.retomar(&pedido.id),
        AcaoMissao::Cancelar => missoes.cancelar(&pedido.id, agora_ms),
    }
}

/// Fichas de todas as missões do app, para o Hub. Só leitura.
#[tauri::command]
pub fn proativo_missoes(window: WebviewWindow) -> Result<Vec<FichaPublica>, String> {
    crate::window_guard::only_hub(&window)?;
    super::broker::avisar_pendentes_no_app(Some(window.app_handle()));
    let missoes = trancar();
    Ok(missoes.registros().iter().map(ficha_publica).collect())
}

/// Pausar, retomar, cancelar ou aprovar uma missão. Devolve as fichas depois da mudança.
#[tauri::command]
pub fn proativo_missao_acao(
    app: AppHandle,
    window: WebviewWindow,
    pedido: PedidoMissao,
) -> Result<Vec<FichaPublica>, String> {
    crate::window_guard::only_hub(&window)?;
    let (foto, fichas) = {
        let mut missoes = trancar();
        let foto = aplicar_acao(&mut missoes, &pedido, SystemClock.now_ms())?;
        let fichas: Vec<FichaPublica> = missoes.registros().iter().map(ficha_publica).collect();
        (foto, fichas)
    };
    let mudou = foto.is_some();
    gravar_depois(foto);
    match pedido.acao {
        AcaoMissao::Aprovar | AcaoMissao::Retomar => {
            super::coordenador::disparar_missao(&app, &pedido.id);
        }
        AcaoMissao::Pausar | AcaoMissao::Cancelar => {
            super::broker::limpar_confirmacoes_missao(&pedido.id);
        }
    }
    if mudou {
        super::broker::emitir_missoes_changed(&app);
    }
    Ok(fichas)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proativo::dose::tests::FakeClock;

    fn passo(id: &str, ferramenta: &str, risco: Risco, destino: &str) -> Passo {
        Passo {
            id: id.into(),
            ferramenta: ferramenta.into(),
            risco,
            destino: destino.into(),
            exclusivo_do_chat: false,
            argumentos: sem_argumentos(),
            envia_a_terceiros: false,
        }
    }

    fn missao() -> Missao {
        Missao {
            id: "ms-1".into(),
            versao: 1,
            origem: Origem::PedidoDireto,
            modo: Modo::NavegadorIsolado,
            objetivo: "Ler a pauta sintética da reunião".into(),
            fontes: vec!["pauta-local".into()],
            ferramentas_permitidas: vec!["pagina_ler".into()],
            so_leitura: false,
            passos: vec![passo("p1", "pagina_ler", Risco::Baixo, "leitura:pauta")],
            aprovada_impressao: None,
            pausada: false,
            cancelada: false,
        }
    }

    fn aprovar_atual(m: &mut Missao) {
        let imp = impressao(m);
        aprovar(m, &imp).unwrap();
    }

    fn decidir(m: &Missao, p: &Passo, origem: OrigemChamada) -> Decisao {
        decidir_passo(m, p, origem, false, true, true)
    }

    #[test]
    fn pedido_direto_pontual_autorizado_comeca_imediatamente() {
        assert_eq!(
            iniciar(Origem::PedidoDireto, false, false, None, true),
            Inicio::Imediato
        );
        assert_eq!(
            iniciar(Origem::PedidoDireto, false, false, None, false),
            Inicio::AguardaAprovacao
        );
    }

    #[test]
    fn sugestao_aguarda_aceite() {
        assert_eq!(
            iniciar(Origem::Sugestao, false, false, None, true),
            Inicio::AguardaAprovacao
        );
        let m = Missao {
            origem: Origem::Sugestao,
            ..missao()
        };
        assert!(matches!(
            decidir(&m, &m.passos[0], OrigemChamada::Chat),
            Decisao::Negar(_)
        ));
    }

    #[test]
    fn pedido_recorrente_nao_agenda_antes_da_aprovacao() {
        assert_eq!(
            iniciar(Origem::PedidoDireto, true, false, None, true),
            Inicio::AguardaAprovacao
        );
        let mut m = Missao {
            origem: Origem::Recorrente,
            ..missao()
        };
        assert!(matches!(
            decidir(&m, &m.passos[0], OrigemChamada::Agendador),
            Decisao::Negar(_)
        ));
        aprovar_atual(&mut m);
        assert_eq!(
            decidir(&m, &m.passos[0], OrigemChamada::Agendador),
            Decisao::Executar
        );
    }

    #[test]
    fn edicao_de_escopo_invalida_a_aprovacao() {
        let mut m = missao();
        aprovar_atual(&mut m);
        let imp_antiga = impressao(&m);
        assert!(aprovada(&m));
        assert_eq!(imp_antiga.len(), 64);

        // Pausa, cancelamento e versão não mudam o conteúdo aprovado.
        pausar(&mut m);
        m.versao = 2;
        assert!(aprovada(&m));

        // Cada edição de escopo tira a aprovação.
        let edicoes: Vec<fn(&mut Missao)> = vec![
            |m: &mut Missao| m.objetivo.push_str(" e a do fim"),
            |m: &mut Missao| m.fontes.push("outra-fonte".into()),
            |m: &mut Missao| m.ferramentas_permitidas.push("editor_inserir".into()),
            |m: &mut Missao| m.passos[0].destino = "leitura:outra".into(),
            |m: &mut Missao| m.modo = Modo::PcDisponivel,
            |m: &mut Missao| m.so_leitura = true,
            |m: &mut Missao| {
                m.passos
                    .push(passo("p2", "pagina_ler", Risco::Baixo, "leitura:x"))
            },
        ];
        for editar in edicoes {
            let mut editada = m.clone();
            editar(&mut editada);
            assert!(!aprovada(&editada));
            // A aprovação antiga não vale para o conteúdo editado.
            assert!(aprovar(&mut editada, &imp_antiga).is_err());
        }
    }

    #[test]
    fn retomada_com_permissao_vencida_para_e_nao_age() {
        let mut m = missao();
        aprovar_atual(&mut m);
        pausar(&mut m);
        retomar_missao(&mut m).unwrap();
        let p = m.passos[0].clone();
        // Com a permissão vigente o passo rodaria; sem ela, para antes de qualquer ação.
        assert_eq!(
            decidir_passo(&m, &p, OrigemChamada::Chat, false, true, true),
            Decisao::Executar
        );
        let d = decidir_passo(&m, &p, OrigemChamada::Chat, false, false, true);
        let Decisao::Parar(motivo) = d else {
            panic!("esperava Parar, veio {d:?}");
        };
        assert!(motivo.to_lowercase().contains("revalidar o acesso"));
    }

    #[test]
    fn efeito_confirmado_nunca_repete() {
        let t = Tentativa {
            passo_id: "p1".into(),
            chave: "ms-1:1:pauta-local:reuniao-1".into(),
            estado: EstadoEfeito::Confirmado,
        };
        assert_eq!(retomar(&t), Acao::AvancarSemRepetir);
        assert_eq!(apos_releitura(&t, Some(false)), Acao::AvancarSemRepetir);
        assert_eq!(apos_releitura(&t, None), Acao::AvancarSemRepetir);
    }

    #[test]
    fn queda_apos_digitar_incerto_revalida_e_sem_prova_pede_o_dono() {
        let t = Tentativa {
            passo_id: "p2".into(),
            chave: "ms-1:1:editor:reuniao-1".into(),
            estado: EstadoEfeito::Incerto,
        };
        assert_eq!(retomar(&t), Acao::Revalidar);
        assert_eq!(apos_releitura(&t, None), Acao::PedirDecisaoDoDono);
        assert_eq!(apos_releitura(&t, Some(true)), Acao::AvancarSemRepetir);
        assert_eq!(apos_releitura(&t, Some(false)), Acao::Reexecutar);
    }

    #[test]
    fn sem_efeito_confirmado_a_retomada_reexecuta() {
        for estado in [
            EstadoEfeito::NaoTentado,
            EstadoEfeito::ComprovadamenteAusente,
        ] {
            let t = Tentativa {
                passo_id: "p2".into(),
                chave: "ms-1:1:editor:reuniao-1".into(),
                estado,
            };
            assert_eq!(retomar(&t), Acao::Reexecutar);
        }
    }

    #[test]
    fn missao_so_leitura_para_antes_de_digitar_mesmo_com_editor_autorizado() {
        let mut m = missao();
        m.ferramentas_permitidas.push("editor_inserir".into());
        let editor = passo("p2", "editor_inserir", Risco::Medio, "editor:rascunho");
        m.passos.push(editor.clone());
        aprovar_atual(&mut m);
        // No cotidiano, o editor autorizado roda.
        assert_eq!(decidir(&m, &editor, OrigemChamada::Chat), Decisao::Executar);

        // Limitada à leitura: para antes de digitar, mesmo com o editor autorizado.
        m.so_leitura = true;
        aprovar_atual(&mut m);
        let d = decidir(&m, &editor, OrigemChamada::Chat);
        let Decisao::Parar(motivo) = d else {
            panic!("esperava Parar, veio {d:?}");
        };
        assert!(motivo.contains("limitada à leitura"));
        // A leitura continua permitida.
        assert_eq!(
            decidir(&m, &m.passos[0], OrigemChamada::Chat),
            Decisao::Executar
        );
    }

    #[test]
    fn revogar_na_pausa_vale_na_retomada() {
        let mut m = missao();
        aprovar_atual(&mut m);
        pausar(&mut m);
        let p = m.passos[0].clone();
        assert!(matches!(
            decidir(&m, &p, OrigemChamada::Chat),
            Decisao::Parar(_)
        ));
        // A permissão é revogada durante a pausa.
        retomar_missao(&mut m).unwrap();
        let d = decidir_passo(&m, &p, OrigemChamada::Chat, false, false, true);
        assert!(matches!(d, Decisao::Parar(ref motivo) if motivo.contains("Revalidar")));
    }

    #[test]
    fn missao_ampla_ainda_exige_clique_antes_de_enviar_a_terceiros() {
        let mut m = missao();
        m.ferramentas_permitidas.push("email_enviar".into());
        let envio = Passo {
            envia_a_terceiros: true,
            ..passo("p2", "email_enviar", Risco::Baixo, "terceiros:contato")
        };
        m.passos.push(envio.clone());
        aprovar_atual(&mut m);
        assert!(!m.so_leitura);
        assert!(matches!(
            decidir(&m, &envio, OrigemChamada::Chat),
            Decisao::PedirClique(_)
        ));
        assert!(matches!(
            decidir(&m, &envio, OrigemChamada::Agendador),
            Decisao::PedirClique(_)
        ));
    }

    #[test]
    fn agendador_nunca_executa_passo_exclusivo_do_chat() {
        let mut m = missao();
        m.ferramentas_permitidas.push("proposta_chat".into());
        let proposta = Passo {
            exclusivo_do_chat: true,
            argumentos: sem_argumentos(),
            ..passo("p2", "proposta_chat", Risco::Baixo, "leitura:proposta")
        };
        m.passos.push(proposta.clone());
        aprovar_atual(&mut m);
        assert_eq!(
            decidir(&m, &proposta, OrigemChamada::Agendador),
            Decisao::PedirClique("Abra a proposta no chat e confirme.".into())
        );
        assert_eq!(
            decidir(&m, &proposta, OrigemChamada::Chat),
            Decisao::Executar
        );
    }

    #[test]
    fn pausa_global_prevalece() {
        // Tudo o mais falha (sem aprovação, sem permissão, sem ambiente), e a pausa global ainda
        // é a primeira razão a aparecer.
        let m = missao();
        let d = decidir_passo(&m, &m.passos[0], OrigemChamada::Chat, true, false, false);
        let Decisao::Parar(motivo) = d else {
            panic!("esperava Parar, veio {d:?}");
        };
        assert!(motivo.contains("pausa global"));
    }

    #[test]
    fn trocar_documento_antes_da_insercao_e_recusado() {
        assert!(verificar_destino("doc-pauta", "doc-pauta").is_ok());
        assert!(verificar_destino("doc-pauta", "doc-outro").is_err());
        assert!(verificar_destino("", "doc-pauta").is_err());
        // Entre os documentos abertos, só o escolhido recebe a pauta.
        let abertos = ["doc-pauta", "doc-outro", "doc-rascunho"];
        let recebem = abertos
            .iter()
            .filter(|atual| verificar_destino("doc-pauta", atual).is_ok())
            .count();
        assert_eq!(recebem, 1);
    }

    #[test]
    fn segunda_tentativa_da_mesma_ocorrencia_ve_a_reserva() {
        let mut reservas = Vec::new();
        let chave = "ms-1:1:pauta-local:reuniao-1";
        assert!(!ja_reservada(&mut reservas, chave));
        assert!(ja_reservada(&mut reservas, chave));
        assert!(!ja_reservada(&mut reservas, "ms-1:1:pauta-local:reuniao-2"));
    }

    #[test]
    fn ficha_mostra_modo_motivo_e_proxima_execucao() {
        let mut m = missao();
        aprovar_atual(&mut m);
        let f = montar_ficha(
            &m,
            "Pauta lida e resumida",
            Some(1_796_000_000_000),
            false,
            3,
        );
        assert_eq!(f.modo, Modo::NavegadorIsolado);
        assert_eq!(f.motivo_modo, motivo_do_modo(Modo::NavegadorIsolado));
        assert!(f.motivo_modo.contains("isolado"));
        assert_eq!(f.proxima_execucao_ms, Some(1_796_000_000_000));
        assert_eq!(f.estado, "ativa");
        assert_eq!(f.etapas, vec!["pagina_ler".to_string()]);
        assert_eq!(f.permissoes, vec!["pagina_ler".to_string()]);
        assert!(!f.revisar_utilidade);
    }

    #[test]
    fn missao_sem_prazo_propoe_revisao_apos_trinta_dias() {
        let m = missao();
        assert!(!montar_ficha(&m, "", None, true, 29).revisar_utilidade);
        assert!(montar_ficha(&m, "", None, true, 30).revisar_utilidade);
        assert!(!montar_ficha(&m, "", None, false, 90).revisar_utilidade);
    }

    #[test]
    fn cancelar_nao_volta() {
        let mut m = missao();
        aprovar_atual(&mut m);
        cancelar(&mut m);
        assert!(retomar_missao(&mut m).is_err());
        assert!(m.cancelada);
        pausar(&mut m);
        assert!(!m.pausada);
        let imp = impressao(&m);
        assert!(aprovar(&mut m, &imp).is_err());
        assert_eq!(montar_ficha(&m, "", None, false, 0).estado, "cancelada");
        let d = decidir(&m, &m.passos[0], OrigemChamada::Chat);
        assert!(matches!(d, Decisao::Parar(ref motivo) if motivo.contains("cancelada")));
    }

    #[test]
    fn ambiente_do_modo_ausente_para_sem_trocar_de_modo() {
        let mut m = missao();
        m.modo = Modo::NavegadorPessoal;
        aprovar_atual(&mut m);
        let d = decidir_passo(&m, &m.passos[0], OrigemChamada::Chat, false, true, false);
        let Decisao::Parar(motivo) = d else {
            panic!("esperava Parar, veio {d:?}");
        };
        assert!(motivo.contains(Modo::NavegadorPessoal.nome()));
        assert_eq!(m.modo, Modo::NavegadorPessoal);
    }

    #[test]
    fn iniciar_pergunta_antes_de_planejar_e_planeja_so_quando_preciso() {
        assert_eq!(
            iniciar(
                Origem::PedidoDireto,
                false,
                true,
                Some("Qual reunião?".into()),
                true
            ),
            Inicio::Perguntar("Qual reunião?".into())
        );
        assert_eq!(
            iniciar(Origem::PedidoDireto, false, true, None, true),
            Inicio::PlanoEmEtapas
        );
        assert_eq!(
            iniciar(Origem::PedidoDireto, false, false, Some("  ".into()), true),
            Inicio::Imediato
        );
    }

    #[test]
    fn fora_da_lista_permitida_e_risco_alto_pedem_ou_negam() {
        let mut m = missao();
        let fora = passo("p2", "ferramenta_fora", Risco::Baixo, "leitura:x");
        m.passos.push(fora.clone());
        let alto = passo("p3", "pagina_ler", Risco::Alto, "leitura:y");
        m.passos.push(alto.clone());
        aprovar_atual(&mut m);
        assert!(matches!(
            decidir(&m, &fora, OrigemChamada::Chat),
            Decisao::Negar(_)
        ));
        assert!(matches!(
            decidir(&m, &alto, OrigemChamada::Chat),
            Decisao::PedirClique(_)
        ));
    }

    // ── Persistência ──

    fn pasta_de_teste(nome: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lumen-missao-{nome}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn registro(m: Missao) -> Registro {
        Registro {
            missao: m,
            reservas: Vec::new(),
            tentativas: Vec::new(),
            ultimo_passo_verificado: None,
            cancelada_em_ms: None,
            permissao_vigente: true,
        }
    }

    fn agora() -> i64 {
        FakeClock::at(2026, 12, 15, 12, 0).now_ms()
    }

    fn chaves(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    fn incerta(chave: &str) -> Tentativa {
        Tentativa {
            passo_id: "p2".into(),
            chave: chave.into(),
            estado: EstadoEfeito::Incerto,
        }
    }

    fn relido(dir: &Path) -> Registro {
        carregar_de(dir).remove(0)
    }

    #[test]
    fn persistencia_ida_e_volta_preserva_aprovacao_efeitos_e_ultimo_passo() {
        let dir = pasta_de_teste("ida-volta");
        let mut m = missao();
        aprovar_atual(&mut m);
        let chave = "ms-1:1:pauta-local:reuniao-1".to_string();
        let original = Registro {
            reservas: vec![chave.clone()],
            tentativas: vec![Tentativa {
                passo_id: "p1".into(),
                chave,
                estado: EstadoEfeito::Confirmado,
            }],
            ultimo_passo_verificado: Some("p1".into()),
            ..registro(m.clone())
        };
        assert!(salvar_em(&dir, std::slice::from_ref(&original)));

        let volta = carregar_de(&dir);
        assert_eq!(volta.len(), 1);
        assert_eq!(volta[0].missao, m);
        assert!(aprovada(&volta[0].missao));
        assert_eq!(volta[0].reservas, original.reservas);
        assert_eq!(volta[0].tentativas, original.tentativas);
        assert_eq!(volta[0].ultimo_passo_verificado.as_deref(), Some("p1"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_arquivo_ausente_ou_corrompido_vira_lista_vazia() {
        let dir = pasta_de_teste("ausente-corrompido");
        assert!(carregar_de(&dir).is_empty());

        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(ARQUIVO_MISSOES), b"[ isto nao e json").unwrap();
        assert!(carregar_de(&dir).is_empty());
        // JSON de outro formato: também não roda nada.
        std::fs::write(dir.join(ARQUIVO_MISSOES), br#"{"missoes":"sim"}"#).unwrap();
        assert!(carregar_de(&dir).is_empty());
        // Um único registro com modo desconhecido derruba o arquivo inteiro, sem virar outro modo.
        assert!(salvar_em(&dir, &[registro(missao())]));
        let caminho = dir.join(ARQUIVO_MISSOES);
        let raw = std::fs::read_to_string(&caminho).unwrap();
        assert!(raw.contains("navegador_isolado"));
        std::fs::write(&caminho, raw.replace("navegador_isolado", "modo_inventado")).unwrap();
        assert!(carregar_de(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_aprovacao_com_impressao_divergente_volta_a_aguardar() {
        let dir = pasta_de_teste("impressao-divergente");
        let mut m = missao();
        aprovar_atual(&mut m);
        assert!(salvar_em(&dir, &[registro(m)]));

        // O objetivo muda no arquivo depois da aprovação (edição fora do app).
        let caminho = dir.join(ARQUIVO_MISSOES);
        let raw = std::fs::read_to_string(&caminho).unwrap();
        assert!(raw.contains("Ler a pauta"));
        std::fs::write(&caminho, raw.replace("Ler a pauta", "Ler outra pauta")).unwrap();

        let volta = carregar_de(&dir).remove(0);
        let r = &volta.missao;
        assert!(!aprovada(r));
        assert_eq!(r.aprovada_impressao, None);
        assert_eq!(
            montar_ficha(r, "", None, false, 0).estado,
            "aguardando aprovação"
        );
        assert!(matches!(
            decidir(r, &r.passos[0], OrigemChamada::Chat),
            Decisao::Negar(_)
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_reserva_evita_repeticao_apos_reinicio() {
        let dir = pasta_de_teste("reserva");
        let chave = "ms-1:1:editor:reuniao-1";
        let mut reservas = Vec::new();
        assert!(!ja_reservada(&mut reservas, chave));
        assert!(salvar_em(
            &dir,
            &[Registro {
                reservas,
                ..registro(missao())
            }]
        ));

        // Reinício: a segunda tentativa da mesma ocorrência vê a reserva; outra ocorrência não.
        let mut volta = carregar_de(&dir).remove(0);
        assert!(ja_reservada(&mut volta.reservas, chave));
        assert!(!ja_reservada(
            &mut volta.reservas,
            "ms-1:1:editor:reuniao-2"
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_efeito_incerto_continua_incerto_e_nao_repete_sem_decisao() {
        let dir = pasta_de_teste("incerto");
        let chave = "ms-1:1:editor:reuniao-1".to_string();
        let mut reservas = Vec::new();
        ja_reservada(&mut reservas, &chave);
        let tentativa = Tentativa {
            passo_id: "p2".into(),
            chave: chave.clone(),
            estado: EstadoEfeito::Incerto,
        };
        assert!(salvar_em(
            &dir,
            &[Registro {
                reservas,
                tentativas: vec![tentativa],
                ..registro(missao())
            }]
        ));

        let volta = carregar_de(&dir).remove(0);
        let t = &volta.tentativas[0];
        assert_eq!(t.estado, EstadoEfeito::Incerto);
        // Depois do reinício ainda é incerto: relê antes de qualquer nova tentativa.
        assert_eq!(retomar(t), Acao::Revalidar);
        // Sem prova na releitura, a decisão vai para o dono.
        assert_eq!(apos_releitura(t, None), Acao::PedirDecisaoDoDono);
        // A reserva da ocorrência também sobrevive.
        let mut reservas = volta.reservas.clone();
        assert!(ja_reservada(&mut reservas, &chave));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_cancelada_continua_cancelada_apos_reinicio() {
        let dir = pasta_de_teste("cancelada");
        let mut m = missao();
        aprovar_atual(&mut m);
        cancelar(&mut m);
        assert!(salvar_em(&dir, &[registro(m)]));

        let mut volta = carregar_de(&dir).remove(0).missao;
        assert!(volta.cancelada);
        assert!(retomar_missao(&mut volta).is_err());
        pausar(&mut volta);
        assert!(!volta.pausada);
        let imp = impressao(&volta);
        assert!(aprovar(&mut volta, &imp).is_err());
        assert!(matches!(
            decidir(&volta, &volta.passos[0], OrigemChamada::Chat),
            Decisao::Parar(ref motivo) if motivo.contains("cancelada")
        ));
        assert_eq!(montar_ficha(&volta, "", None, false, 0).estado, "cancelada");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_permissao_volta_nao_vigente_e_revogada_apos_carga_para() {
        let dir = pasta_de_teste("permissao");
        let mut m = missao();
        aprovar_atual(&mut m);
        pausar(&mut m);
        // A permissão estava vigente antes do reinício; o disco não guarda isso.
        assert!(salvar_em(&dir, &[registro(m)]));

        let mut volta = carregar_de(&dir).remove(0);
        assert!(volta.missao.pausada);
        assert!(!volta.permissao_vigente);
        retomar_missao(&mut volta.missao).unwrap();
        let p = volta.missao.passos[0].clone();
        let decidir_com = |vigente: bool| {
            decidir_passo(&volta.missao, &p, OrigemChamada::Chat, false, vigente, true)
        };
        // Sem revalidar, para antes de qualquer ação.
        assert!(matches!(
            decidir_com(volta.permissao_vigente),
            Decisao::Parar(ref motivo) if motivo.contains("Revalidar")
        ));
        // Revalidado, o passo roda; revogado depois da carga, volta a parar.
        assert_eq!(decidir_com(true), Decisao::Executar);
        assert!(matches!(decidir_com(false), Decisao::Parar(_)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_ultimo_passo_so_vale_se_a_missao_ainda_o_tem() {
        let dir = pasta_de_teste("ultimo-passo");
        let r = Registro {
            ultimo_passo_verificado: Some("p-que-sumiu".into()),
            ..registro(missao())
        };
        assert!(salvar_em(&dir, &[r]));
        assert_eq!(carregar_de(&dir)[0].ultimo_passo_verificado, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_salvar_substitui_sem_deixar_temporario() {
        let dir = pasta_de_teste("atomica");
        assert!(salvar_em(&dir, &[]));
        assert!(salvar_em(&dir, &[registro(missao())]));
        assert_eq!(carregar_de(&dir).len(), 1);
        let nomes: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(nomes, vec![ARQUIVO_MISSOES.to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── Poda de reservas ──

    #[test]
    fn versao_da_chave_le_so_a_chave_desta_missao() {
        assert_eq!(versao_da_chave("ms-1", "ms-1:2:pauta-local:r1"), Some(2));
        assert_eq!(
            versao_da_chave("ms-1", "ms-1:3:fonte:com:dois:pontos"),
            Some(3)
        );
        assert_eq!(versao_da_chave("ms-1", "ms-10:2:pauta-local:r1"), None);
        assert_eq!(versao_da_chave("ms-1", "ms-1:x:pauta-local:r1"), None);
        assert_eq!(versao_da_chave("ms-1", "outra:2:pauta-local:r1"), None);
    }

    #[test]
    fn poda_remove_so_versao_substituida_e_mantem_a_atual() {
        let mut m = missao();
        m.versao = 2;
        let r = Registro {
            reservas: chaves(&["ms-1:1:pauta-local:r1", "ms-1:2:pauta-local:r1"]),
            ..registro(m)
        };
        let podados = podar_reservas(&[r], agora());
        assert_eq!(podados[0].reservas, chaves(&["ms-1:2:pauta-local:r1"]));
    }

    #[test]
    fn poda_mantem_efeito_incerto_mesmo_de_versao_antiga() {
        let mut m = missao();
        m.versao = 2;
        let r = Registro {
            reservas: chaves(&["ms-1:1:editor:r1", "ms-1:1:editor:r2"]),
            tentativas: vec![incerta("ms-1:1:editor:r1")],
            ..registro(m)
        };
        let podados = podar_reservas(&[r], agora());
        assert_eq!(podados[0].reservas, chaves(&["ms-1:1:editor:r1"]));
    }

    #[test]
    fn poda_de_cancelada_so_vale_depois_de_trinta_dias() {
        let mut m = missao();
        cancelar(&mut m);
        let r = Registro {
            reservas: chaves(&["ms-1:1:pauta-local:r1", "fora-da-missao"]),
            cancelada_em_ms: Some(agora()),
            ..registro(m)
        };
        // Aos 29 dias, nada sai.
        let aos_29 = agora() + 29 * DIA_MS;
        assert_eq!(
            podar_reservas(std::slice::from_ref(&r), aos_29)[0]
                .reservas
                .len(),
            2
        );
        // Aos 30, sai a chave que não se lê; a da versão atual fica sempre.
        let aos_30 = agora() + 30 * DIA_MS;
        assert_eq!(
            podar_reservas(&[r], aos_30)[0].reservas,
            chaves(&["ms-1:1:pauta-local:r1"])
        );
    }

    #[test]
    fn cancelada_ha_muito_nao_leva_atual_nem_incerto() {
        let mut m = missao();
        cancelar(&mut m);
        let r = Registro {
            reservas: chaves(&["ms-1:1:editor:r1", "ms-1:1:editor:r2", "ms-1:0:editor:r3"]),
            tentativas: vec![incerta("ms-1:1:editor:r1")],
            cancelada_em_ms: Some(agora()),
            ..registro(m)
        };
        // Um ano depois: a versão anterior sai; a atual e a incerta ficam.
        let podados = podar_reservas(&[r], agora() + 365 * DIA_MS);
        assert_eq!(
            podados[0].reservas,
            chaves(&["ms-1:1:editor:r1", "ms-1:1:editor:r2"])
        );
    }

    #[test]
    fn cancelada_sem_carimbo_nao_passa_pelo_prazo() {
        let mut m = missao();
        cancelar(&mut m);
        let r = Registro {
            reservas: chaves(&["fora-da-missao"]),
            cancelada_em_ms: None,
            ..registro(m)
        };
        let podados = podar_reservas(&[r], agora() + 3650 * DIA_MS);
        assert_eq!(podados[0].reservas, chaves(&["fora-da-missao"]));
    }

    #[test]
    fn persistencia_salvar_poda_antes_de_gravar() {
        let dir = pasta_de_teste("poda-gravacao");
        let mut m = missao();
        m.versao = 2;
        let r = Registro {
            reservas: chaves(&["ms-1:1:pauta-local:r1", "ms-1:2:pauta-local:r1"]),
            ..registro(m)
        };
        assert!(salvar_com_relogio(
            &dir,
            &[r],
            &FakeClock::at(2026, 12, 15, 12, 0)
        ));
        assert_eq!(
            carregar_de(&dir)[0].reservas,
            chaves(&["ms-1:2:pauta-local:r1"])
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── Ligação ao ciclo do app ──

    #[test]
    fn ligacao_carga_na_partida_com_arquivo_valido_ausente_ou_corrompido() {
        let dir = pasta_de_teste("ligacao-partida");
        std::fs::create_dir_all(&dir).unwrap();
        // Ausente: lista vazia, nada roda.
        assert!(Missoes::carregar(dir.clone()).registros().is_empty());
        // Corrompido: lista vazia, sem pânico.
        std::fs::write(dir.join(ARQUIVO_MISSOES), b"{ nao e json").unwrap();
        assert!(Missoes::carregar(dir.clone()).registros().is_empty());
        // Válido: a missão volta aprovada, sem permissão vigente.
        let mut m = missao();
        aprovar_atual(&mut m);
        assert!(salvar_em(&dir, &[registro(m)]));
        let volta = Missoes::carregar(dir.clone());
        assert_eq!(volta.registros().len(), 1);
        assert!(aprovada(&volta.registros()[0].missao));
        assert!(!volta.registros()[0].permissao_vigente);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ligacao_cada_mudanca_grava_e_sobrevive_a_nova_carga() {
        let dir = pasta_de_teste("ligacao-mudancas");
        let mut s = Missoes::carregar(dir.clone());
        let m = missao();
        let imp = impressao(&m);
        assert!(s.adicionar(registro(m)).expect("mudou").gravar());

        assert!(s.aprovar("ms-1", &imp).unwrap().expect("aprovou").gravar());
        assert_eq!(relido(&dir).missao.aprovada_impressao, Some(imp.clone()));
        assert!(s.pausar("ms-1").unwrap().expect("pausou").gravar());
        assert!(relido(&dir).missao.pausada);
        assert!(s.retomar("ms-1").unwrap().expect("retomou").gravar());
        assert!(!relido(&dir).missao.pausada);
        // Retomar de novo não muda nada, então não há o que gravar.
        assert!(s.retomar("ms-1").unwrap().is_none());

        let (ja, foto) = s.reservar("ms-1", "ms-1:1:pauta-local:r1").unwrap();
        assert!(!ja);
        assert!(foto.expect("reservou").gravar());
        assert_eq!(relido(&dir).reservas, chaves(&["ms-1:1:pauta-local:r1"]));
        let (ja, foto) = s.reservar("ms-1", "ms-1:1:pauta-local:r1").unwrap();
        assert!(ja && foto.is_none());

        let tentativa = Tentativa {
            passo_id: "p1".into(),
            chave: "ms-1:1:pauta-local:r1".into(),
            estado: EstadoEfeito::Confirmado,
        };
        assert!(s
            .registrar_tentativa("ms-1", tentativa.clone())
            .unwrap()
            .expect("tentativa")
            .gravar());
        assert_eq!(relido(&dir).tentativas, vec![tentativa]);

        assert!(s
            .registrar_ultimo_passo("ms-1", "p1")
            .unwrap()
            .expect("passo")
            .gravar());
        assert_eq!(relido(&dir).ultimo_passo_verificado.as_deref(), Some("p1"));

        assert!(s
            .cancelar("ms-1", agora())
            .unwrap()
            .expect("cancelou")
            .gravar());

        // Nova carga, como na partida seguinte: cada mudança volta.
        let volta = Missoes::carregar(dir.clone());
        let r = &volta.registros()[0];
        assert!(r.missao.cancelada);
        assert_eq!(r.cancelada_em_ms, Some(agora()));
        assert_eq!(r.missao.aprovada_impressao, Some(imp));
        assert_eq!(r.reservas, chaves(&["ms-1:1:pauta-local:r1"]));
        assert_eq!(r.tentativas.len(), 1);
        assert_eq!(r.ultimo_passo_verificado.as_deref(), Some("p1"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ligacao_mudanca_recusada_ou_desconhecida_nao_altera_nem_grava() {
        let dir = pasta_de_teste("ligacao-recusa");
        let mut s = Missoes::carregar(dir.clone());
        s.adicionar(registro(missao()));
        assert!(s.aprovar("ms-1", "impressao-velha").is_err());
        assert!(s.pausar("nao-existe").is_err());
        assert!(s.registrar_ultimo_passo("ms-1", "p-que-sumiu").is_err());
        assert_eq!(s.registros()[0].missao.aprovada_impressao, None);
        assert_eq!(s.registros()[0].ultimo_passo_verificado, None);
        // Nada foi gravado: o arquivo não existe.
        assert!(!dir.join(ARQUIVO_MISSOES).exists());
    }

    #[test]
    fn ligacao_falha_de_gravacao_devolve_falso_sem_panico() {
        let base = pasta_de_teste("ligacao-falha");
        std::fs::create_dir_all(&base).unwrap();
        // Um arquivo onde deveria haver uma pasta: criar a pasta falha.
        let bloqueio = base.join("bloqueio");
        std::fs::write(&bloqueio, b"x").unwrap();
        let mut s = Missoes::carregar(bloqueio.join("sub"));
        let foto = s.adicionar(registro(missao())).expect("mudou");
        assert!(!foto.gravar());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn ligacao_gravador_escreve_na_ordem_e_o_ultimo_estado_fica() {
        let dir = pasta_de_teste("ligacao-ordem");
        let mut s = Missoes::carregar(dir.clone());
        let criada = s.adicionar(registro(missao())).expect("mudou");
        let pausada = s.pausar("ms-1").unwrap().expect("pausou");

        let (tx, rx) = mpsc::channel();
        tx.send(criada).unwrap();
        tx.send(pausada).unwrap();
        drop(tx);
        // Com o canal fechado, o laço grava as duas fotos em ordem e termina.
        laco_de_gravacao(rx);
        assert!(relido(&dir).missao.pausada);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn pedido(id: &str, acao: AcaoMissao, impressao: Option<&str>) -> PedidoMissao {
        PedidoMissao {
            id: id.into(),
            acao,
            impressao: impressao.map(str::to_string),
        }
    }

    fn com_missoes(dir: &Path, registros: Vec<Registro>) -> Missoes {
        let _ = std::fs::remove_dir_all(dir);
        salvar_em(dir, &registros);
        Missoes::carregar(dir.to_path_buf())
    }

    #[test]
    fn ficha_publica_nao_leva_destino_nem_argumento() {
        let mut m = missao();
        aprovar_atual(&mut m);
        let r = Registro {
            ultimo_passo_verificado: Some("p1".into()),
            ..registro(m)
        };
        let ficha = ficha_publica(&r);
        let json = serde_json::to_value(&ficha).unwrap();
        let chaves: Vec<&str> = json
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        let mut esperadas = vec![
            "id",
            "objetivo",
            "resultadoEsperado",
            "etapas",
            "progressoFeitos",
            "progressoTotal",
            "modo",
            "motivoModo",
            "permissoes",
            "proximaExecucaoMs",
            "estado",
            "revisarUtilidade",
            "impressao",
        ];
        let mut recebidas = chaves.clone();
        recebidas.sort_unstable();
        esperadas.sort_unstable();
        assert_eq!(recebidas, esperadas, "só os campos da ficha, sem passos");
        let texto = json.to_string();
        assert!(!texto.contains("leitura:"), "o destino do passo não sai");
        assert_eq!(ficha.etapas, vec!["pagina_ler".to_string()]);
        assert_eq!((ficha.progresso_feitos, ficha.progresso_total), (1, 1));
        assert_eq!(ficha.estado, "ativa");
        assert_eq!(ficha.impressao, impressao(&r.missao));
    }

    #[test]
    fn ficha_de_missao_sem_passo_verificado_comeca_em_zero_e_aguarda_aprovacao() {
        let ficha = ficha_publica(&registro(missao()));
        assert_eq!((ficha.progresso_feitos, ficha.progresso_total), (0, 1));
        assert_eq!(ficha.estado, "aguardando aprovação");
        assert!(!ficha.revisar_utilidade);
    }

    #[test]
    fn retomar_sem_aprovacao_falha_e_a_missao_segue_pausada() {
        let dir = pasta_de_teste("cmd-retomar");
        let mut m = missao();
        m.pausada = true;
        let mut missoes = com_missoes(&dir, vec![registro(m)]);
        let erro = aplicar_acao(
            &mut missoes,
            &pedido("ms-1", AcaoMissao::Retomar, None),
            agora(),
        )
        .unwrap_err();
        assert!(erro.contains("aprovação"), "{erro}");
        assert!(missoes.registros()[0].missao.pausada);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn aprovar_exige_a_impressao_vista_e_so_ela_vale() {
        let dir = pasta_de_teste("cmd-aprovar");
        let mut missoes = com_missoes(&dir, vec![registro(missao())]);
        let impressao_vista = impressao(&missao());
        assert!(aplicar_acao(
            &mut missoes,
            &pedido("ms-1", AcaoMissao::Aprovar, None),
            agora()
        )
        .is_err());
        assert!(aplicar_acao(
            &mut missoes,
            &pedido("ms-1", AcaoMissao::Aprovar, Some("impressao-antiga")),
            agora()
        )
        .is_err());
        assert!(aplicar_acao(
            &mut missoes,
            &pedido("ms-1", AcaoMissao::Aprovar, Some(&impressao_vista)),
            agora()
        )
        .is_ok());
        assert_eq!(ficha_publica(&missoes.registros()[0]).estado, "ativa");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cancelar_e_irreversivel_pelo_comando() {
        let dir = pasta_de_teste("cmd-cancelar");
        let mut m = missao();
        aprovar_atual(&mut m);
        let imp = impressao(&m);
        let mut missoes = com_missoes(&dir, vec![registro(m)]);
        let foto = aplicar_acao(
            &mut missoes,
            &pedido("ms-1", AcaoMissao::Cancelar, None),
            agora(),
        )
        .unwrap();
        assert!(foto.is_some(), "cancelar muda e grava");
        assert_eq!(ficha_publica(&missoes.registros()[0]).estado, "cancelada");
        assert!(aplicar_acao(
            &mut missoes,
            &pedido("ms-1", AcaoMissao::Retomar, None),
            agora()
        )
        .is_err());
        assert!(aplicar_acao(
            &mut missoes,
            &pedido("ms-1", AcaoMissao::Aprovar, Some(&imp)),
            agora()
        )
        .is_err());
        let pausa = aplicar_acao(
            &mut missoes,
            &pedido("ms-1", AcaoMissao::Pausar, None),
            agora(),
        )
        .unwrap();
        assert!(pausa.is_none(), "pausar uma cancelada não muda nada");
        assert!(missoes.registros()[0].missao.cancelada);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn acao_em_missao_desconhecida_falha_sem_gravar() {
        let dir = pasta_de_teste("cmd-desconhecida");
        let mut missoes = com_missoes(&dir, vec![registro(missao())]);
        let erro = aplicar_acao(
            &mut missoes,
            &pedido("nao-existe", AcaoMissao::Pausar, None),
            agora(),
        )
        .unwrap_err();
        assert_eq!(erro, "Missão desconhecida.");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pausar_e_retomar_com_aprovacao_gravam_e_recarregam() {
        let dir = pasta_de_teste("cmd-pausa");
        let mut m = missao();
        aprovar_atual(&mut m);
        let mut missoes = com_missoes(&dir, vec![registro(m)]);
        let foto = aplicar_acao(
            &mut missoes,
            &pedido("ms-1", AcaoMissao::Pausar, None),
            agora(),
        )
        .unwrap();
        assert!(foto.is_some_and(|f| f.gravar()));
        assert_eq!(ficha_publica(&carregar_de(&dir)[0]).estado, "pausada");
        let foto = aplicar_acao(
            &mut missoes,
            &pedido("ms-1", AcaoMissao::Retomar, None),
            agora(),
        )
        .unwrap();
        assert!(foto.is_some_and(|f| f.gravar()));
        assert_eq!(ficha_publica(&carregar_de(&dir)[0]).estado, "ativa");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pedido_do_hub_le_a_acao_em_snake_case_e_a_impressao_opcional() {
        let p: PedidoMissao =
            serde_json::from_value(json!({"id": "ms-1", "acao": "aprovar", "impressao": "abc"}))
                .unwrap();
        assert_eq!(p, pedido("ms-1", AcaoMissao::Aprovar, Some("abc")));
        let p: PedidoMissao =
            serde_json::from_value(json!({"id": "ms-1", "acao": "cancelar"})).unwrap();
        assert_eq!(p.acao, AcaoMissao::Cancelar);
        assert!(p.impressao.is_none());
        assert!(
            serde_json::from_value::<PedidoMissao>(json!({"id": "x", "acao": "apagar"})).is_err()
        );
    }

    fn rotina_aprovada(passos: Vec<(&str, Value)>) -> Rotina {
        let mut r: Rotina = serde_json::from_value(json!({
            "id": "r1",
            "nome": "Conferir o dia",
            "passos": passos
                .into_iter()
                .map(|(f, a)| json!({ "ferramenta": f, "argumentos": a }))
                .collect::<Vec<_>>(),
        }))
        .unwrap();
        r.aprovacao = Some(r.impressao());
        r
    }

    #[test]
    fn rotina_aprovada_vira_missao_com_os_argumentos_e_sem_aprovacao_herdada() {
        let registro = ToolRegistry::with_default_tools();
        let rotina = rotina_aprovada(vec![
            ("ping", json!({})),
            ("brilho", json!({ "nivel": 40 })),
        ]);
        let m = missao_de_rotina(&rotina, &registro).unwrap();
        assert_eq!(m.id, "ms-r1");
        assert!(!aprovada(&m));
        assert!(!m.passos[0].escreve(), "ping só lê");
        assert!(m.passos[1].escreve(), "mudar o brilho pede clique próprio");
        assert_eq!(m.passos[1].argumentos, json!({ "nivel": 40 }));

        // O valor faz parte do que o dono aprova.
        let mut outra = m.clone();
        outra.passos[1].argumentos = json!({ "nivel": 90 });
        assert_ne!(impressao(&m), impressao(&outra));

        let mut sem_aprovacao = rotina.clone();
        sem_aprovacao.aprovacao = None;
        assert!(missao_de_rotina(&sem_aprovacao, &registro).is_err());
        let desconhecida = rotina_aprovada(vec![("ping", json!({})), ("nao_existe", json!({}))]);
        assert!(missao_de_rotina(&desconhecida, &registro).is_err());
    }

    #[test]
    fn missao_de_rotina_em_andamento_nao_duplica_e_terminada_recomeca_sem_aprovacao() {
        let registro = ToolRegistry::with_default_tools();
        let nova = || missao_de_rotina(&rotina_aprovada(vec![("ping", json!({}))]), &registro);
        let mut missoes = Missoes::carregar(std::path::PathBuf::from("sem-missoes-rotina"));
        assert!(missoes
            .adicionar_de_rotina(nova().unwrap())
            .unwrap()
            .is_some());
        let imp = impressao(&missoes.registros()[0].missao);
        missoes.aprovar("ms-r1", &imp).unwrap();
        missoes.reservar("ms-r1", "ms-r1:1:local:p1").unwrap();

        assert!(missoes.adicionar_de_rotina(nova().unwrap()).is_err());
        assert_eq!(missoes.registros().len(), 1);
        assert_eq!(missoes.registros()[0].reservas.len(), 1);
        assert!(aprovada(&missoes.registros()[0].missao));

        missoes.registros[0].ultimo_passo_verificado = Some("p1".into());
        assert!(missoes
            .adicionar_de_rotina(nova().unwrap())
            .unwrap()
            .is_some());
        let r = &missoes.registros()[0];
        assert_eq!((missoes.registros().len(), r.missao.versao), (1, 2));
        assert!(r.reservas.is_empty() && !aprovada(&r.missao));
    }

    #[test]
    fn missao_antiga_sem_argumentos_carrega_com_a_mesma_impressao() {
        let m = missao();
        let v = serde_json::to_value(&m).unwrap();
        assert!(v["passos"][0].get("argumentos").is_none());
        let lida: Missao = serde_json::from_value(v).unwrap();
        assert_eq!(impressao(&lida), impressao(&m));
        assert_eq!(lida.passos[0].argumentos, sem_argumentos());
    }

    #[test]
    fn arquivo_ilegivel_fica_guardado_e_a_gravacao_seguinte_nao_o_apaga() {
        let dir = pasta_de_teste("ilegivel");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(ARQUIVO_MISSOES), b"[ isto nao e json").unwrap();

        assert!(carregar_de(&dir).is_empty());
        assert!(!dir.join(ARQUIVO_MISSOES).exists());
        let achados: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with("missoes.json.ilegivel-"))
            .collect();
        assert_eq!(achados.len(), 1);
        assert_eq!(
            std::fs::read(dir.join(&achados[0])).unwrap(),
            b"[ isto nao e json"
        );

        // Gravar a partir de vazio não pode apagar o conteúdo original.
        assert!(salvar_em(&dir, &[]));
        assert_eq!(
            std::fs::read(dir.join(&achados[0])).unwrap(),
            b"[ isto nao e json"
        );

        // Arquivo ausente não cria nada.
        let sem_pasta = dir.join("sem-pasta");
        assert!(carregar_de(&sem_pasta).is_empty());
        assert!(!sem_pasta.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
