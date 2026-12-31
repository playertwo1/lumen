// AP05 · Silêncio, ensaio e retomada.
//
// Decide, para um aviso, se ele sai (`Entregar`), espera (`Segurar`) ou morre (`Bloquear`). As regras
// de decisão são puras: as funções recebem o tempo de fora (`agora_ms`, `minuto_do_dia`) e nada lê o
// relógio. O ensaio usa exatamente a mesma `decidir` da execução e não tem efeito. A persistência
// (`salvar_em`, `carregar_de`) fica no fim do arquivo e é a única parte com E/S. O estado vivo
// (`Silencio`) é carregado na partida (`carregar_na_partida`) e cada mudança de modo sai por um
// gravador em segundo plano, sem bloquear a UI.
//
// Regra de ordem (fixa, ver docs/superpowers/specs/2026-12-15-ap05-silencio.md):
// pausa global -> privado (não muda nada) -> resolvido/vencido -> concentração absoluta ->
// janela de silêncio -> contexto de interrupção (regra do app, exceções, preferência) -> padrão.
//
// Aprovação pendente nunca é aceita por silêncio: nenhum veredito resolve um pedido de aprovação.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{LazyLock, Mutex, OnceLock, PoisonError};
use std::thread::JoinHandle;

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, WebviewWindow};

use crate::avisos::{opaque_target, AlertType};
use crate::cotas::{Clock, SystemClock};
use crate::sealed_store::hash_id;
use crate::tasks::model::{local_parts_at, TODO_TIME_ZONE};

/// Minutos num dia: janela de silêncio com horários fora dessa faixa é ignorada.
const MINUTOS_DO_DIA: u32 = 1440;

/// Prazo máximo que o dono pode pedir para uma concentração absoluta.
pub const CONCENTRACAO_MAX_MS: i64 = 24 * 3_600_000;

/// Ordem: a prioridade mais alta vem primeiro (`Critica < Informativa` na ordenação).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Prioridade {
    Critica,
    Alta,
    Media,
    Baixa,
    Informativa,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Canal {
    Ilha,
    Som,
    Toast,
    Resumo,
}

/// Verifica se o texto já está no formato de hash opaco `as-<16 hex minúsculos>`.
fn e_hash_de_assunto(valor: &str) -> bool {
    valor.strip_prefix("as-").is_some_and(|hex| {
        hex.len() == 16 && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    })
}

/// Devolve o hash opaco canônico do assunto: mantém um `as-` já válido e aplica `hash_id` no resto.
fn normalizar_assunto(assunto: &str) -> String {
    if e_hash_de_assunto(assunto) {
        assunto.to_string()
    } else {
        hash_id("as", assunto)
    }
}

/// Id opaco de um assunto. É o único valor de assunto que `Aviso` guarda, em memória e no disco.
/// Quem cria um aviso passa o texto por aqui uma vez; daí em diante só o id circula.
pub fn id_do_assunto(assunto: &str) -> String {
    normalizar_assunto(assunto)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Aviso {
    pub id: String,
    /// Id opaco do assunto (`id_do_assunto`). Agrupamento e exceções comparam por ele.
    pub assunto: String,
    pub prioridade: Prioridade,
    pub e_pedido_de_aprovacao: bool,
    pub vence_ms: Option<i64>,
    pub resolvido: bool,
    pub criado_ms: i64,
    /// Metadados opacos para registrar `Outcome::Mostrou` na política quando retidos do `proativo`
    /// forem liberados num ciclo posterior (enum + hash opaco `tg-…`, nunca texto livre).
    pub tipo_alerta: Option<AlertType>,
    pub alvo_opaco: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Contexto {
    Normal,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Modos {
    pub concentracao_absoluta_ate_ms: Option<i64>,
    pub privado: bool,
    pub pausa_global: bool,
    pub silencio_inicio_min: Option<u32>,
    pub silencio_fim_min: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Veredito {
    Entregar { canais: Vec<Canal> },
    Segurar { motivo: String },
    Bloquear { motivo: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ensaio {
    pub eventos: Vec<(Aviso, Contexto)>,
    pub modos: Modos,
    pub minuto_do_dia: u32,
    pub agora_ms: i64,
    pub versao_regra: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreviaDecisao {
    pub aviso_id: String,
    pub veredito: Veredito,
    pub por_que_agora: String,
    pub o_que_mudou: String,
    pub o_que_foi_impedido: String,
}

/// Canais que a prioridade usa quando nenhum modo a segura (tabela do contexto Normal).
pub fn canais_padrao(prioridade: Prioridade) -> Vec<Canal> {
    match prioridade {
        Prioridade::Critica => vec![Canal::Ilha, Canal::Som, Canal::Toast],
        Prioridade::Alta => vec![Canal::Ilha, Canal::Toast],
        Prioridade::Media | Prioridade::Baixa => vec![Canal::Ilha],
        Prioridade::Informativa => vec![Canal::Resumo],
    }
}

fn concentracao_ativa(modos: &Modos, agora_ms: i64) -> bool {
    modos
        .concentracao_absoluta_ate_ms
        .is_some_and(|ate| agora_ms < ate)
}

/// Janela de silêncio em minutos do dia. Pode cruzar a meia-noite (22h às 7h). Início igual ao fim
/// ou valores fora de 0..1440 deixam a janela desligada.
pub fn janela_de_silencio(minuto: u32, inicio: Option<u32>, fim: Option<u32>) -> bool {
    match (inicio, fim) {
        (Some(i), Some(f)) if i < MINUTOS_DO_DIA && f < MINUTOS_DO_DIA && i != f => {
            if i < f {
                (i..f).contains(&minuto)
            } else {
                minuto >= i || minuto < f
            }
        }
        _ => false,
    }
}

fn vigente(aviso: &Aviso, agora_ms: i64) -> bool {
    !aviso.resolvido && aviso.vence_ms.is_none_or(|v| v > agora_ms)
}

fn nome_canal(canal: Canal) -> &'static str {
    match canal {
        Canal::Ilha => "ilha",
        Canal::Som => "som",
        Canal::Toast => "toast",
        Canal::Resumo => "resumo",
    }
}

fn nome_prioridade(prioridade: Prioridade) -> &'static str {
    match prioridade {
        Prioridade::Critica => "crítica",
        Prioridade::Alta => "alta",
        Prioridade::Media => "média",
        Prioridade::Baixa => "baixa",
        Prioridade::Informativa => "informativa",
    }
}

fn nome_contexto(contexto: Contexto) -> &'static str {
    match contexto {
        Contexto::Normal => "uso normal",
    }
}

fn lista_canais(canais: &[Canal]) -> String {
    canais
        .iter()
        .map(|c| nome_canal(*c))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Decide o veredito de um aviso. Pura: o mesmo input dá sempre o mesmo veredito.
///
/// `privado` não entra em nenhuma regra de entrega: ele só suspende leitura e observação, e é
/// distinto de concentração e de pausa. `reduzir_frequencia` não entra aqui de propósito.
pub fn decidir(
    aviso: &Aviso,
    _contexto: Contexto,
    modos: &Modos,
    agora_ms: i64,
    minuto_do_dia: u32,
    _preferencia_inferida_permite: Option<bool>,
) -> Veredito {
    // 1. Pausa global vale para todos, inclusive crítico.
    if modos.pausa_global {
        return Veredito::Bloquear {
            motivo: "pausa global ligada".into(),
        };
    }
    // 2. Privado: sem efeito na entrega (ver doc acima).
    // 3. Resolvido ou vencido nunca sai.
    if !vigente(aviso, agora_ms) {
        return Veredito::Bloquear {
            motivo: "já resolvido ou vencido".into(),
        };
    }
    // 4. Concentração absoluta segura todos os canais, inclusive crítico.
    if concentracao_ativa(modos, agora_ms) {
        return Veredito::Segurar {
            motivo: "concentração absoluta ativa".into(),
        };
    }
    // 5. Horário de silêncio segura tudo.
    if janela_de_silencio(
        minuto_do_dia,
        modos.silencio_inicio_min,
        modos.silencio_fim_min,
    ) {
        return Veredito::Segurar {
            motivo: "horário de silêncio".into(),
        };
    }
    // 6. Uso normal segue a tabela da prioridade.
    Veredito::Entregar {
        canais: canais_padrao(aviso.prioridade),
    }
}

/// Ensaia cada evento com a mesma `decidir` da execução. Não grava, não envia, não muda `ensaio`.
pub fn ensaiar(e: &Ensaio, preferencia: Option<bool>) -> Vec<PreviaDecisao> {
    e.eventos
        .iter()
        .map(|(aviso, contexto)| {
            let veredito = decidir(
                aviso,
                *contexto,
                &e.modos,
                e.agora_ms,
                e.minuto_do_dia,
                preferencia,
            );
            let (por_que_agora, o_que_mudou, o_que_foi_impedido) =
                explicar(&veredito, aviso, *contexto);
            PreviaDecisao {
                aviso_id: aviso.id.clone(),
                veredito,
                por_que_agora,
                o_que_mudou,
                o_que_foi_impedido,
            }
        })
        .collect()
}

fn explicar(veredito: &Veredito, aviso: &Aviso, contexto: Contexto) -> (String, String, String) {
    let padrao = canais_padrao(aviso.prioridade);
    match veredito {
        Veredito::Entregar { canais } => (
            format!(
                "prioridade {} em {}",
                nome_prioridade(aviso.prioridade),
                nome_contexto(contexto)
            ),
            format!("sai por {}", lista_canais(canais)),
            "nada foi impedido".into(),
        ),
        Veredito::Segurar { motivo } => (
            motivo.clone(),
            "fica retido e volta na próxima liberação".into(),
            format!("sairia por {}", lista_canais(&padrao)),
        ),
        Veredito::Bloquear { motivo } => (
            motivo.clone(),
            "descartado: não volta a sair".into(),
            format!("sairia por {}", lista_canais(&padrao)),
        ),
    }
}

// ── Persistência: silêncio sobrevive ao reinício ─────────────────────────────
//
// Grava só concentração absoluta (instante), modo privado, pausa global, os avisos retidos com
// validade e os ids dos retidos gerados durante o privado (`retidos_do_privado`). O assunto vai ao
// disco como hash opaco (`assuntoId`); o arquivo não guarda rótulo legível. Ficam fora desta fatia,
// por guardarem texto ou serem regra de configuração: exceções críticas, regra do app e horário de
// silêncio.
//
// Modo privado (AP05a.4): suspende a observação e o aprendizado (ver `proativo::privado_mudou`).
// Aqui ele só guarda quais retidos nasceram durante o privado. Ao desligar, esses saem da fila sem
// ser liberados. Retidos de antes do privado seguem como estavam.
// Grava concentração absoluta (instante), modo privado, pausa global, horário de silêncio (início e
// fim em minutos) e os avisos retidos com validade. O assunto vai ao disco como hash opaco
// (`assuntoId`); o arquivo não guarda rótulo legível. Ficam fora desta fatia, por guardarem texto
// ou serem regra de configuração: exceções críticas e regra do app.

const ARQUIVO_SILENCIO: &str = "silencio.json";

/// Aviso retido como vai ao disco.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AvisoGuardado {
    id: String,
    assunto_id: String,
    prioridade: Prioridade,
    e_pedido_de_aprovacao: bool,
    vence_ms: Option<i64>,
    resolvido: bool,
    criado_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tipo_alerta: Option<AlertType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alvo_opaco: Option<String>,
}

/// Formato do arquivo. Campo ausente vira o padrão, então um arquivo mais antigo ainda carrega.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ArquivoSilencio {
    concentracao_absoluta_ate_ms: Option<i64>,
    privado: bool,
    pausa_global: bool,
    /// Horário de silêncio (AP05.2). Ausente = sem horário. Não guarda texto.
    silencio_inicio_min: Option<u32>,
    silencio_fim_min: Option<u32>,
    /// Marca que o horário legado de `proativo.json` já foi considerado, para não re-migrar depois
    /// que o dono desligar o horário no AP05.
    legado_migrado: bool,
    retidos: Vec<AvisoGuardado>,
    /// Ids dos retidos gerados durante o privado. Ausente = nenhum.
    retidos_do_privado: Vec<String>,
}

/// Estado de silêncio lido do disco, já sem o que venceu durante o desligamento.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EstadoSilencio {
    pub modos: Modos,
    pub retidos: Vec<Aviso>,
    /// Ids dos retidos que nasceram com o modo privado ligado. Ao desligar o privado, saem da fila.
    pub do_privado: Vec<String>,
}

/// Pasta do estado de silêncio: a mesma do resto do pró-ativo.
/// Pasta dos arquivos de silêncio (`silencio.json`): `proativo` dentro da pasta de configuração
/// do app, preservando o caminho já salvo em disco.
pub fn dir() -> PathBuf {
    crate::cotas::dir()
}

/// Subconjunto legado de `proativo.json` lido uma única vez para migrar o horário de silêncio.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyQuietState {
    #[serde(default)]
    pub quiet_start: Option<i64>,
    #[serde(default)]
    pub quiet_end: Option<i64>,
}

fn load_legacy_quiet(dir: &Path) -> LegacyQuietState {
    std::fs::read(dir.join("proativo.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Grava por um temporário e uma troca. Só o que `ArquivoSilencio` declara vai ao arquivo.
#[cfg(test)]
pub fn salvar_em(dir: &Path, modos: &Modos, retidos: &[Aviso]) -> bool {
    salvar_com(dir, modos, retidos, &[])
}

fn salvar_com(dir: &Path, modos: &Modos, retidos: &[Aviso], do_privado: &[String]) -> bool {
    let arquivo = ArquivoSilencio {
        concentracao_absoluta_ate_ms: modos.concentracao_absoluta_ate_ms,
        privado: modos.privado,
        pausa_global: modos.pausa_global,
        retidos_do_privado: do_privado.to_vec(),
        silencio_inicio_min: modos.silencio_inicio_min,
        silencio_fim_min: modos.silencio_fim_min,
        legado_migrado: true,
        retidos: retidos
            .iter()
            .map(|a| AvisoGuardado {
                id: a.id.clone(),
                // Normaliza antes de gravar: mantém hashes `as-` intactos e garante que texto cru nunca vá ao disco.
                assunto_id: normalizar_assunto(&a.assunto),
                prioridade: a.prioridade,
                e_pedido_de_aprovacao: a.e_pedido_de_aprovacao,
                vence_ms: a.vence_ms,
                resolvido: a.resolvido,
                criado_ms: a.criado_ms,
                tipo_alerta: a.tipo_alerta,
                // Normaliza antes de gravar: mantém hashes `tg-` intactos e garante que texto cru nunca vá ao disco.
                alvo_opaco: opaque_target(a.alvo_opaco.as_deref()),
            })
            .collect(),
    };
    serde_json::to_vec(&arquivo)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join(ARQUIVO_SILENCIO), &bytes))
        .is_ok()
}

/// Converte o horário legado (`quiet_start`: 1..=24, `quiet_end`: 0..=23) em minutos do dia.
/// Hora `24` mapeia para `0` minutos (meia-noite). Par inválido ou igual vira `None`.
pub fn horario_de_legado(start: Option<i64>, end: Option<i64>) -> Option<(u32, u32)> {
    let (s, e) = (start?, end?);
    if !(1..=24).contains(&s) || !(0..=23).contains(&e) {
        return None;
    }
    let inicio_min = if s == 24 { 0 } else { (s as u32) * 60 };
    let fim_min = (e as u32) * 60;
    validar_horario(Some(inicio_min), Some(fim_min))
        .ok()
        .flatten()
}

/// Lê o estado. Arquivo ausente, ilegível ou de formato errado vira o padrão (nada silenciado).
/// Com arquivo válido, pausa global e modo privado valem como gravados. Concentração vencida e
/// avisos vencidos ou resolvidos são descartados aqui, pelas mesmas regras de `vigente`.
/// Quando `silencio.json` ainda não tem horário nem migração registrada, migra uma vez o horário
/// legado salvo em `proativo.json` (`quiet_start` / `quiet_end`).
pub fn carregar_de(dir: &Path, relogio: &dyn Clock) -> EstadoSilencio {
    let agora = relogio.now_ms();
    let lido: ArquivoSilencio = std::fs::read(dir.join(ARQUIVO_SILENCIO))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let retidos: Vec<Aviso> = lido
        .retidos
        .into_iter()
        .map(|g| Aviso {
            id: g.id,
            assunto: g.assunto_id,
            prioridade: g.prioridade,
            e_pedido_de_aprovacao: g.e_pedido_de_aprovacao,
            vence_ms: g.vence_ms,
            resolvido: g.resolvido,
            criado_ms: g.criado_ms,
            tipo_alerta: g.tipo_alerta,
            alvo_opaco: opaque_target(g.alvo_opaco.as_deref()),
        })
        .filter(|a| vigente(a, agora))
        .collect();
    // Só fica o que ainda está na fila: um id sem aviso retido não guarda nada.
    let do_privado: Vec<String> = lido
        .retidos_do_privado
        .into_iter()
        .filter(|id| retidos.iter().any(|a: &Aviso| &a.id == id))
        .collect();
    // Horário inválido no arquivo (fora de 0..1440, início igual ao fim, ou só um dos dois) vira
    // "sem horário": nada é segurado por engano.
    let mut horario = validar_horario(lido.silencio_inicio_min, lido.silencio_fim_min)
        .ok()
        .flatten();
    let mut migrou_legado = false;
    if !lido.legado_migrado && horario.is_none() {
        let legado = load_legacy_quiet(dir);
        if let Some(migrado) = horario_de_legado(legado.quiet_start, legado.quiet_end) {
            horario = Some(migrado);
            migrou_legado = true;
        }
    }
    let modos = Modos {
        concentracao_absoluta_ate_ms: lido.concentracao_absoluta_ate_ms.filter(|ate| agora < *ate),
        privado: lido.privado,
        pausa_global: lido.pausa_global,
        silencio_inicio_min: horario.map(|(inicio, _)| inicio),
        silencio_fim_min: horario.map(|(_, fim)| fim),
    };
    if migrou_legado {
        let _ = salvar_com(dir, &modos, &retidos, &do_privado);
    }
    EstadoSilencio {
        modos,
        retidos,
        do_privado,
    }
}

// ── Ligação ao ciclo do app ──────────────────────────────────────────────────
//
// Todo modo muda por `Silencio`, que é o único ponto de escrita do estado. Quando a mudança altera
// algo, devolve uma `Foto` e quem chamou a entrega ao gravador. O gravador é uma thread só, que
// escreve na ordem de chegada e espera por trabalho sem timer (D10). Falha de gravação vira um
// registro de log sem conteúdo; nunca derruba o app nem bloqueia a UI.

/// Estado de silêncio vivo no app. Cada `definir_*` devolve `Some(Foto)` só se algo mudou.
pub struct Silencio {
    dir: PathBuf,
    estado: EstadoSilencio,
    /// Sobe a cada mudança de modo. Uma prévia feita com outra versão não vale mais (`previa_valida`).
    versao: u64,
}

/// O que vai ao disco: a foto do estado no instante da mudança.
#[derive(Debug)]
pub struct Foto {
    dir: PathBuf,
    modos: Modos,
    retidos: Vec<Aviso>,
    do_privado: Vec<String>,
}

impl Foto {
    /// Grava de forma síncrona. Falha vira `false`, e quem chamou registra sem conteúdo.
    pub fn gravar(&self) -> bool {
        salvar_com(&self.dir, &self.modos, &self.retidos, &self.do_privado)
    }
}

impl Silencio {
    pub fn carregar(dir: PathBuf, relogio: &dyn Clock) -> Self {
        let estado = carregar_de(&dir, relogio);
        Self {
            dir,
            estado,
            versao: 0,
        }
    }

    pub fn modos(&self) -> &Modos {
        &self.estado.modos
    }

    pub fn versao(&self) -> u64 {
        self.versao
    }

    #[cfg(test)]
    pub fn retidos(&self) -> &[Aviso] {
        &self.estado.retidos
    }

    pub fn definir_concentracao(&mut self, ate_ms: Option<i64>) -> Option<Foto> {
        self.mudar(|modos, _, _| modos.concentracao_absoluta_ate_ms = ate_ms)
    }

    /// Ligar só marca o modo. Desligar tira da fila os retidos que nasceram no privado (sem liberar).
    pub fn definir_privado(&mut self, ligado: bool) -> Option<Foto> {
        self.mudar(|modos, retidos, do_privado| {
            if modos.privado && !ligado {
                retidos.retain(|a| !do_privado.contains(&a.id));
                do_privado.clear();
            }
            modos.privado = ligado;
        })
    }

    pub fn definir_pausa_global(&mut self, ligada: bool) -> Option<Foto> {
        self.mudar(|modos, _, _| modos.pausa_global = ligada)
    }

    /// Horário de silêncio em minutos do dia (`None` desliga). Quem chama já validou o par.
    pub fn definir_horario(&mut self, horario: Option<(u32, u32)>) -> Option<Foto> {
        self.mudar(|modos, _, _| {
            modos.silencio_inicio_min = horario.map(|(inicio, _)| inicio);
            modos.silencio_fim_min = horario.map(|(_, fim)| fim);
        })
    }

    #[cfg(test)]
    pub fn definir_retidos(&mut self, retidos: Vec<Aviso>) -> Option<Foto> {
        self.mudar(|_, atuais, _| *atuais = retidos)
    }

    /// Visão sem conteúdo: só modos e a contagem de retidos.
    pub fn publico(&self, agora_ms: i64) -> EstadoPublico {
        EstadoPublico {
            concentracao_ate_ms: self
                .estado
                .modos
                .concentracao_absoluta_ate_ms
                .filter(|ate| agora_ms < *ate),
            privado: self.estado.modos.privado,
            pausa_global: self.estado.modos.pausa_global,
            horario_inicio_min: self.estado.modos.silencio_inicio_min,
            horario_fim_min: self.estado.modos.silencio_fim_min,
            retidos: self.estado.retidos.len(),
        }
    }

    fn foto(&self) -> Foto {
        Foto {
            dir: self.dir.clone(),
            modos: self.estado.modos.clone(),
            retidos: self.estado.retidos.clone(),
            do_privado: self.estado.do_privado.clone(),
        }
    }

    /// Aplica a mudança. Sem diferença, não há o que gravar.
    fn mudar(
        &mut self,
        f: impl FnOnce(&mut Modos, &mut Vec<Aviso>, &mut Vec<String>),
    ) -> Option<Foto> {
        let antes = self.estado.clone();
        f(
            &mut self.estado.modos,
            &mut self.estado.retidos,
            &mut self.estado.do_privado,
        );
        if self.estado.modos != antes.modos {
            self.versao += 1;
        }
        (self.estado != antes).then(|| self.foto())
    }
}

struct Gravador {
    tx: Option<Sender<Foto>>,
    thread: Option<JoinHandle<()>>,
}

impl Gravador {
    fn iniciar() -> Self {
        let (tx, rx) = mpsc::channel();
        match std::thread::Builder::new()
            .name("proativo-silencio".into())
            .spawn(move || laco_de_gravacao(rx))
        {
            Ok(thread) => Self {
                tx: Some(tx),
                thread: Some(thread),
            },
            Err(_) => Self {
                tx: None,
                thread: None,
            },
        }
    }

    fn enviar(&self, foto: Foto) -> bool {
        self.tx.as_ref().is_some_and(|tx| tx.send(foto).is_ok())
    }

    fn encerrar(gravador: &Mutex<Self>) {
        let thread = {
            let mut g = gravador.lock().unwrap_or_else(PoisonError::into_inner);
            g.tx.take();
            g.thread.take()
        };
        if let Some(handle) = thread {
            let _ = handle.join();
        }
    }
}

/// Gravador único. Se a thread não puder subir ou já tiver sido encerrada, cada foto vira registro
/// de falha fora das travas, sem afetar o resto do app.
static GRAVADOR: OnceLock<Mutex<Gravador>> = OnceLock::new();

/// Grava cada foto na ordem de chegada, até o canal fechar. Assim a última mudança é a que fica.
fn laco_de_gravacao(rx: Receiver<Foto>) {
    for foto in rx {
        if !foto.gravar() {
            registrar_falha();
        }
    }
}

fn registrar_falha() {
    crate::log::line("proativo: não foi possível gravar o silêncio");
}

fn enviar_no_gravador(gravador: &OnceLock<Mutex<Gravador>>, foto: Foto) -> bool {
    let lock = gravador.get_or_init(|| Mutex::new(Gravador::iniciar()));
    let g = lock.lock().unwrap_or_else(PoisonError::into_inner);
    g.enviar(foto)
}

fn encerrar_gravador(gravador: &OnceLock<Mutex<Gravador>>) {
    let lock = gravador.get_or_init(|| {
        Mutex::new(Gravador {
            tx: None,
            thread: None,
        })
    });
    Gravador::encerrar(lock);
}

/// Estado do app. A trava é folha em relação ao log: o envio ao canal ocorre sob a trava para
/// preservar a ordem das fotos, e qualquer registro de falha acontece depois de soltar todas as
/// travas.
static SILENCIO: LazyLock<Mutex<Silencio>> =
    LazyLock::new(|| Mutex::new(Silencio::carregar(dir(), &SystemClock)));

fn alterar_com(
    silencio: &Mutex<Silencio>,
    gravador: &OnceLock<Mutex<Gravador>>,
    f: impl FnOnce(&mut Silencio) -> Option<Foto>,
) -> bool {
    // A foto vai para o gravador com a trava ainda segura: duas mudanças simultâneas chegam ao canal
    // na mesma ordem em que mudaram o estado, e a última sempre fica no disco. O registro de falha
    // só acontece depois de soltar as travas de `SILENCIO` e `GRAVADOR`.
    let enviada = {
        let mut s = silencio.lock().unwrap_or_else(PoisonError::into_inner);
        f(&mut s).map(|foto| enviar_no_gravador(gravador, foto))
    };
    if enviada == Some(false) {
        registrar_falha();
        return false;
    }
    true
}

fn alterar_no_app(f: impl FnOnce(&mut Silencio) -> Option<Foto>) {
    alterar_com(&SILENCIO, &GRAVADOR, f);
}

/// Fecha o canal do gravador e espera a thread `proativo-silencio` drenar todas as fotos pendentes.
/// Chamar antes de qualquer gravação retorna imediatamente sem subir thread; chamar duas vezes é
/// seguro.
pub fn shutdown() {
    encerrar_gravador(&GRAVADOR);
}

/// Carrega o silêncio salvo. Chamado uma vez na partida (`setup` do app), antes de qualquer mudança.
pub fn carregar_na_partida() {
    LazyLock::force(&SILENCIO);
}

/// Concentração absoluta até o instante dado (`None` desliga).
pub fn definir_concentracao(ate_ms: Option<i64>) {
    alterar_no_app(|s| s.definir_concentracao(ate_ms));
}

pub fn definir_privado(ligado: bool) {
    alterar_no_app(|s| s.definir_privado(ligado));
}

/// Horário de silêncio (`None` desliga). O par já vem validado por `validar_horario`.
pub fn definir_horario(horario: Option<(u32, u32)>) {
    alterar_no_app(|s| s.definir_horario(horario));
}

/// Atualiza `pausa_global` e agenda gravação em disco apenas se o estado mudou.
/// Restrita ao controlador autoritativo `crate::pausa_global`.
pub(crate) fn definir_pausa_global(
    _token: crate::pausa_global::PauseWriteToken,
    ligada: bool,
) -> bool {
    let mut mudou = false;
    alterar_no_app(|s| {
        let foto = s.definir_pausa_global(ligada);
        mudou = foto.is_some();
        foto
    });
    mudou
}

/// Cópia dos modos atuais, para o broker decidir um lote.
pub fn modos_no_app() -> Modos {
    #[cfg(not(test))]
    {
        SILENCIO
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .modos()
            .clone()
    }
    #[cfg(test)]
    {
        let mut modos = SILENCIO
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .modos()
            .clone();
        if let Some(privado) = PRIVADO_NESTE_TESTE.get() {
            modos.privado = privado;
        }
        modos
    }
}

/// Se o horário de silêncio AP05 está ativo neste instante. Fonte única para `is_quiet_now()` e `View.is_quiet`.
pub fn em_horario_no_app(agora_ms: i64) -> bool {
    let modos = modos_no_app();
    let minuto = super::minuto_do_dia(agora_ms);
    janela_de_silencio(minuto, modos.silencio_inicio_min, modos.silencio_fim_min)
}

/// Visão sem conteúdo do silêncio, para a ilha e o Hub.
pub fn estado_no_app(agora_ms: i64) -> EstadoPublico {
    SILENCIO
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .publico(agora_ms)
}

/// Estado que os comandos devolvem: modos e contagem, nunca conteúdo de aviso.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EstadoPublico {
    pub concentracao_ate_ms: Option<i64>,
    pub privado: bool,
    pub pausa_global: bool,
    /// Horário de silêncio em minutos do dia; `null` quando não há horário.
    pub horario_inicio_min: Option<u32>,
    pub horario_fim_min: Option<u32>,
    pub retidos: usize,
}

/// Pedido de um modo pela ilha ou pelo Hub. Não existe pedido de aprovação por silêncio.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "modo", rename_all = "camelCase")]
pub enum PedidoSilencio {
    /// `ateMs` ausente ou `null` desliga a concentração.
    Concentracao {
        #[serde(rename = "ateMs", default)]
        ate_ms: Option<i64>,
    },
    Privado {
        ligado: bool,
    },
    PausaGlobal {
        ligada: bool,
    },
    /// Início e fim em minutos do dia. Ambos ausentes ou `null` desligam o horário.
    Horario {
        #[serde(rename = "inicioMin", default)]
        inicio_min: Option<u32>,
        #[serde(rename = "fimMin", default)]
        fim_min: Option<u32>,
    },
}

/// Um horário de silêncio precisa de início e fim, ambos em 0..=1439 e diferentes um do outro.
/// `None` nos dois campos desliga. Janela que cruza a meia-noite (22h às 7h) é válida.
pub fn validar_horario(
    inicio_min: Option<u32>,
    fim_min: Option<u32>,
) -> Result<Option<(u32, u32)>, String> {
    match (inicio_min, fim_min) {
        (None, None) => Ok(None),
        (Some(inicio), Some(fim)) => {
            if inicio >= MINUTOS_DO_DIA || fim >= MINUTOS_DO_DIA {
                Err("horário de silêncio fora do dia (0 a 1439 minutos)".into())
            } else if inicio == fim {
                Err("o início e o fim do horário de silêncio não podem ser iguais".into())
            } else {
                Ok(Some((inicio, fim)))
            }
        }
        _ => Err("informe o início e o fim do horário de silêncio, ou desligue".into()),
    }
}

/// Um prazo de concentração precisa estar no futuro e no máximo `CONCENTRACAO_MAX_MS` adiante.
pub fn validar_concentracao(ate_ms: Option<i64>, agora_ms: i64) -> Result<Option<i64>, String> {
    match ate_ms {
        None => Ok(None),
        Some(ate) if ate > agora_ms && ate - agora_ms <= CONCENTRACAO_MAX_MS => Ok(Some(ate)),
        Some(_) => Err("prazo da concentração fora do intervalo permitido".into()),
    }
}

// ── Prévia das decisões (AP05.1) ─────────────────────────────────────────────
//
// Mostra, para quatro exemplos sintéticos fixos, o que aconteceria agora: entregar, segurar até
// HH:MM ou descartar. Usa `ensaiar`, ou seja, a mesma `decidir` do caminho real (`triar`, em
// contexto normal). Não grava, não envia e não mexe nos retidos: recebe só uma cópia dos modos.

/// Ação que a prévia mostra para um exemplo.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AcaoPrevia {
    EntregarAgora,
    SegurarAte,
    Segurar,
    Descartar,
}

/// Uma linha da prévia. `ate` vem preenchido só quando a retenção tem horário (concentração ou
/// janela de silêncio). `motivo` sai em pt-BR, direto do núcleo. `impedido` diz o que o silêncio
/// tira agora (só quando segura ou descarta). `mudou` compara com o ensaio sem modos (só quando a
/// decisão difere). `retorno` explica o retorno do Windows (só quando segura).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviaExemplo {
    pub id: &'static str,
    pub acao: AcaoPrevia,
    pub ate: Option<String>,
    pub canais: Vec<&'static str>,
    pub motivo: String,
    pub impedido: Option<String>,
    pub mudou: Option<String>,
    pub retorno: Option<String>,
}

/// A prévia inteira. `versao_regra` diz a que versão dos modos ela vale.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviaDasDecisoes {
    pub exemplos: Vec<PreviaExemplo>,
    pub versao_regra: u64,
}

/// Exemplo fixo. Id e assunto são rótulos inventados (sem dado real), e o assunto sai com hash.
fn exemplo(
    id: &'static str,
    assunto: &str,
    prioridade: Prioridade,
    vence_ms: Option<i64>,
    pedido_de_aprovacao: bool,
    agora_ms: i64,
) -> (&'static str, Aviso) {
    let aviso = Aviso {
        id: id.into(),
        assunto: id_do_assunto(assunto),
        prioridade,
        e_pedido_de_aprovacao: pedido_de_aprovacao,
        vence_ms,
        resolvido: false,
        criado_ms: agora_ms - 60_000,
        tipo_alerta: None,
        alvo_opaco: None,
    };
    (id, aviso)
}

/// Os cinco exemplos da prévia: aviso de mensagem esperando, tarefa vencendo, compromisso da
/// agenda, aviso que vence durante o silêncio e resumo do dia. Todos passam pelo silêncio no caminho
/// real (broker e vigia); pedidos de permissão de agente não entram, porque vão direto à ilha pelo
/// hook e o silêncio não os toca.
fn exemplos_sinteticos(agora_ms: i64) -> Vec<(&'static str, Aviso)> {
    vec![
        exemplo(
            "mensagem",
            "exemplo-conversa",
            Prioridade::Alta,
            None,
            false,
            agora_ms,
        ),
        exemplo(
            "tarefa",
            "exemplo-tarefa",
            Prioridade::Media,
            Some(agora_ms + 3_600_000),
            false,
            agora_ms,
        ),
        exemplo(
            "compromisso",
            "exemplo-agenda",
            Prioridade::Alta,
            Some(agora_ms + 1_800_000),
            false,
            agora_ms,
        ),
        exemplo(
            "vencimento",
            "exemplo-vencimento",
            Prioridade::Media,
            Some(agora_ms + 20 * 60_000),
            false,
            agora_ms,
        ),
        exemplo(
            "resumo",
            "exemplo-resumo",
            Prioridade::Informativa,
            None,
            false,
            agora_ms,
        ),
    ]
}

/// "HH:MM" na hora local do dono, para "segurar até".
fn hora_minuto(ms: i64) -> String {
    let (_, _, _, hora, minuto) = local_parts_at(ms, TODO_TIME_ZONE);
    format!("{hora:02}:{minuto:02}")
}

/// Quando a retenção termina, em instante e em "HH:MM". É o maior fim entre a concentração ativa e
/// a janela de silêncio ativa: o aviso só sai quando nenhuma das duas segura mais.
fn fim_da_retencao(modos: &Modos, agora_ms: i64, minuto: u32) -> Option<(i64, String)> {
    let concentracao = modos
        .concentracao_absoluta_ate_ms
        .filter(|ate| agora_ms < *ate)
        .map(|ate| (ate, hora_minuto(ate)));
    let janela = modos
        .silencio_fim_min
        .filter(|_| janela_de_silencio(minuto, modos.silencio_inicio_min, modos.silencio_fim_min))
        .map(|fim| {
            // Início do minuto `fim` (o relógio local anda em minutos inteiros): a janela fecha aí.
            let falta = (fim + MINUTOS_DO_DIA - minuto) % MINUTOS_DO_DIA;
            let inicio_do_minuto = agora_ms - agora_ms.rem_euclid(60_000);
            let ms = inicio_do_minuto + i64::from(falta) * 60_000;
            (ms, format!("{:02}:{:02}", fim / 60, fim % 60))
        });
    match (concentracao, janela) {
        (Some(c), Some(j)) => Some(if c.0 >= j.0 { c } else { j }),
        (c, j) => c.or(j),
    }
}

/// "não toca som nem abre a ilha": o que o silêncio tira de cada canal, em pt-BR.
fn impedido_por(canais: &[Canal]) -> String {
    let verbos: Vec<&str> = canais
        .iter()
        .map(|c| match c {
            Canal::Som => "toca som",
            Canal::Ilha => "abre a ilha",
            Canal::Toast => "mostra aviso na tela",
            Canal::Resumo => "entra no resumo",
        })
        .collect();
    let mut frase = format!("não {}", verbos.first().copied().unwrap_or("sai"));
    for verbo in verbos.iter().skip(1) {
        frase.push_str(if verbos.len() == 2 { " nem " } else { ", nem " });
        frase.push_str(verbo);
    }
    frase
}

/// Retorno do Windows para um aviso retido. Se ele vence antes do fim da retenção, deixa isso
/// explícito: vencido não sai depois.
fn retorno_para(aviso: &Aviso, fim_ms: Option<i64>) -> String {
    match (aviso.vence_ms, fim_ms) {
        (Some(vence), Some(fim)) if vence < fim => format!(
            "Vence às {}, antes do fim do silêncio: quando ele acabar, já não sai.",
            hora_minuto(vence)
        ),
        _ => "Ao voltar da suspensão do Windows depois do fim, sai uma vez, só o que ainda vale. \
              Isso acontece no primeiro ciclo do app depois do fim, em até 60 s."
            .into(),
    }
}

/// Prévia pura: só lê os modos e a versão. Não toca em arquivo, em retidos nem em canal de envio.
pub fn previa_com(
    modos: &Modos,
    versao_regra: u64,
    agora_ms: i64,
    minuto: u32,
) -> PreviaDasDecisoes {
    let exemplos_fixos = exemplos_sinteticos(agora_ms);
    let ensaio = Ensaio {
        eventos: exemplos_fixos
            .iter()
            .map(|(_, a)| (a.clone(), Contexto::Normal))
            .collect(),
        modos: modos.clone(),
        minuto_do_dia: minuto,
        agora_ms,
        versao_regra,
    };
    let fim = fim_da_retencao(modos, agora_ms, minuto);
    let exemplos = ensaiar(&ensaio, None)
        .into_iter()
        .zip(exemplos_fixos.iter())
        .map(|(previa, (id, aviso))| {
            let (acao, ate, canais) = match &previa.veredito {
                Veredito::Entregar { canais } => (
                    AcaoPrevia::EntregarAgora,
                    None,
                    canais.iter().map(|c| nome_canal(*c)).collect(),
                ),
                Veredito::Segurar { .. } => match &fim {
                    Some((_, ate)) => (AcaoPrevia::SegurarAte, Some(ate.clone()), Vec::new()),
                    None => (AcaoPrevia::Segurar, None, Vec::new()),
                },
                Veredito::Bloquear { .. } => (AcaoPrevia::Descartar, None, Vec::new()),
            };
            let motivo = if aviso.e_pedido_de_aprovacao {
                format!(
                    "{}. Pedido de aprovação: o silêncio nunca aprova.",
                    previa.por_que_agora
                )
            } else {
                previa.por_que_agora
            };
            // Explicações: o que o silêncio tira, e o que muda em relação ao ensaio sem modos.
            let padrao = canais_padrao(aviso.prioridade);
            let (impedido, retorno) = match &previa.veredito {
                Veredito::Entregar { .. } => (None, None),
                Veredito::Segurar { .. } => (
                    Some(format!("{} agora", impedido_por(&padrao))),
                    Some(retorno_para(aviso, fim.as_ref().map(|f| f.0))),
                ),
                Veredito::Bloquear { .. } => (
                    Some(format!("{} e não volta depois", impedido_por(&padrao))),
                    None,
                ),
            };
            let sem_modos = decidir(
                aviso,
                Contexto::Normal,
                &Modos::default(),
                agora_ms,
                minuto,
                None,
            );
            let mudou = (sem_modos != previa.veredito).then(|| {
                let antes = format!("sem silêncio sairia agora por {}", lista_canais(&padrao));
                let depois = match (&previa.veredito, &fim) {
                    (Veredito::Entregar { canais }, _) => {
                        format!("agora sai por {}", lista_canais(canais))
                    }
                    (Veredito::Segurar { .. }, Some((_, ate))) => {
                        format!("agora fica retido até {ate}")
                    }
                    (Veredito::Segurar { .. }, None) => "agora fica retido".into(),
                    (Veredito::Bloquear { .. }, _) => "agora é descartado".into(),
                };
                format!("{antes}; {depois}")
            });
            PreviaExemplo {
                id,
                acao,
                ate,
                canais,
                motivo,
                impedido,
                mudou,
                retorno,
            }
        })
        .collect();
    PreviaDasDecisoes {
        exemplos,
        versao_regra,
    }
}

/// Prévia do estado vivo. Só lê; a versão junto com os modos é o que a prévia usa.
pub fn previa_do_silencio(silencio: &Silencio, agora_ms: i64, minuto: u32) -> PreviaDasDecisoes {
    previa_com(silencio.modos(), silencio.versao(), agora_ms, minuto)
}

/// Prévia do estado do app. A trava é segurada só para ler.
pub fn previa_no_app(agora_ms: i64, minuto: u32) -> PreviaDasDecisoes {
    let silencio = SILENCIO.lock().unwrap_or_else(PoisonError::into_inner);
    previa_do_silencio(&silencio, agora_ms, minuto)
}

/// Prévia das decisões para a página Avisos do Hub. Só o Hub chama. Não grava nem envia nada.
#[tauri::command]
pub fn proativo_previa(window: WebviewWindow) -> Result<PreviaDasDecisoes, String> {
    crate::window_guard::only_hub(&window)?;
    let agora = SystemClock.now_ms();
    Ok(previa_no_app(agora, super::minuto_do_dia(agora)))
}

/// Lê o silêncio atual. Só a ilha e o Hub chegam aqui.
/// Se o horário de silêncio configurado pelo dono vale agora (fonte única em `silencio`).
#[tauri::command]
pub fn proativo_em_silencio() -> bool {
    crate::avisos::is_quiet_now()
}

#[tauri::command]
pub fn proativo_silencio_estado(window: WebviewWindow) -> Result<EstadoPublico, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    Ok(estado_no_app(SystemClock.now_ms()))
}

/// Liga ou desliga um modo de silêncio. Devolve o estado depois da mudança.
#[tauri::command]
pub fn proativo_silencio_definir(
    window: WebviewWindow,
    pedido: PedidoSilencio,
) -> Result<EstadoPublico, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    let agora = SystemClock.now_ms();
    match pedido {
        PedidoSilencio::Concentracao { ate_ms } => {
            let validado = validar_concentracao(ate_ms, agora)?;
            definir_concentracao(validado);
            if validado.is_some() {
                let sinal = crate::memoria::hub::sinal_foco(agora);
                let _ = crate::memoria::hub::registrar_inferencia_no_app(sinal, agora);
            }
        }
        PedidoSilencio::Privado { ligado } => {
            definir_privado(ligado);
            crate::memoria::hub::marcar_privado(ligado, agora);
        }
        PedidoSilencio::PausaGlobal { ligada } => {
            crate::pausa_global::set_paused(window.app_handle(), ligada);
            return Ok(estado_no_app(agora));
        }
        PedidoSilencio::Horario {
            inicio_min,
            fim_min,
        } => {
            let validado = validar_horario(inicio_min, fim_min)?;
            definir_horario(validado);
            if let Some((ini, fim)) = validado {
                let sinal = crate::memoria::hub::sinal_horario_silencio(ini, fim, agora);
                let _ = crate::memoria::hub::registrar_inferencia_no_app(sinal, agora);
            }
            // Atualiza também quem lê `isQuiet` pela visão do pró-ativo.
            let _ = window.emit("proativo-changed", ());
        }
    }
    // A ilha e o Hub leem de novo ao ouvir isto: a concentração que um mudou aparece no outro.
    let _ = window.emit("proativo-silencio-changed", ());
    Ok(estado_no_app(agora))
}

#[cfg(test)]
thread_local! {
    /// Sobrescrita local à thread para testes de modo privado sem corrida entre testes paralelos.
    static PRIVADO_NESTE_TESTE: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
pub(crate) struct PrivadoTestGuard {
    prev: Option<bool>,
}

#[cfg(test)]
impl PrivadoTestGuard {
    pub(crate) fn set(&mut self, privado: bool) {
        PRIVADO_NESTE_TESTE.set(Some(privado));
    }
}

#[cfg(test)]
impl Drop for PrivadoTestGuard {
    fn drop(&mut self) {
        PRIVADO_NESTE_TESTE.set(self.prev);
    }
}

#[cfg(test)]
pub(crate) fn privado_test_guard(privado: bool) -> PrivadoTestGuard {
    let prev = PRIVADO_NESTE_TESTE.replace(Some(privado));
    PrivadoTestGuard { prev }
}

#[cfg(test)]
pub(crate) fn definir_pausa_global_em_memoria_para_teste(ligada: bool) -> bool {
    let mut s = SILENCIO.lock().unwrap_or_else(PoisonError::into_inner);
    s.definir_pausa_global(ligada).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cotas::tests::FakeClock;
    use crate::cotas::Clock;

    fn agora() -> i64 {
        FakeClock::at(2026, 12, 15, 12, 0).now_ms()
    }

    const MEIO_DIA: u32 = 12 * 60;

    fn aviso(id: &str, assunto: &str, prioridade: Prioridade) -> Aviso {
        Aviso {
            id: id.into(),
            assunto: id_do_assunto(assunto),
            prioridade,
            e_pedido_de_aprovacao: false,
            vence_ms: None,
            resolvido: false,
            criado_ms: 1,
            tipo_alerta: None,
            alvo_opaco: None,
        }
    }

    fn com_concentracao(agora_ms: i64) -> Modos {
        Modos {
            concentracao_absoluta_ate_ms: Some(agora_ms + 3_600_000),
            ..Modos::default()
        }
    }

    fn todas() -> [Prioridade; 5] {
        [
            Prioridade::Critica,
            Prioridade::Alta,
            Prioridade::Media,
            Prioridade::Baixa,
            Prioridade::Informativa,
        ]
    }

    #[test]
    fn concentracao_absoluta_segura_todos_os_canais_inclusive_critica() {
        let t = agora();
        let modos = com_concentracao(t);
        let critica = aviso("c", "pagamento", Prioridade::Critica);
        let v = decidir(&critica, Contexto::Normal, &modos, t, MEIO_DIA, Some(true));
        assert!(matches!(v, Veredito::Segurar { .. }), "{v:?}");
        // Depois do fim, a crítica volta a sair pela ilha, som e toast.
        let depois = Modos {
            concentracao_absoluta_ate_ms: Some(t),
            ..Modos::default()
        };
        assert_eq!(
            decidir(&critica, Contexto::Normal, &depois, t, MEIO_DIA, None),
            Veredito::Entregar {
                canais: vec![Canal::Ilha, Canal::Som, Canal::Toast]
            }
        );
    }

    #[test]
    fn uma_de_cada_prioridade_em_concentracao_nao_entrega_nada() {
        let t = agora();
        let modos = com_concentracao(t);
        for (i, p) in todas().into_iter().enumerate() {
            let a = aviso(&format!("a{i}"), "assunto", p);
            let v = decidir(&a, Contexto::Normal, &modos, t, MEIO_DIA, Some(true));
            assert!(matches!(v, Veredito::Segurar { .. }), "{p:?}: {v:?}");
        }
    }

    #[test]
    fn aprovacao_pendente_nunca_e_aceita_por_silencio() {
        let t = agora();
        let mut pedido = aviso("ap", "instalar", Prioridade::Critica);
        pedido.e_pedido_de_aprovacao = true;
        // Durante o silêncio, segura. Não vira aprovado.
        let modos = com_concentracao(t);
        assert!(matches!(
            decidir(&pedido, Contexto::Normal, &modos, t, MEIO_DIA, None),
            Veredito::Segurar { .. }
        ));
        // Ao expirar, ele só volta como pendente; nunca como resolvido.
        let depois = Modos::default();
        assert!(!pedido.resolvido, "silêncio não resolve o pedido");
        assert!(matches!(
            decidir(&pedido, Contexto::Normal, &depois, t, MEIO_DIA, None),
            Veredito::Entregar { .. }
        ));
        // Um pedido vencido durante o silêncio é descartado, não aceito.
        let mut vencido = pedido.clone();
        vencido.vence_ms = Some(t - 1);
        assert_eq!(
            decidir(&vencido, Contexto::Normal, &depois, t, MEIO_DIA, None),
            Veredito::Bloquear {
                motivo: "já resolvido ou vencido".into()
            }
        );
    }

    #[test]
    fn pausa_global_prevalece_sobre_tudo() {
        let t = agora();
        let modos = Modos {
            pausa_global: true,
            ..Modos::default()
        };
        for p in todas() {
            let a = aviso("p", "pagamento", p);
            assert!(
                matches!(
                    decidir(&a, Contexto::Normal, &modos, t, MEIO_DIA, Some(true)),
                    Veredito::Bloquear { .. }
                ),
                "{p:?}"
            );
        }
    }

    #[test]
    fn privado_nao_e_concentracao_nem_pausa() {
        let t = agora();
        let publico = Modos::default();
        let privado = Modos {
            privado: true,
            ..Modos::default()
        };
        for p in todas() {
            let a = aviso("q", "x", p);
            assert_eq!(
                decidir(&a, Contexto::Normal, &privado, t, MEIO_DIA, Some(true)),
                decidir(&a, Contexto::Normal, &publico, t, MEIO_DIA, Some(true)),
                "{p:?}"
            );
        }
        // Privado sozinho não é pausa: a crítica normal sai.
        assert!(matches!(
            decidir(
                &aviso("q", "x", Prioridade::Critica),
                Contexto::Normal,
                &privado,
                t,
                MEIO_DIA,
                None
            ),
            Veredito::Entregar { .. }
        ));
    }

    #[test]
    fn silencio_cruzando_meia_noite() {
        let t = agora();
        let modos = Modos {
            silencio_inicio_min: Some(22 * 60),
            silencio_fim_min: Some(7 * 60),
            ..Modos::default()
        };
        let critica = aviso("c", "x", Prioridade::Critica);
        let seguro = |m: u32| {
            matches!(
                decidir(&critica, Contexto::Normal, &modos, t, m, None),
                Veredito::Segurar { .. }
            )
        };
        assert!(seguro(23 * 60));
        assert!(seguro(0));
        assert!(seguro(6 * 60 + 59));
        assert!(!seguro(7 * 60));
        assert!(!seguro(MEIO_DIA));
        // Janela que não cruza a meia-noite.
        let tarde = Modos {
            silencio_inicio_min: Some(13 * 60),
            silencio_fim_min: Some(14 * 60),
            ..Modos::default()
        };
        assert!(matches!(
            decidir(&critica, Contexto::Normal, &tarde, t, 13 * 60 + 30, None),
            Veredito::Segurar { .. }
        ));
        assert!(matches!(
            decidir(&critica, Contexto::Normal, &tarde, t, 14 * 60, None),
            Veredito::Entregar { .. }
        ));
        // Valores inválidos ou início igual ao fim não seguram nada.
        assert!(!janela_de_silencio(100, Some(50), Some(50)));
        assert!(!janela_de_silencio(100, Some(2000), Some(5)));
    }

    #[test]
    fn informativo_vai_para_o_resumo_e_relevante_para_a_ilha() {
        let t = agora();
        let modos = Modos::default();
        let info = aviso("i", "ci", Prioridade::Informativa);
        assert_eq!(
            decidir(&info, Contexto::Normal, &modos, t, MEIO_DIA, None),
            Veredito::Entregar {
                canais: vec![Canal::Resumo]
            }
        );
        for p in [
            Prioridade::Critica,
            Prioridade::Alta,
            Prioridade::Media,
            Prioridade::Baixa,
        ] {
            let a = aviso("r", "x", p);
            match decidir(&a, Contexto::Normal, &modos, t, MEIO_DIA, None) {
                Veredito::Entregar { canais } => {
                    assert!(canais.contains(&Canal::Ilha), "{p:?} sem ilha");
                    assert!(!canais.contains(&Canal::Resumo), "{p:?} no resumo");
                }
                outro => panic!("{p:?} deveria sair: {outro:?}"),
            }
        }
    }

    #[test]
    fn ensaio_decide_igual_a_execucao() {
        let t = agora();
        let modos = Modos::default();
        let eventos: Vec<(Aviso, Contexto)> = todas()
            .into_iter()
            .enumerate()
            .map(|(i, p)| (aviso(&format!("e{i}"), "x", p), Contexto::Normal))
            .collect();
        let ensaio = Ensaio {
            eventos: eventos.clone(),
            modos: modos.clone(),
            minuto_do_dia: MEIO_DIA,
            agora_ms: t,
            versao_regra: 1,
        };
        let previas = ensaiar(&ensaio, Some(true));
        assert_eq!(previas.len(), eventos.len());
        for (previa, (aviso, contexto)) in previas.iter().zip(eventos.iter()) {
            assert_eq!(previa.aviso_id, aviso.id);
            assert_eq!(
                previa.veredito,
                decidir(aviso, *contexto, &modos, t, MEIO_DIA, Some(true))
            );
        }
    }

    #[test]
    fn ensaio_nao_tem_efeitos_e_e_deterministico() {
        let t = agora();
        let ensaio = Ensaio {
            eventos: vec![(aviso("a", "x", Prioridade::Alta), Contexto::Normal)],
            modos: com_concentracao(t),
            minuto_do_dia: MEIO_DIA,
            agora_ms: t,
            versao_regra: 7,
        };
        let antes = ensaio.clone();
        let primeira = ensaiar(&ensaio, None);
        let segunda = ensaiar(&ensaio, None);
        assert_eq!(primeira, segunda);
        assert_eq!(ensaio, antes, "ensaiar não pode mudar o ensaio");
        assert!(matches!(primeira[0].veredito, Veredito::Segurar { .. }));
        assert_eq!(primeira[0].o_que_foi_impedido, "sairia por ilha, toast");
    }

    fn pasta_de_teste(nome: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("lumen-silencio-{nome}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn persistencia_ida_e_volta_preserva_modos_e_retidos() {
        let dir = pasta_de_teste("ida-volta");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let t = relogio.now_ms();
        let modos = Modos {
            concentracao_absoluta_ate_ms: Some(t + 3_600_000),
            privado: true,
            ..Modos::default()
        };
        let mut retido = aviso("r1", "pagamento", Prioridade::Critica);
        retido.vence_ms = Some(t + 86_400_000);
        assert!(salvar_em(&dir, &modos, &[retido.clone()]));

        let volta = carregar_de(&dir, &relogio);
        assert_eq!(volta.modos, modos);
        // O assunto volta como id opaco, igual ao de antes de gravar; o resto do aviso é idêntico.
        assert_eq!(volta.retidos, vec![retido]);
        // O arquivo não guarda o rótulo legível.
        let raw = std::fs::read_to_string(dir.join(ARQUIVO_SILENCIO)).unwrap();
        assert!(!raw.contains("pagamento"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn id_do_assunto_fica_estavel_em_tres_ciclos_salvar_carregar() {
        let dir = pasta_de_teste("ciclos");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let t = relogio.now_ms();
        let modos = Modos::default();
        let mut retidos = vec![aviso("r1", "pagamento", Prioridade::Critica)];
        retidos[0].vence_ms = Some(t + 86_400_000);
        let esperado = id_do_assunto("pagamento");
        for ciclo in 1..=3 {
            assert!(salvar_em(&dir, &modos, &retidos), "ciclo {ciclo}");
            retidos = carregar_de(&dir, &relogio).retidos;
            assert_eq!(retidos[0].assunto, esperado, "ciclo {ciclo}");
        }
        // Depois de três gravações, o arquivo ainda guarda o mesmo id e nenhum texto.
        let raw = std::fs::read_to_string(dir.join(ARQUIVO_SILENCIO)).unwrap();
        assert!(raw.contains(&esperado));
        assert!(!raw.contains("pagamento"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn id_de_privado_sem_retido_correspondente_nao_fica_guardado() {
        let dir = pasta_de_teste("privado-fantasma");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(ARQUIVO_SILENCIO),
            r#"{"privado":true,"retidosDoPrivado":["fantasma"]}"#,
        )
        .unwrap();
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let volta = carregar_de(&dir, &relogio);
        assert!(volta.modos.privado);
        assert!(volta.do_privado.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_arquivo_ausente_vira_estado_padrao() {
        let dir = pasta_de_teste("ausente");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        assert_eq!(carregar_de(&dir, &relogio), EstadoSilencio::default());
    }

    #[test]
    fn persistencia_arquivo_corrompido_vira_estado_padrao() {
        let dir = pasta_de_teste("corrompido");
        std::fs::create_dir_all(&dir).unwrap();
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        // Texto que não é JSON.
        std::fs::write(dir.join(ARQUIVO_SILENCIO), b"{ isto nao e json").unwrap();
        assert_eq!(carregar_de(&dir, &relogio), EstadoSilencio::default());
        // JSON válido, mas com tipo errado: também não silencia nada.
        std::fs::write(
            dir.join(ARQUIVO_SILENCIO),
            br#"{"privado":"sim","pausaGlobal":1}"#,
        )
        .unwrap();
        assert_eq!(carregar_de(&dir, &relogio), EstadoSilencio::default());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_silencio_vencido_durante_o_reinicio_e_descartado() {
        let dir = pasta_de_teste("vencido");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let t = relogio.now_ms();
        let modos = Modos {
            concentracao_absoluta_ate_ms: Some(t + 3_600_000),
            ..Modos::default()
        };
        let mut vence_logo = aviso("vencido", "x", Prioridade::Alta);
        vence_logo.vence_ms = Some(t + 1_800_000);
        let mut resolvido = aviso("resolvido", "x", Prioridade::Alta);
        resolvido.resolvido = true;
        let mut vigente_ainda = aviso("vigente", "x", Prioridade::Alta);
        vigente_ainda.vence_ms = Some(t + 5 * 3_600_000);
        assert!(salvar_em(
            &dir,
            &modos,
            &[vence_logo, resolvido, vigente_ainda]
        ));

        // O aparelho ficou desligado por duas horas.
        relogio.advance_min(120);
        let volta = carregar_de(&dir, &relogio);
        // A concentração acabou: não sobra nada ativo.
        assert_eq!(volta.modos.concentracao_absoluta_ate_ms, None);
        // Só o aviso ainda válido sobrevive.
        let ids: Vec<&str> = volta.retidos.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids, vec!["vigente"]);
        // Com o silêncio terminado, a crítica volta a sair normalmente.
        let critica = aviso("c", "x", Prioridade::Critica);
        assert!(matches!(
            decidir(
                &critica,
                Contexto::Normal,
                &volta.modos,
                relogio.now_ms(),
                MEIO_DIA,
                None
            ),
            Veredito::Entregar { .. }
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_pausa_global_sobrevive_ao_reinicio() {
        let dir = pasta_de_teste("pausa");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let t = relogio.now_ms();
        let modos = Modos {
            pausa_global: true,
            ..Modos::default()
        };
        assert!(salvar_em(&dir, &modos, &[]));

        // Outro dia, outro reinício: a pausa continua valendo para tudo, inclusive crítico.
        relogio.advance_min(24 * 60);
        let volta = carregar_de(&dir, &relogio);
        assert!(volta.modos.pausa_global);
        for p in todas() {
            let a = aviso("p", "x", p);
            assert!(
                matches!(
                    decidir(&a, Contexto::Normal, &volta.modos, t, MEIO_DIA, Some(true)),
                    Veredito::Bloquear { .. }
                ),
                "{p:?}"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_salvar_substitui_e_nao_deixa_temporario() {
        let dir = pasta_de_teste("atomica");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        assert!(salvar_em(
            &dir,
            &Modos {
                privado: true,
                ..Modos::default()
            },
            &[]
        ));
        assert!(salvar_em(&dir, &Modos::default(), &[]));
        assert!(!carregar_de(&dir, &relogio).modos.privado);
        let nomes: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(nomes, vec![ARQUIVO_SILENCIO.to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ligacao_carga_na_partida_com_arquivo_valido_restaura_modos_e_retidos() {
        let dir = pasta_de_teste("ligacao-valido");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let t = relogio.now_ms();
        let modos = Modos {
            concentracao_absoluta_ate_ms: Some(t + 3_600_000),
            privado: true,
            pausa_global: true,
            ..Modos::default()
        };
        let mut retido = aviso("r1", "pagamento", Prioridade::Critica);
        retido.vence_ms = Some(t + 86_400_000);
        assert!(salvar_em(&dir, &modos, &[retido]));

        let s = Silencio::carregar(dir.clone(), &relogio);
        assert_eq!(s.modos().concentracao_absoluta_ate_ms, Some(t + 3_600_000));
        assert!(s.modos().privado);
        assert!(s.modos().pausa_global);
        assert_eq!(s.retidos().len(), 1);
        assert_eq!(s.retidos()[0].id, "r1");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ligacao_carga_na_partida_com_arquivo_ausente_ou_corrompido_vira_padrao() {
        let dir = pasta_de_teste("ligacao-ruim");
        std::fs::create_dir_all(&dir).unwrap();
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);

        // Ausente: padrão, nada silenciado.
        let s = Silencio::carregar(dir.clone(), &relogio);
        assert_eq!(s.modos(), &Modos::default());
        assert!(s.retidos().is_empty());

        // Corrompido: também padrão, sem pânico.
        std::fs::write(dir.join(ARQUIVO_SILENCIO), b"{ isto nao e json").unwrap();
        let s = Silencio::carregar(dir.clone(), &relogio);
        assert_eq!(s.modos(), &Modos::default());
        assert!(s.retidos().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ligacao_cada_mudanca_de_modo_grava_e_sobrevive_a_nova_carga() {
        let dir = pasta_de_teste("ligacao-mudancas");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let t = relogio.now_ms();
        let mut s = Silencio::carregar(dir.clone(), &relogio);

        // Cada mudança gera uma foto; gravada, o arquivo já reflete o novo valor.
        let foto = s.definir_concentracao(Some(t + 3_600_000)).expect("mudou");
        assert!(foto.gravar());
        assert_eq!(
            carregar_de(&dir, &relogio)
                .modos
                .concentracao_absoluta_ate_ms,
            Some(t + 3_600_000)
        );

        let foto = s.definir_privado(true).expect("mudou");
        assert!(foto.gravar());
        assert!(carregar_de(&dir, &relogio).modos.privado);

        let foto = s.definir_pausa_global(true).expect("mudou");
        assert!(foto.gravar());
        assert!(carregar_de(&dir, &relogio).modos.pausa_global);

        let foto = s
            .definir_retidos(vec![aviso("r1", "pagamento", Prioridade::Alta)])
            .expect("mudou");
        assert!(foto.gravar());
        assert_eq!(carregar_de(&dir, &relogio).retidos.len(), 1);

        // Desligar também grava: a última mudança é a que fica.
        let foto = s.definir_privado(false).expect("mudou");
        assert!(foto.gravar());
        assert!(!carregar_de(&dir, &relogio).modos.privado);

        // Uma nova carga, como na partida seguinte, vê o mesmo estado.
        let volta = Silencio::carregar(dir.clone(), &relogio);
        assert_eq!(
            volta.modos().concentracao_absoluta_ate_ms,
            Some(t + 3_600_000)
        );
        assert!(!volta.modos().privado);
        assert!(volta.modos().pausa_global);
        assert_eq!(volta.retidos().len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ligacao_mudanca_sem_efeito_nao_gera_gravacao() {
        let dir = pasta_de_teste("ligacao-sem-efeito");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let mut s = Silencio::carregar(dir.clone(), &relogio);
        assert!(s.definir_privado(false).is_none());
        assert!(s.definir_pausa_global(false).is_none());
        assert!(s.definir_concentracao(None).is_none());
        assert!(s.definir_retidos(Vec::new()).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ligacao_falha_de_gravacao_devolve_falso_sem_panico() {
        let base = pasta_de_teste("ligacao-falha");
        std::fs::create_dir_all(&base).unwrap();
        // Um arquivo onde deveria haver uma pasta: criar a pasta falha.
        let bloqueio = base.join("bloqueio");
        std::fs::write(&bloqueio, b"x").unwrap();
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let mut s = Silencio::carregar(bloqueio.join("sub"), &relogio);
        let foto = s.definir_privado(true).expect("mudou");
        assert!(!foto.gravar());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn ligacao_gravador_escreve_na_ordem_e_o_ultimo_estado_fica() {
        let dir = pasta_de_teste("ligacao-ordem");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let mut s = Silencio::carregar(dir.clone(), &relogio);
        let ligada = s.definir_privado(true).expect("mudou");
        let desligada = s.definir_privado(false).expect("mudou");

        let (tx, rx) = mpsc::channel();
        tx.send(ligada).unwrap();
        tx.send(desligada).unwrap();
        drop(tx);
        // Com o canal fechado, o laço termina depois de gravar as duas fotos em ordem.
        laco_de_gravacao(rx);
        assert!(!carregar_de(&dir, &relogio).modos.privado);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── Comandos e estado público ────────────────────────────────────────────

    #[test]
    fn estado_publico_so_traz_modos_e_contagem() {
        let dir = pasta_de_teste("publico");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let t0 = relogio.now_ms();
        let mut s = Silencio::carregar(dir.clone(), &relogio);
        s.definir_concentracao(Some(t0 + 60 * 60_000));
        s.definir_retidos(vec![aviso("r1", "conversa-secreta", Prioridade::Alta)]);
        let e = s.publico(t0);
        assert_eq!(
            e,
            EstadoPublico {
                concentracao_ate_ms: Some(t0 + 60 * 60_000),
                privado: false,
                pausa_global: false,
                horario_inicio_min: None,
                horario_fim_min: None,
                retidos: 1,
            }
        );
        // Depois do prazo, a concentração não aparece mais.
        assert_eq!(s.publico(t0 + 61 * 60_000).concentracao_ate_ms, None);
        let json = serde_json::to_string(&e).unwrap();
        assert!(json.contains("\"retidos\":1"));
        assert!(!json.contains("conversa-secreta"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn comandos_validam_o_prazo_da_concentracao() {
        let t = agora();
        assert_eq!(validar_concentracao(None, t), Ok(None));
        assert_eq!(
            validar_concentracao(Some(t + 60_000), t),
            Ok(Some(t + 60_000))
        );
        assert!(validar_concentracao(Some(t), t).is_err());
        assert!(validar_concentracao(Some(t - 1), t).is_err());
        assert!(validar_concentracao(Some(t + CONCENTRACAO_MAX_MS + 1), t).is_err());
        assert!(validar_concentracao(Some(t + CONCENTRACAO_MAX_MS), t).is_ok());
    }

    #[test]
    fn pedidos_do_comando_aceitam_so_os_modos_conhecidos() {
        let ok: PedidoSilencio =
            serde_json::from_str(r#"{"modo":"concentracao","ateMs":1000}"#).unwrap();
        assert_eq!(ok, PedidoSilencio::Concentracao { ate_ms: Some(1000) });
        let desliga: PedidoSilencio = serde_json::from_str(r#"{"modo":"concentracao"}"#).unwrap();
        assert_eq!(desliga, PedidoSilencio::Concentracao { ate_ms: None });
        let horario: PedidoSilencio =
            serde_json::from_str(r#"{"modo":"horario","inicioMin":1320,"fimMin":420}"#).unwrap();
        assert_eq!(
            horario,
            PedidoSilencio::Horario {
                inicio_min: Some(1320),
                fim_min: Some(420)
            }
        );
        let desliga: PedidoSilencio =
            serde_json::from_str(r#"{"modo":"horario","inicioMin":null,"fimMin":null}"#).unwrap();
        assert_eq!(
            desliga,
            PedidoSilencio::Horario {
                inicio_min: None,
                fim_min: None
            }
        );
        assert!(serde_json::from_str::<PedidoSilencio>(
            r#"{"modo":"horario","inicioMin":"22:00"}"#
        )
        .is_err());
        assert!(serde_json::from_str::<PedidoSilencio>(r#"{"modo":"aprovar"}"#).is_err());
        assert!(
            serde_json::from_str::<PedidoSilencio>(r#"{"modo":"privado","ligado":"sim"}"#).is_err()
        );
        assert!(
            serde_json::from_str::<PedidoSilencio>(r#"{"modo":"pausaGlobal","ligada":true}"#)
                .is_ok()
        );
    }

    // ── Prévia (AP05.1) ──

    fn classe_previa(acao: AcaoPrevia) -> &'static str {
        match acao {
            AcaoPrevia::EntregarAgora => "entregar",
            AcaoPrevia::SegurarAte | AcaoPrevia::Segurar => "segurar",
            AcaoPrevia::Descartar => "descartar",
        }
    }

    /// O que `decidir` faz com o mesmo aviso.
    fn classe_da_decisao(aviso: &Aviso, modos: &Modos, agora_ms: i64, minuto: u32) -> &'static str {
        match decidir(aviso, Contexto::Normal, modos, agora_ms, minuto, None) {
            Veredito::Entregar { .. } => "entregar",
            Veredito::Segurar { .. } => "segurar",
            Veredito::Bloquear { .. } => "descartar",
        }
    }

    fn aviso_do_exemplo(id: &str, agora_ms: i64) -> Aviso {
        exemplos_sinteticos(agora_ms)
            .into_iter()
            .find(|(eid, _)| *eid == id)
            .expect("exemplo fixo")
            .1
    }

    #[test]
    fn previa_decide_igual_ao_caminho_real_para_cada_exemplo() {
        let t = agora();
        let casos = [
            Modos::default(),
            com_concentracao(t),
            Modos {
                pausa_global: true,
                ..Modos::default()
            },
            Modos {
                silencio_inicio_min: Some(22 * 60),
                silencio_fim_min: Some(7 * 60),
                ..Modos::default()
            },
            Modos {
                privado: true,
                ..Modos::default()
            },
        ];
        for modos in casos {
            for minuto in [MEIO_DIA, 23 * 60] {
                let previa = previa_com(&modos, 1, t, minuto);
                assert_eq!(previa.exemplos.len(), 5);
                for ex in &previa.exemplos {
                    let aviso = aviso_do_exemplo(ex.id, t);
                    assert_eq!(
                        classe_previa(ex.acao),
                        classe_da_decisao(&aviso, &modos, t, minuto),
                        "{} com {modos:?} às {minuto}",
                        ex.id
                    );
                }
            }
        }
    }

    #[test]
    fn previa_tem_os_cinco_exemplos_fixos_nesta_ordem() {
        let previa = previa_com(&Modos::default(), 1, agora(), MEIO_DIA);
        let ids: Vec<&str> = previa.exemplos.iter().map(|e| e.id).collect();
        assert_eq!(
            ids,
            vec!["mensagem", "tarefa", "compromisso", "vencimento", "resumo"]
        );
    }

    #[test]
    fn concentracao_muda_a_decisao_e_mostra_ate_quando() {
        let t = agora();
        let livre = previa_com(&Modos::default(), 1, t, MEIO_DIA);
        assert!(livre
            .exemplos
            .iter()
            .all(|e| e.acao == AcaoPrevia::EntregarAgora));

        let fim = t + 3_600_000;
        let preso = previa_com(&com_concentracao(t), 1, t, MEIO_DIA);
        let esperado = hora_minuto(fim);
        assert_eq!(esperado.len(), 5);
        assert_eq!(&esperado[2..3], ":");
        for e in &preso.exemplos {
            assert_eq!(e.acao, AcaoPrevia::SegurarAte, "{}", e.id);
            assert_eq!(e.ate.as_deref(), Some(esperado.as_str()), "{}", e.id);
            assert!(e.canais.is_empty(), "retido não sai por canal");
        }
    }

    #[test]
    fn janela_de_silencio_mostra_o_fim_da_janela() {
        let modos = Modos {
            silencio_inicio_min: Some(22 * 60),
            silencio_fim_min: Some(7 * 60),
            ..Modos::default()
        };
        let previa = previa_com(&modos, 1, agora(), 23 * 60);
        for e in &previa.exemplos {
            assert_eq!(e.acao, AcaoPrevia::SegurarAte, "{}", e.id);
            assert_eq!(e.ate.as_deref(), Some("07:00"), "{}", e.id);
        }
    }

    #[test]
    fn pausa_global_descarta_os_cinco_exemplos() {
        let modos = Modos {
            pausa_global: true,
            ..Modos::default()
        };
        let previa = previa_com(&modos, 1, agora(), MEIO_DIA);
        assert!(previa
            .exemplos
            .iter()
            .all(|e| e.acao == AcaoPrevia::Descartar));
        assert!(previa.exemplos.iter().all(|e| e.ate.is_none()));
    }

    #[test]
    fn previa_nao_grava_nem_mexe_nos_retidos() {
        let dir = pasta_de_teste("previa-sem-efeito");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let t = relogio.now_ms();
        let mut silencio = Silencio::carregar(dir.clone(), &relogio);
        silencio.definir_concentracao(Some(t + 3_600_000));
        silencio.definir_retidos(vec![aviso("pro:x", "conversa", Prioridade::Alta)]);
        let retidos_antes = silencio.retidos().to_vec();
        let modos_antes = silencio.modos().clone();
        let versao_antes = silencio.versao();

        let previa = previa_do_silencio(&silencio, t, MEIO_DIA);

        assert_eq!(previa.exemplos.len(), 5);
        assert_eq!(
            silencio.retidos(),
            retidos_antes.as_slice(),
            "retidos intactos"
        );
        assert_eq!(silencio.modos(), &modos_antes, "modos intactos");
        assert_eq!(
            silencio.versao(),
            versao_antes,
            "a prévia não muda a versão"
        );
        assert!(!dir.exists(), "a prévia não cria pasta nem arquivo");
        assert!(!dir.join(ARQUIVO_SILENCIO).exists());
    }

    #[test]
    fn editar_o_modo_invalida_a_previa_mas_retidos_nao() {
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let t = relogio.now_ms();
        let mut silencio = Silencio::carregar(pasta_de_teste("previa-versao"), &relogio);
        let antes = previa_do_silencio(&silencio, t, MEIO_DIA);
        assert_eq!(antes.versao_regra, silencio.versao());

        silencio.definir_concentracao(Some(t + 3_600_000));
        assert_ne!(antes.versao_regra, silencio.versao());
        let depois = previa_do_silencio(&silencio, t, MEIO_DIA);
        assert_ne!(antes.exemplos[0].acao, depois.exemplos[0].acao);

        // Alterar retidos não muda os modos, então a versão continua igual.
        let versao = silencio.versao();
        silencio.definir_retidos(vec![aviso("pro:y", "conversa", Prioridade::Alta)]);
        assert_eq!(silencio.versao(), versao);
    }

    #[test]
    fn previa_so_leva_modo_acao_canais_e_motivo() {
        let previa = previa_com(&com_concentracao(agora()), 3, agora(), MEIO_DIA);
        let json = serde_json::to_value(&previa).unwrap();
        assert_eq!(json["versaoRegra"], 3);
        let primeiro = &json["exemplos"][0];
        assert_eq!(primeiro["id"], "mensagem");
        assert_eq!(primeiro["acao"], "segurarAte");
        assert!(primeiro["motivo"].is_string());
        // Nenhum assunto, id de chat ou texto de aviso sai no JSON.
        let texto = json.to_string();
        assert!(!texto.contains("assunto"), "{texto}");
        assert!(!texto.contains("exemplo-conversa"), "{texto}");
    }

    // ── Horário de silêncio (AP05.2) ──

    fn horario(inicio: u32, fim: u32) -> Modos {
        Modos {
            silencio_inicio_min: Some(inicio),
            silencio_fim_min: Some(fim),
            ..Modos::default()
        }
    }

    #[test]
    fn horario_valida_par_completo_no_dia_e_diferente() {
        assert_eq!(validar_horario(None, None), Ok(None));
        assert_eq!(
            validar_horario(Some(22 * 60), Some(7 * 60)),
            Ok(Some((22 * 60, 7 * 60)))
        );
        assert_eq!(validar_horario(Some(0), Some(1439)), Ok(Some((0, 1439))));
        assert!(validar_horario(Some(1440), Some(5)).is_err());
        assert!(validar_horario(Some(5), Some(1440)).is_err());
        assert!(validar_horario(Some(60), Some(60)).is_err());
        assert!(validar_horario(Some(60), None).is_err());
        assert!(validar_horario(None, Some(60)).is_err());
    }

    #[test]
    fn horario_persiste_e_volta_cruzando_meia_noite() {
        let dir = pasta_de_teste("horario-ida-volta");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let modos = horario(22 * 60, 7 * 60);
        assert!(salvar_em(&dir, &modos, &[]));
        let volta = carregar_de(&dir, &relogio);
        assert_eq!(volta.modos, modos);
        // Dentro da janela que cruza a meia-noite, depois de recarregar.
        assert!(janela_de_silencio(
            23 * 60,
            volta.modos.silencio_inicio_min,
            volta.modos.silencio_fim_min
        ));
        // Sem horário, o arquivo volta sem horário.
        assert!(salvar_em(&dir, &Modos::default(), &[]));
        let sem = carregar_de(&dir, &relogio);
        assert_eq!(sem.modos.silencio_inicio_min, None);
        assert_eq!(sem.modos.silencio_fim_min, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn horario_invalido_no_arquivo_vira_sem_horario() {
        let dir = pasta_de_teste("horario-invalido");
        std::fs::create_dir_all(&dir).unwrap();
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        for horario_bruto in [
            r#""silencioInicioMin":1320"#,
            r#""silencioInicioMin":1500,"silencioFimMin":5"#,
            r#""silencioInicioMin":60,"silencioFimMin":60"#,
        ] {
            let bruto = format!("{{\"privado\":true,{horario_bruto}}}");
            std::fs::write(dir.join(ARQUIVO_SILENCIO), &bruto).unwrap();
            let volta = carregar_de(&dir, &relogio);
            assert!(volta.modos.privado, "{bruto}: o resto do arquivo carrega");
            assert_eq!(volta.modos.silencio_inicio_min, None, "{bruto}");
            assert_eq!(volta.modos.silencio_fim_min, None, "{bruto}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn horario_do_estado_vivo_muda_a_versao_e_desliga_com_none() {
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let mut silencio = Silencio::carregar(pasta_de_teste("horario-vivo"), &relogio);
        let versao = silencio.versao();
        assert!(silencio.definir_horario(Some((22 * 60, 7 * 60))).is_some());
        assert_eq!(silencio.modos().silencio_inicio_min, Some(22 * 60));
        assert_eq!(silencio.modos().silencio_fim_min, Some(7 * 60));
        assert!(
            silencio.versao() > versao,
            "mudar o horário invalida a prévia"
        );
        assert!(
            silencio.definir_horario(Some((22 * 60, 7 * 60))).is_none(),
            "sem diferença, sem foto para gravar"
        );
        assert!(silencio.definir_horario(None).is_some());
        assert_eq!(silencio.modos().silencio_inicio_min, None);
        assert_eq!(silencio.modos().silencio_fim_min, None);
    }

    #[test]
    fn previa_explica_impedido_mudou_e_retorno_so_quando_ha_efeito() {
        let t23 = FakeClock::at(2026, 12, 15, 23, 0).now_ms();
        let modos = horario(22 * 60, 7 * 60);
        let previa = previa_com(&modos, 1, t23, 23 * 60);

        let mensagem = previa.exemplos.iter().find(|e| e.id == "mensagem").unwrap();
        assert_eq!(mensagem.acao, AcaoPrevia::SegurarAte);
        assert_eq!(
            mensagem.impedido.as_deref(),
            Some("não abre a ilha nem mostra aviso na tela agora")
        );
        assert_eq!(
            mensagem.mudou.as_deref(),
            Some("sem silêncio sairia agora por ilha, toast; agora fica retido até 07:00")
        );
        assert!(mensagem
            .retorno
            .as_deref()
            .unwrap()
            .starts_with("Ao voltar da suspensão do Windows depois do fim"));

        let venc = previa
            .exemplos
            .iter()
            .find(|e| e.id == "vencimento")
            .unwrap();
        let esperado = format!(
            "Vence às {}, antes do fim do silêncio: quando ele acabar, já não sai.",
            hora_minuto(t23 + 20 * 60_000)
        );
        assert_eq!(venc.retorno.as_deref(), Some(esperado.as_str()));

        // Fora do silêncio, a prévia não traz explicação nenhuma.
        let t12 = FakeClock::at(2026, 12, 15, 12, 0).now_ms();
        let normal = previa_com(&Modos::default(), 1, t12, MEIO_DIA);
        assert!(normal
            .exemplos
            .iter()
            .all(|e| e.impedido.is_none() && e.mudou.is_none() && e.retorno.is_none()));
    }

    #[test]
    fn previa_de_pausa_diz_que_descarta_e_nao_volta() {
        let t12 = FakeClock::at(2026, 12, 15, 12, 0).now_ms();
        let modos = Modos {
            pausa_global: true,
            ..Modos::default()
        };
        let previa = previa_com(&modos, 1, t12, MEIO_DIA);
        let mensagem = previa.exemplos.iter().find(|e| e.id == "mensagem").unwrap();
        assert!(mensagem
            .impedido
            .as_deref()
            .unwrap()
            .ends_with("e não volta depois"));
        assert_eq!(
            mensagem.mudou.as_deref(),
            Some("sem silêncio sairia agora por ilha, toast; agora é descartado")
        );
        assert_eq!(mensagem.retorno, None);
    }

    #[test]
    fn previa_do_horario_nao_grava_nem_muda_versao() {
        let dir = pasta_de_teste("previa-horario");
        let relogio = FakeClock::at(2026, 12, 15, 23, 0);
        let t = relogio.now_ms();
        let mut silencio = Silencio::carregar(dir.clone(), &relogio);
        silencio.definir_horario(Some((22 * 60, 7 * 60)));
        let modos_antes = silencio.modos().clone();
        let versao_antes = silencio.versao();

        let previa = previa_do_silencio(&silencio, t, 23 * 60);

        assert_eq!(previa.exemplos.len(), 5);
        assert_eq!(silencio.modos(), &modos_antes, "modos intactos");
        assert_eq!(
            silencio.versao(),
            versao_antes,
            "a prévia não muda a versão"
        );
        assert!(!dir.exists(), "a prévia não cria pasta nem arquivo");
    }

    #[test]
    fn assunto_cru_e_normalizado_ao_salvar_e_fica_idempotente_no_ciclo() {
        let dir = pasta_de_teste("cru-idempotente");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let t = relogio.now_ms();
        let esperado = hash_id("as", "contrato-sigiloso");
        let aviso_cru = Aviso {
            id: "r1".into(),
            assunto: "contrato-sigiloso".into(),
            prioridade: Prioridade::Critica,
            e_pedido_de_aprovacao: false,
            vence_ms: Some(t + 86_400_000),
            resolvido: false,
            criado_ms: 1,
            tipo_alerta: None,
            alvo_opaco: None,
        };
        assert!(salvar_em(&dir, &Modos::default(), &[aviso_cru]));
        let raw_1 = std::fs::read_to_string(dir.join(ARQUIVO_SILENCIO)).unwrap();
        assert!(!raw_1.contains("contrato-sigiloso"));
        assert!(raw_1.contains(&esperado));

        let carregado_1 = carregar_de(&dir, &relogio).retidos;
        assert_eq!(carregado_1.len(), 1);
        assert_eq!(carregado_1[0].assunto, esperado);

        // Regravar o recarregado não aplica o hash de novo.
        assert!(salvar_em(&dir, &Modos::default(), &carregado_1));
        let raw_2 = std::fs::read_to_string(dir.join(ARQUIVO_SILENCIO)).unwrap();
        assert_eq!(raw_2, raw_1);
        let carregado_2 = carregar_de(&dir, &relogio).retidos;
        assert_eq!(carregado_2[0].assunto, esperado);
        assert_eq!(id_do_assunto(&esperado), esperado);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn alterar_concorrente_mantem_ordem_e_shutdown_drena_disco() {
        let dir = pasta_de_teste("concorrente-ordem");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let silencio = std::sync::Arc::new(Mutex::new(Silencio::carregar(dir.clone(), &relogio)));
        let gravador = std::sync::Arc::new(OnceLock::new());

        let mut threads = Vec::new();
        for tid in 0..4_i64 {
            let s = std::sync::Arc::clone(&silencio);
            let g = std::sync::Arc::clone(&gravador);
            let base = relogio.now_ms();
            threads.push(
                std::thread::Builder::new()
                    .name(format!("silencio-test-{tid}"))
                    .spawn(move || {
                        for passo in 1..=25_i64 {
                            let ate = base + (tid * 100 + passo) * 60_000;
                            assert!(alterar_com(&s, &g, |st| st.definir_concentracao(Some(ate))));
                            assert!(alterar_com(&s, &g, |st| {
                                st.definir_privado((passo + tid) % 2 == 0)
                            }));
                        }
                    })
                    .unwrap(),
            );
        }
        for handle in threads {
            handle.join().unwrap();
        }

        // Ao encerrar o gravador, todas as fotos enfileiradas já estão gravadas em ordem no disco.
        encerrar_gravador(&gravador);
        let esperado = silencio
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .modos()
            .clone();
        let no_disco = carregar_de(&dir, &relogio).modos;
        assert_eq!(no_disco, esperado);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn shutdown_sem_escrita_duplo_e_escrita_apos_shutdown_nao_entram_em_panico() {
        let dir = pasta_de_teste("shutdown-bordas");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let silencio = Mutex::new(Silencio::carregar(dir.clone(), &relogio));
        let gravador: OnceLock<Mutex<Gravador>> = OnceLock::new();

        // Encerrar antes de qualquer escrita não sobe thread e retorna imediatamente.
        encerrar_gravador(&gravador);
        {
            let g = gravador
                .get()
                .expect("gravador inicializado fechado")
                .lock()
                .unwrap();
            assert!(g.tx.is_none());
            assert!(g.thread.is_none());
        }
        // Chamar uma segunda vez é no-op seguro.
        encerrar_gravador(&gravador);

        // Escrita após shutdown devolve falha sem pânico e não cria arquivo.
        assert!(!alterar_com(&silencio, &gravador, |s| s.definir_privado(true)));
        assert!(!dir.join(ARQUIVO_SILENCIO).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_preserva_metadados_opacos_sem_gravar_texto_cru() {
        let dir = pasta_de_teste("metadados-opacos");
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);
        let mut item = aviso("pro:m1", "conversa", Prioridade::Alta);
        item.tipo_alerta = Some(AlertType::Waiting);
        item.alvo_opaco = Some("contato-privado@c.us".into());
        assert!(salvar_em(&dir, &Modos::default(), &[item]));

        let raw = std::fs::read_to_string(dir.join(ARQUIVO_SILENCIO)).unwrap();
        assert!(!raw.contains("contato-privado"));
        let esperado = opaque_target(Some("contato-privado@c.us"));
        assert!(raw.contains(esperado.as_deref().unwrap()));

        let carregado = carregar_de(&dir, &relogio).retidos;
        assert_eq!(carregado.len(), 1);
        assert_eq!(carregado[0].tipo_alerta, Some(AlertType::Waiting));
        assert_eq!(carregado[0].alvo_opaco, esperado);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn horario_de_legado_mapeia_24_para_zero_e_recusa_invalido() {
        assert_eq!(
            horario_de_legado(Some(22), Some(7)),
            Some((22 * 60, 7 * 60))
        );
        assert_eq!(horario_de_legado(Some(24), Some(7)), Some((0, 7 * 60)));
        assert_eq!(horario_de_legado(Some(24), Some(0)), None);
        assert_eq!(horario_de_legado(Some(10), Some(10)), None);
        assert_eq!(horario_de_legado(Some(0), Some(7)), None);
        assert_eq!(horario_de_legado(Some(25), Some(7)), None);
        assert_eq!(horario_de_legado(None, Some(7)), None);
        assert_eq!(horario_de_legado(Some(22), None), None);
    }

    #[test]
    fn carregar_migra_legado_uma_vez_e_nao_sobrescreve_nem_religa_desligado() {
        let dir =
            std::env::temp_dir().join(format!("lumen-silencio-migracao-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let relogio = FakeClock::at(2026, 12, 15, 12, 0);

        // Grava estado legado com hora 24 -> 00:00 até 07:00.
        let legado = LegacyQuietState {
            quiet_start: Some(24),
            quiet_end: Some(7),
        };
        assert!(crate::tasks::store::write_atomic(
            &dir.join("proativo.json"),
            &serde_json::to_vec(&legado).unwrap(),
        )
        .is_ok());

        // 1) Sem silencio.json: migra legado para silencio.json (00:00..07:00).
        let carregado = carregar_de(&dir, &relogio);
        assert_eq!(carregado.modos.silencio_inicio_min, Some(0));
        assert_eq!(carregado.modos.silencio_fim_min, Some(7 * 60));
        assert!(dir.join(ARQUIVO_SILENCIO).exists());

        // 2) Se o dono desliga o horário no AP05, a próxima carga não re-migra o legado.
        let mut desligado = carregado.modos.clone();
        desligado.silencio_inicio_min = None;
        desligado.silencio_fim_min = None;
        assert!(salvar_em(&dir, &desligado, &[]));
        let recarregado = carregar_de(&dir, &relogio);
        assert_eq!(recarregado.modos.silencio_inicio_min, None);
        assert_eq!(recarregado.modos.silencio_fim_min, None);

        // 3) Se já existe horário AP05 salvo, legado nunca sobrescreve.
        let proprio = Modos {
            silencio_inicio_min: Some(21 * 60 + 30),
            silencio_fim_min: Some(6 * 60 + 15),
            ..Modos::default()
        };
        assert!(salvar_em(&dir, &proprio, &[]));
        let mantido = carregar_de(&dir, &relogio);
        assert_eq!(mantido.modos.silencio_inicio_min, Some(21 * 60 + 30));
        assert_eq!(mantido.modos.silencio_fim_min, Some(6 * 60 + 15));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
