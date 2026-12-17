// Ponte do Orbit com a placa pelo relay (questionário de 2026-12-09, P1 e P2; spec em
// docs/superpowers/specs/2026-12-09-ponte-relay-orbit.md).
//
// O Lumen repassa a API `/api/device` do Orbit local ao Worker `assistente-relay`, e a placa lê de
// lá em qualquer rede:
// - a cada 15 s, as respostas de leitura do Orbit viram instantâneos no relay (só quando o
//   conteúdo muda além de `generatedAt`, ou no heartbeat a cada 180 s);
// - a cada 2 s, as ações que a placa deixou na fila do relay são repetidas no Orbit local, e a
//   resposta volta para a placa.
// Desligada sem as quatro chaves no Credential Manager. O log guarda só códigos e contagens.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::Ordering;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant};

use futures_util::future::join_all;
use serde_json::{json, Value};
use tokio::sync::{watch, Notify, Semaphore};

pub const CHAVE_RELAY_URL: &str = "orbit-ponte-relay-url";
pub const CHAVE_RELAY_KEY: &str = "orbit-ponte-relay-key";
pub const CHAVE_ORBIT_URL: &str = "orbit-ponte-orbit-url";
pub const CHAVE_ORBIT_KEY: &str = "orbit-ponte-orbit-key";

const INTERVALO_FILA: Duration = Duration::from_secs(2);
const INTERVALO_DADOS: Duration = Duration::from_secs(15);
/// Intervalo máximo sem reenvio ao relay para um recurso igual: mantém a placa dentro da janela
/// de validade de 300 s (`ORBIT_VALIDADE_S`) com 120 s de folga.
const INTERVALO_HEARTBEAT: Duration = Duration::from_secs(180);
const BACKOFF_PASSOS_SECS: [u64; 5] = [5, 15, 30, 60, 120];
const MAX_CONCORRENCIA_TAREFAS: usize = 4;

static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);

/// Acorda o ciclo da ponte (após salvar chaves, retorno de rede, wake pós-sleep ou despausa).
pub fn wake() {
    WAKE.notify_one();
}

/// Devolve se `key` é uma das quatro chaves da ponte do Orbit.
pub fn is_config_key(key: &str) -> bool {
    matches!(
        key,
        CHAVE_RELAY_URL | CHAVE_RELAY_KEY | CHAVE_ORBIT_URL | CHAVE_ORBIT_KEY
    )
}

/// Backoff exponencial quando offline/com falha: 2 s normal, subindo até 120 s.
fn proximo_intervalo(falhas: u32) -> Duration {
    if falhas == 0 {
        return INTERVALO_FILA;
    }
    let idx = (falhas as usize - 1).min(BACKOFF_PASSOS_SECS.len() - 1);
    Duration::from_secs(BACKOFF_PASSOS_SECS[idx])
}

/// Backoff para o ciclo de instantâneos: 15 s normal, subindo até 120 s em falha contínua.
fn proximo_intervalo_dados(falhas: u32) -> Duration {
    if falhas == 0 {
        return INTERVALO_DADOS;
    }
    proximo_intervalo(falhas).max(INTERVALO_DADOS)
}

/// A Cloudflare recusa o User-Agent padrão de bibliotecas HTTP (erro 1010).
const AGENTE: &str = "lumen-ponte-orbit/1";
const PREFIXO_API: &str = "/api/device/";
const MAX_PAGINAS_TAREFAS: usize = 20;
const MAX_CORPO_RESPOSTA: usize = 60 * 1024;
const MAX_CORPO_ORBIT: usize = 512 * 1024;
const MAX_CORPO_FILA: usize = 256 * 1024;
const MAX_FEITAS: usize = 128;

/// Últimas ações já repetidas no Orbit, com a resposta (status e corpo). Se o relay não recebeu a
/// resposta e a ação continua na fila, ela é só devolvida de novo, sem rodar outra vez.
#[derive(Default)]
struct Feitas(VecDeque<(String, u16, String)>);

/// Registro do último envio bem-sucedido de um recurso ao relay para deduplicação e heartbeat.
struct UltimoEnvio {
    chave: String,
    enviado_em: Instant,
}

/// Estado compartilhado entre o coordenador e os dois ciclos (fila e instantâneos).
#[derive(Clone, PartialEq, Eq)]
struct EstadoConfig {
    cfg: Option<Config>,
    pausado: bool,
    geracao: u64,
}

/// Estado observado nos ciclos para registrar no log apenas transições reais, preservando
/// o estado da fila e dos instantâneos entre execuções independentes.
#[derive(Default)]
struct EstadoPonte {
    erro_fila: Option<&'static str>,
    erro_dados: Option<&'static str>,
    ultimo_estado: String,
}

impl EstadoPonte {
    fn resetar_dados(&mut self) {
        self.erro_dados = None;
    }

    fn formatar_se_mudou(&mut self) -> Option<String> {
        let fila = self.erro_fila.unwrap_or("ok");
        let dados = self.erro_dados.unwrap_or("ok");
        let estado = format!("{fila} {dados}");
        if estado != self.ultimo_estado {
            self.ultimo_estado = estado;
            Some(format!("ponte orbit: fila={fila} dados={dados}"))
        } else {
            None
        }
    }

    #[cfg(test)]
    fn registrar(
        &mut self,
        erro_fila: Option<&'static str>,
        novo_erro_dados: Option<Option<&'static str>>,
    ) -> Option<String> {
        self.erro_fila = erro_fila;
        if let Some(erro) = novo_erro_dados {
            self.erro_dados = erro;
        }
        self.formatar_se_mudou()
    }

    fn registrar_fila(&mut self, erro_fila: Option<&'static str>) -> Option<String> {
        self.erro_fila = erro_fila;
        self.formatar_se_mudou()
    }

    fn registrar_dados(&mut self, erro_dados: Option<&'static str>) -> Option<String> {
        self.erro_dados = erro_dados;
        self.formatar_se_mudou()
    }
}

struct ResultadoAcao {
    status: u16,
    corpo: String,
    cacheavel: bool,
}

/// Recurso do relay e a rota de leitura do Orbit que o alimenta (as mesmas que a placa usa).
const RECURSOS: &[(&str, &str)] = &[
    ("summary", "/api/device/summary?v=1.1"),
    ("review", "/api/device/review"),
    ("agenda", "/api/device/agenda?v=2"),
    ("messages-queue", "/api/device/messages/queue?limit=8"),
    ("messages-last", "/api/device/messages/last"),
];

#[derive(Clone, PartialEq, Eq)]
struct Config {
    relay: String,
    relay_key: String,
    orbit: String,
    orbit_key: String,
}

fn ler_config() -> Option<Config> {
    let ler = |k: &str| {
        crate::secrets::get(k)
            .map(|v| v.trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty())
    };
    Some(Config {
        relay: ler(CHAVE_RELAY_URL)?,
        relay_key: ler(CHAVE_RELAY_KEY)?,
        orbit: ler(CHAVE_ORBIT_URL)?,
        orbit_key: ler(CHAVE_ORBIT_KEY)?,
    })
}

/// Sobe o ciclo da ponte. Sem configuração (ou pausado) estaciona em repouso (0% CPU) até ser acordado.
pub fn start() {
    tauri::async_runtime::spawn(ciclo());
}

async fn ciclo() {
    let http = match reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent(AGENTE)
        .redirect(reqwest::redirect::Policy::none())
        .build()
    {
        Ok(c) => c,
        Err(_) => {
            crate::log::line("ponte orbit: cliente HTTP indisponível");
            return;
        }
    };
    let estado = Arc::new(Mutex::new(EstadoPonte::default()));
    let sinal_dados = Arc::new(Notify::new());
    let (config_tx, config_rx) = watch::channel(EstadoConfig {
        cfg: None,
        pausado: crate::integrations::PAUSED.load(Ordering::Relaxed),
        geracao: 0,
    });

    let coordenador = async {
        let mut cfg: Option<Config> = None;
        let mut geracao: u64 = 0;
        loop {
            let pausado = crate::integrations::PAUSED.load(Ordering::Relaxed);
            if !pausado {
                let nova = tauri::async_runtime::spawn_blocking(ler_config)
                    .await
                    .ok()
                    .flatten();
                if nova != cfg {
                    estado
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .resetar_dados();
                    crate::log::line(if nova.is_some() {
                        "ponte orbit: ligada"
                    } else {
                        "ponte orbit: desligada"
                    });
                    cfg = nova;
                }
            }
            geracao = geracao.wrapping_add(1);
            let _ = config_tx.send(EstadoConfig {
                cfg: cfg.clone(),
                pausado,
                geracao,
            });
            WAKE.notified().await;
        }
    };

    let fila = ciclo_fila(
        http.clone(),
        config_rx.clone(),
        sinal_dados.clone(),
        estado.clone(),
    );
    let dados = ciclo_dados(http, config_rx, sinal_dados, estado.clone());

    tokio::join!(coordenador, fila, dados);
}

/// Ciclo independente de leitura e execução da fila de ações da placa (cadência de 2 s).
async fn ciclo_fila(
    http: reqwest::Client,
    mut config_rx: watch::Receiver<EstadoConfig>,
    sinal_dados: Arc<Notify>,
    estado: Arc<Mutex<EstadoPonte>>,
) {
    let mut feitas = Feitas::default();
    let mut falhas: u32 = 0;

    loop {
        let atual = config_rx.borrow_and_update().clone();
        if atual.pausado || crate::integrations::PAUSED.load(Ordering::Relaxed) {
            if config_rx.changed().await.is_err() {
                return;
            }
            falhas = 0;
            continue;
        }
        let Some(c) = atual.cfg else {
            // Sem configuração ativa: dorme até alguma chave ser salva (0 wakeups).
            if config_rx.changed().await.is_err() {
                return;
            }
            falhas = 0;
            continue;
        };

        let (aplicadas, erro_fila) = drenar_fila(&http, &c, &mut feitas).await;
        if aplicadas > 0 {
            sinal_dados.notify_one();
        }
        if erro_fila.is_some() {
            falhas = falhas.saturating_add(1);
        } else {
            falhas = 0;
        }
        let linha = estado
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .registrar_fila(erro_fila);
        if let Some(linha) = linha {
            crate::log::line(linha);
        }

        let espera = proximo_intervalo(falhas);
        tokio::select! {
            _ = tokio::time::sleep(espera) => {}
            res = config_rx.changed() => {
                if res.is_err() {
                    return;
                }
                // Acordado por retorno de rede, wake pós-sleep ou mudança de configuração.
                falhas = 0;
            }
        }
    }
}

/// Ciclo independente de sincronização de instantâneos (cadência de 15 s ou sinal pós-ação).
async fn ciclo_dados(
    http: reqwest::Client,
    mut config_rx: watch::Receiver<EstadoConfig>,
    sinal_dados: Arc<Notify>,
    estado: Arc<Mutex<EstadoPonte>>,
) {
    let mut enviados: HashMap<&'static str, UltimoEnvio> = HashMap::new();
    let mut ultima_cfg: Option<Config> = None;
    let mut falhas: u32 = 0;

    loop {
        let atual = config_rx.borrow_and_update().clone();
        if atual.cfg != ultima_cfg {
            enviados.clear();
            ultima_cfg = atual.cfg.clone();
            falhas = 0;
        }
        if atual.pausado || crate::integrations::PAUSED.load(Ordering::Relaxed) {
            if config_rx.changed().await.is_err() {
                return;
            }
            falhas = 0;
            continue;
        }
        let Some(c) = atual.cfg else {
            // Sem configuração ativa: dorme até alguma chave ser salva (0 wakeups).
            if config_rx.changed().await.is_err() {
                return;
            }
            falhas = 0;
            continue;
        };

        let erro_dados = enviar_dados(&http, &c, &mut enviados).await;
        if erro_dados.is_some() {
            falhas = falhas.saturating_add(1);
        } else {
            falhas = 0;
        }
        let linha = estado
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .registrar_dados(erro_dados);
        if let Some(linha) = linha {
            crate::log::line(linha);
        }

        let espera = proximo_intervalo_dados(falhas);
        tokio::select! {
            _ = tokio::time::sleep(espera) => {}
            _ = sinal_dados.notified() => {}
            res = config_rx.changed() => {
                if res.is_err() {
                    return;
                }
                falhas = 0;
            }
        }
    }
}

/// Normaliza o payload JSON removendo apenas o campo `generatedAt` de topo para deduplicação.
/// Se não for um objeto JSON válido, usa o texto bruto como fallback seguro.
fn chave_dedup(texto: &str) -> String {
    if let Ok(mut v) = serde_json::from_str::<Value>(texto) {
        if let Some(obj) = v.as_object_mut() {
            obj.shift_remove("generatedAt");
            return v.to_string();
        }
    }
    texto.to_string()
}

/// Devolve se o instantâneo deve ser enviado: inédito, conteúdo alterado ou heartbeat de 180 s vencido.
fn deve_enviar(ultimo: Option<&UltimoEnvio>, chave: &str, agora: Instant) -> bool {
    match ultimo {
        Some(u) if u.chave == chave => {
            agora.saturating_duration_since(u.enviado_em) >= INTERVALO_HEARTBEAT
        }
        _ => true,
    }
}

/// Lê o Orbit local e envia ao relay o que mudou (ignorando `generatedAt` de topo) ou venceu o
/// heartbeat de 180 s. Devolve o código do primeiro erro, se houver.
async fn enviar_dados(
    http: &reqwest::Client,
    c: &Config,
    enviados: &mut HashMap<&'static str, UltimoEnvio>,
) -> Option<&'static str> {
    enviar_dados_em(http, c, enviados, Instant::now()).await
}

async fn enviar_dados_em(
    http: &reqwest::Client,
    c: &Config,
    enviados: &mut HashMap<&'static str, UltimoEnvio>,
    agora: Instant,
) -> Option<&'static str> {
    let mut erro = None;
    let leituras_recursos = join_all(
        RECURSOS
            .iter()
            .map(|&(recurso, rota)| async move { (recurso, ler_orbit(http, c, rota).await) }),
    );
    let (res_recursos, res_tarefas) = tokio::join!(leituras_recursos, ler_tarefas(http, c));

    let mut lidos: Vec<(&'static str, String)> = Vec::with_capacity(RECURSOS.len() + 1);
    for (recurso, res) in res_recursos {
        match res {
            Ok(texto) => lidos.push((recurso, texto)),
            Err(e) => {
                erro.get_or_insert(e);
            }
        }
    }
    match res_tarefas {
        Ok(texto) => lidos.push(("tasks", texto)),
        Err(e) => {
            erro.get_or_insert(e);
        }
    }
    let pendentes: Vec<(&'static str, String, String)> = lidos
        .into_iter()
        .filter_map(|(recurso, texto)| {
            let chave = chave_dedup(&texto);
            deve_enviar(enviados.get(recurso), &chave, agora).then_some((recurso, chave, texto))
        })
        .collect();

    let resultados = join_all(
        pendentes
            .into_iter()
            .map(|(recurso, chave, texto)| async move {
                let url = format!("{}/instantaneo/{recurso}", c.relay);
                let ok = http
                    .put(url)
                    .bearer_auth(&c.relay_key)
                    .header("Content-Type", "application/json")
                    .body(texto)
                    .send()
                    .await
                    .map(|r| r.status().is_success())
                    .unwrap_or(false);
                (recurso, chave, ok)
            }),
    )
    .await;

    for (recurso, chave, ok) in resultados {
        if ok {
            enviados.insert(
                recurso,
                UltimoEnvio {
                    chave,
                    enviado_em: agora,
                },
            );
        } else {
            erro.get_or_insert("relay");
        }
    }
    erro
}

async fn ler_orbit(http: &reqwest::Client, c: &Config, rota: &str) -> Result<String, &'static str> {
    let r = http
        .get(format!("{}{rota}", c.orbit))
        .bearer_auth(&c.orbit_key)
        .send()
        .await
        .map_err(|_| "orbit")?;
    if r.status() != reqwest::StatusCode::OK {
        return Err("orbit-status");
    }
    let bytes = crate::net::read_capped(r, MAX_CORPO_ORBIT)
        .await
        .map_err(|_| "orbit")?;
    String::from_utf8(bytes).map_err(|_| "orbit")
}

async fn ler_pagina_tarefas(
    http: &reqwest::Client,
    c: &Config,
    offset: usize,
) -> Result<Value, &'static str> {
    let texto = ler_orbit(
        http,
        c,
        &format!("/api/device/tasks?v=2&offset={offset}&limit=20"),
    )
    .await?;
    serde_json::from_str(&texto).map_err(|_| "orbit-json")
}

fn pagina_info(pagina: &Value) -> (usize, bool) {
    let n = pagina
        .get("items")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let mais = pagina
        .get("hasMore")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    (n, mais)
}

fn offset_retornado(pagina: &Value) -> Option<usize> {
    pagina
        .get("offset")
        .and_then(Value::as_u64)
        .and_then(|v| usize::try_from(v).ok())
}

/// O Orbit pagina as tarefas de 20 em 20; o relay quer a lista inteira e pagina sozinho.
/// Lê a página 0 primeiro e busca as demais em paralelo com concorrência limitada, mantendo a ordem.
async fn ler_tarefas(http: &reqwest::Client, c: &Config) -> Result<String, &'static str> {
    let primeira = ler_pagina_tarefas(http, c, 0).await?;
    if offset_retornado(&primeira) != Some(0) {
        return Err("orbit-json");
    }
    let (n0, mais0) = pagina_info(&primeira);
    let total = primeira
        .get("total")
        .and_then(Value::as_u64)
        .and_then(|t| usize::try_from(t).ok());

    let mut paginas = vec![primeira];
    if !mais0 || n0 == 0 {
        return juntar_paginas(paginas)
            .map(|v| v.to_string())
            .ok_or("orbit-json");
    }

    let mut proximo_offset = n0;
    let mut ainda_tem_mais = mais0;

    if let Some(total) = total.filter(|&t| t > n0) {
        let restantes = (total - n0).div_ceil(n0).min(MAX_PAGINAS_TAREFAS - 1);
        let offsets: Vec<usize> = (1..=restantes).map(|i| i * n0).collect();
        let semaforo = Arc::new(Semaphore::new(MAX_CONCORRENCIA_TAREFAS));
        let resultados = join_all(offsets.into_iter().map(|offset| {
            let semaforo = semaforo.clone();
            async move {
                let _permissao = semaforo.acquire_owned().await.map_err(|_| "orbit")?;
                let pagina = ler_pagina_tarefas(http, c, offset).await?;
                Ok::<(usize, Value), &'static str>((offset, pagina))
            }
        }))
        .await;

        for res in resultados {
            let (offset_esperado, pagina) = res?;
            if offset_retornado(&pagina) != Some(offset_esperado) {
                ainda_tem_mais = false;
                break;
            }
            let (n, mais) = pagina_info(&pagina);
            proximo_offset += n;
            ainda_tem_mais = mais && n > 0;
            paginas.push(pagina);
            if !ainda_tem_mais {
                break;
            }
        }
    }

    // Fallback se `total` estiver ausente/defasado e ainda houver mais páginas dentro do teto.
    while ainda_tem_mais && paginas.len() < MAX_PAGINAS_TAREFAS {
        let pagina = ler_pagina_tarefas(http, c, proximo_offset).await?;
        if offset_retornado(&pagina) != Some(proximo_offset) {
            break;
        }
        let (n, mais) = pagina_info(&pagina);
        paginas.push(pagina);
        if !mais || n == 0 {
            break;
        }
        proximo_offset += n;
    }

    juntar_paginas(paginas)
        .map(|v| v.to_string())
        .ok_or("orbit-json")
}

fn chave_id_tarefa(item: &Value) -> Option<String> {
    let id = item.get("id")?;
    if let Some(n) = id.as_i64() {
        Some(format!("i:{n}"))
    } else if let Some(n) = id.as_u64() {
        Some(format!("u:{n}"))
    } else {
        id.as_str().map(|s| format!("s:{s}"))
    }
}

/// Junta as páginas `v2` numa só, mantendo os campos da primeira.
fn juntar_paginas(paginas: Vec<Value>) -> Option<Value> {
    let mut iter = paginas.into_iter();
    let mut primeira = iter.next()?;
    let total_primeira = primeira
        .get("total")
        .and_then(Value::as_u64)
        .and_then(|v| usize::try_from(v).ok())
        .unwrap_or(0);
    let mut itens = Vec::new();
    let mut vistos = HashSet::new();
    let mut empurrar = |lista: &[Value]| {
        for item in lista {
            if chave_id_tarefa(item).is_some_and(|chave| !vistos.insert(chave)) {
                continue;
            }
            itens.push(item.clone());
        }
    };
    empurrar(primeira.get("items")?.as_array()?);
    for p in iter {
        if let Some(lista) = p.get("items").and_then(Value::as_array) {
            empurrar(lista);
        }
    }
    let total = total_primeira.max(itens.len());
    let obj = primeira.as_object_mut()?;
    obj.insert("total".into(), json!(total));
    obj.insert("offset".into(), json!(0));
    obj.insert("hasMore".into(), json!(false));
    obj.insert("items".into(), Value::Array(itens));
    Some(primeira)
}

/// Só rotas da API da placa: o relay não pode fazer o Lumen chamar outra coisa no Orbit.
fn rota_permitida(rota: &str) -> bool {
    // O leitor de URL resolve `%2e%2e` como `..`, e o servidor pode decodificar `%2f` e `%5c`.
    let caminho = rota.split('?').next().unwrap_or("").to_ascii_lowercase();
    rota.starts_with(PREFIXO_API)
        && !["%2e", "%2f", "%5c"]
            .iter()
            .any(|cod| caminho.contains(cod))
        && !rota.contains("..")
        && !rota.contains("://")
        && !rota.contains('\\')
        && !rota
            .chars()
            .any(|ch| ch.is_control() || ch == ' ' || ch == '#' || ch == '@')
}

/// Repete no Orbit as ações da fila e devolve as respostas. Devolve quantas aplicou e o erro.
async fn drenar_fila(
    http: &reqwest::Client,
    c: &Config,
    feitas: &mut Feitas,
) -> (usize, Option<&'static str>) {
    let fila: Value = match http
        .get(format!("{}/fila", c.relay))
        .bearer_auth(&c.relay_key)
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => {
            let bytes = match crate::net::read_capped(r, MAX_CORPO_FILA).await {
                Ok(b) => b,
                Err(_) => return (0, Some("relay")),
            };
            match serde_json::from_slice(&bytes) {
                Ok(v) => v,
                Err(_) => return (0, Some("relay-json")),
            }
        }
        _ => return (0, Some("relay")),
    };
    let acoes = fila
        .get("acoes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut aplicadas = 0;
    for acao in acoes {
        let id = acao.get("id").and_then(Value::as_str).unwrap_or("");
        let rota = acao.get("rota").and_then(Value::as_str).unwrap_or("");
        let corpo = acao
            .get("corpo")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if id.is_empty()
            || id.len() > 64
            || !id.chars().all(|ch| ch.is_ascii_hexdigit() || ch == '-')
        {
            continue;
        }
        let metodo = acao.get("metodo").and_then(Value::as_str).unwrap_or("");
        let chave = format!("{id}\n{metodo}\n{rota}\n{corpo}");
        let (status, resposta) =
            if let Some((_, status, resposta)) = feitas.0.iter().find(|f| f.0 == chave) {
                (*status, resposta.clone())
            } else {
                let resultado = if !rota_permitida(rota) {
                    ResultadoAcao {
                        status: 400,
                        corpo: r#"{"error":"rota não permitida"}"#.to_string(),
                        cacheavel: true,
                    }
                } else {
                    repetir_no_orbit(http, c, metodo, rota, corpo).await
                };
                if resultado.cacheavel {
                    if feitas.0.len() == MAX_FEITAS {
                        feitas.0.pop_front();
                    }
                    feitas
                        .0
                        .push_back((chave, resultado.status, resultado.corpo.clone()));
                }
                (resultado.status, resultado.corpo)
            };
        let ok = http
            .put(format!("{}/fila/{id}", c.relay))
            .bearer_auth(&c.relay_key)
            .json(&json!({ "status": status, "corpo": resposta }))
            .send()
            .await
            .is_ok_and(|r| r.status().is_success());
        if ok {
            aplicadas += 1;
        }
    }
    (aplicadas, None)
}

async fn repetir_no_orbit(
    http: &reqwest::Client,
    c: &Config,
    metodo: &str,
    rota: &str,
    corpo: String,
) -> ResultadoAcao {
    let metodo = match metodo {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        "DELETE" => reqwest::Method::DELETE,
        _ => {
            return ResultadoAcao {
                status: 405,
                corpo: r#"{"error":"Method Not Allowed"}"#.to_string(),
                cacheavel: true,
            };
        }
    };
    let mut req = http
        .request(metodo, format!("{}{rota}", c.orbit))
        .bearer_auth(&c.orbit_key);
    if !corpo.is_empty() {
        req = req.header("Content-Type", "application/json").body(corpo);
    }
    match req.send().await {
        Ok(r) => {
            let status = r.status().as_u16();
            match crate::net::read_capped(r, MAX_CORPO_RESPOSTA).await {
                Ok(bytes) => ResultadoAcao {
                    status,
                    corpo: String::from_utf8(bytes)
                        .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()),
                    cacheavel: true,
                },
                Err(e) if e == crate::i18n::t("The server's answer is too large.") => {
                    ResultadoAcao {
                        status: 502,
                        corpo: r#"{"error":"resposta grande demais"}"#.to_string(),
                        cacheavel: true,
                    }
                }
                Err(_) => ResultadoAcao {
                    status: 502,
                    corpo: r#"{"error":"falha ao ler resposta do Orbit"}"#.to_string(),
                    cacheavel: true,
                },
            }
        }
        Err(_) => ResultadoAcao {
            status: 503,
            corpo: r#"{"error":"Orbit fora do ar"}"#.to_string(),
            cacheavel: false,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn junta_as_paginas_de_tarefas_numa_lista_so() {
        let p1 = json!({"schema": 2, "day": "2026-12-09", "total": 3, "offset": 0, "hasMore": true, "items": [{"id": 1}, {"id": 2}]});
        let p2 = json!({"schema": 2, "day": "2026-12-09", "total": 3, "offset": 2, "hasMore": false, "items": [{"id": 3}]});
        let v = juntar_paginas(vec![p1, p2]).unwrap();
        assert_eq!(v["schema"], 2);
        assert_eq!(v["day"], "2026-12-09");
        assert_eq!(v["total"], 3);
        assert_eq!(v["offset"], 0);
        assert_eq!(v["hasMore"], false);
        let ids: Vec<i64> = v["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["id"].as_i64().unwrap())
            .collect();
        assert_eq!(ids, vec![1, 2, 3]);
    }

    #[test]
    fn sem_paginas_ou_sem_itens_nao_junta() {
        assert!(juntar_paginas(vec![]).is_none());
        assert!(juntar_paginas(vec![json!({"erro": "x"})]).is_none());
    }

    #[test]
    fn so_rotas_da_api_da_placa_passam() {
        assert!(rota_permitida("/api/device/tasks/12/done"));
        assert!(rota_permitida("/api/device/messages/abc/history?limit=8"));
        assert!(!rota_permitida("/api/admin/reset"));
        assert!(!rota_permitida("/api/device/../admin"));
        assert!(!rota_permitida("/api/device/x?u=http://outro"));
        assert!(!rota_permitida("/api/device/x y"));
        assert!(!rota_permitida("/api/device/x\r\nHost: outro"));
        assert!(!rota_permitida("/api/device\\x"));
        assert!(!rota_permitida("api/device/tasks"));
    }

    #[test]
    fn rota_com_ponto_ou_barra_codificados_nao_sai_da_api_da_placa() {
        // O leitor de URL do reqwest trata `%2e%2e` como `..`.
        let url = reqwest::Url::parse("http://127.0.0.1:8090/api/device/%2e%2e/admin").unwrap();
        assert_eq!(url.path(), "/api/admin");
        for rota in [
            "/api/device/%2e%2e/admin",
            "/api/device/%2E%2E/%2E%2E/admin",
            "/api/device/.%2e/admin",
            "/api/device/%2e./admin",
            "/api/device/x%2f..%2fadmin",
            "/api/device/x%2F%2E%2E%2Fadmin",
            "/api/device/x%5cadmin",
        ] {
            assert!(!rota_permitida(rota), "{rota}");
        }
        // Outros códigos continuam valendo, e o ponto codificado na busca não muda o caminho.
        assert!(rota_permitida(
            "/api/device/messages/abc%40c.us/history?limit=8"
        ));
        assert!(rota_permitida("/api/device/tasks?q=a%2eb"));
    }

    /// Relay e Orbit falsos em 127.0.0.1: o relay sempre devolve a mesma ação e recusa a resposta.
    #[test]
    fn acao_que_continua_na_fila_so_roda_uma_vez_no_orbit() {
        use std::io::{Read, Write};
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let ouvinte = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", ouvinte.local_addr().unwrap());
        let no_orbit = Arc::new(AtomicUsize::new(0));
        let contador = no_orbit.clone();
        std::thread::spawn(move || {
            for conexao in ouvinte.incoming() {
                let mut conexao = conexao.unwrap();
                let mut buf = [0u8; 4096];
                let n = conexao.read(&mut buf).unwrap_or(0);
                let pedido = String::from_utf8_lossy(&buf[..n]).into_owned();
                let (status, corpo) = if pedido.starts_with("GET /fila ") {
                    (
                        "200 OK",
                        r#"{"acoes":[{"id":"ab-1","metodo":"POST","rota":"/api/device/tasks/1/done"}]}"#,
                    )
                } else if pedido.starts_with("POST /api/device/") {
                    contador.fetch_add(1, Ordering::SeqCst);
                    ("200 OK", "{}")
                } else {
                    ("500 Internal Server Error", "")
                };
                let _ = write!(
                    conexao,
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corpo}",
                    corpo.len()
                );
            }
        });
        let c = Config {
            relay: base.clone(),
            relay_key: "r".into(),
            orbit: base,
            orbit_key: "o".into(),
        };
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut feitas = Feitas::default();
        tauri::async_runtime::block_on(async {
            for _ in 0..3 {
                drenar_fila(&http, &c, &mut feitas).await;
            }
        });
        assert_eq!(no_orbit.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn as_quatro_chaves_estao_no_cofre_conhecido() {
        for k in [
            CHAVE_RELAY_URL,
            CHAVE_RELAY_KEY,
            CHAVE_ORBIT_URL,
            CHAVE_ORBIT_KEY,
        ] {
            assert!(crate::secrets::KNOWN_KEYS.contains(&k), "{k}");
            assert!(is_config_key(k), "{k}");
        }
        assert!(!is_config_key("github-token"));
    }

    #[test]
    fn backoff_exponencial_cresce_ate_120s_e_zera_sem_falhas() {
        assert_eq!(proximo_intervalo(0), INTERVALO_FILA);
        assert_eq!(proximo_intervalo(1), Duration::from_secs(5));
        assert_eq!(proximo_intervalo(2), Duration::from_secs(15));
        assert_eq!(proximo_intervalo(3), Duration::from_secs(30));
        assert_eq!(proximo_intervalo(4), Duration::from_secs(60));
        assert_eq!(proximo_intervalo(5), Duration::from_secs(120));
        assert_eq!(proximo_intervalo(99), Duration::from_secs(120));
    }

    #[test]
    fn ticks_sem_enviar_dados_preservam_erro_dados_sem_duplicar_log() {
        let mut estado = EstadoPonte::default();
        // Primeiro snapshot falha: registra uma transição.
        assert_eq!(
            estado.registrar(None, Some(Some("orbit"))),
            Some("ponte orbit: fila=ok dados=orbit".to_string())
        );
        // Ticks intermediários de 2 s (sem enviar_dados) preservam erro_dados e não repetem log.
        assert_eq!(estado.registrar(None, None), None);
        assert_eq!(estado.registrar(None, None), None);
        // Próximo snapshot continua falhando: ainda sem duplicar.
        assert_eq!(estado.registrar(None, Some(Some("orbit"))), None);
        // Recuperação do Orbit emite transição única de volta para ok.
        assert_eq!(
            estado.registrar(None, Some(None)),
            Some("ponte orbit: fila=ok dados=ok".to_string())
        );
        assert_eq!(estado.registrar(None, None), None);
        // Novo erro seguido de troca de configuração limpa erro_dados.
        assert_eq!(
            estado.registrar(None, Some(Some("orbit"))),
            Some("ponte orbit: fila=ok dados=orbit".to_string())
        );
        estado.resetar_dados();
        assert_eq!(
            estado.registrar(None, None),
            Some("ponte orbit: fila=ok dados=ok".to_string())
        );
    }

    #[test]
    fn falha_503_de_transporte_nao_entra_em_feitas_e_recupera_quando_orbit_volta() {
        use std::io::{Read, Write};
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::{Arc, Mutex};

        let ouvinte = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", ouvinte.local_addr().unwrap());
        let tentativas_orbit = Arc::new(AtomicUsize::new(0));
        let respostas_relay: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let tentativas_srv = tentativas_orbit.clone();
        let respostas_srv = respostas_relay.clone();

        std::thread::spawn(move || {
            for conexao in ouvinte.incoming() {
                let mut conexao = conexao.unwrap();
                let mut buf = [0u8; 4096];
                let mut total = conexao.read(&mut buf).unwrap_or(0);
                let mut pedido = String::from_utf8_lossy(&buf[..total]).into_owned();
                if pedido.starts_with("GET /fila ") {
                    let corpo = r#"{"acoes":[{"id":"ab-2","metodo":"POST","rota":"/api/device/tasks/9/done"}]}"#;
                    let _ = write!(
                        conexao,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corpo}",
                        corpo.len()
                    );
                } else if pedido.starts_with("POST /api/device/") {
                    let vez = tentativas_srv.fetch_add(1, Ordering::SeqCst);
                    if vez == 0 {
                        // Fecha a conexão sem responder para simular Orbit fora do ar (erro de transporte).
                        drop(conexao);
                    } else {
                        let corpo = r#"{"ok":true}"#;
                        let _ = write!(
                            conexao,
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corpo}",
                            corpo.len()
                        );
                    }
                } else if pedido.starts_with("PUT /fila/ab-2 ") {
                    let content_len = pedido
                        .lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            if k.eq_ignore_ascii_case("content-length") {
                                v.trim().parse::<usize>().ok()
                            } else {
                                None
                            }
                        })
                        .unwrap_or(0);
                    while let Some(pos) = pedido.find("\r\n\r\n") {
                        if pedido.len() - (pos + 4) >= content_len {
                            break;
                        }
                        let n = conexao.read(&mut buf[total..]).unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        total += n;
                        pedido = String::from_utf8_lossy(&buf[..total]).into_owned();
                    }
                    let corpo_req = pedido
                        .split_once("\r\n\r\n")
                        .map(|(_, b)| b.to_string())
                        .unwrap_or_default();
                    respostas_srv.lock().unwrap().push(corpo_req);
                    // Relay devolve 500 para manter a ação na fila nas chamadas seguintes.
                    let _ = write!(
                        conexao,
                        "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    );
                }
            }
        });

        let c = Config {
            relay: base.clone(),
            relay_key: "r".into(),
            orbit: base,
            orbit_key: "o".into(),
        };
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut feitas = Feitas::default();
        tauri::async_runtime::block_on(async {
            // 1a chamada: Orbit derruba a conexão -> 503, NÃO deve ir para `feitas`.
            drenar_fila(&http, &c, &mut feitas).await;
            assert!(feitas.0.is_empty());
            // 2a chamada: Orbit voltou -> executa de fato e grava 200 em `feitas`.
            drenar_fila(&http, &c, &mut feitas).await;
            assert_eq!(feitas.0.len(), 1);
            // 3a chamada: já está em `feitas` -> não executa novamente no Orbit.
            drenar_fila(&http, &c, &mut feitas).await;
        });

        assert_eq!(tentativas_orbit.load(Ordering::SeqCst), 2);
        let respostas = respostas_relay.lock().unwrap();
        assert_eq!(respostas.len(), 3);
        let r0: Value = serde_json::from_str(&respostas[0]).unwrap();
        let r1: Value = serde_json::from_str(&respostas[1]).unwrap();
        let r2: Value = serde_json::from_str(&respostas[2]).unwrap();
        assert_eq!(r0["status"], 503);
        assert_eq!(r1["status"], 200);
        assert_eq!(r1["corpo"], r#"{"ok":true}"#);
        assert_eq!(r2["status"], 200);
    }

    #[test]
    fn resposta_maior_que_limite_retorna_502_sem_ler_alem_do_teto() {
        use std::io::{Read, Write};

        let http = reqwest::Client::builder().no_proxy().build().unwrap();

        // Caso 1: Content-Length declarado acima de MAX_CORPO_RESPOSTA é recusado de imediato.
        let ouvinte_len = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base_len = format!("http://{}", ouvinte_len.local_addr().unwrap());
        let tamanho_grande = MAX_CORPO_RESPOSTA + 1024;
        std::thread::spawn(move || {
            if let Ok((mut conn, _)) = ouvinte_len.accept() {
                let mut buf = [0u8; 4096];
                let _ = conn.read(&mut buf);
                let _ = write!(
                    conn,
                    "HTTP/1.1 200 OK\r\nContent-Length: {tamanho_grande}\r\nConnection: close\r\n\r\n"
                );
                // Não envia o corpo inteiro: read_capped deve recusar pelo cabeçalho.
            }
        });
        let c_len = Config {
            relay: base_len.clone(),
            relay_key: "r".into(),
            orbit: base_len,
            orbit_key: "o".into(),
        };
        let res_len = tauri::async_runtime::block_on(repetir_no_orbit(
            &http,
            &c_len,
            "GET",
            "/api/device/summary",
            String::new(),
        ));
        assert_eq!(res_len.status, 502);
        assert_eq!(res_len.corpo, r#"{"error":"resposta grande demais"}"#);
        assert!(res_len.cacheavel);

        // Caso 2: sem Content-Length, read_capped aborta assim que passa de MAX_CORPO_RESPOSTA.
        let ouvinte_stream = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base_stream = format!("http://{}", ouvinte_stream.local_addr().unwrap());
        std::thread::spawn(move || {
            if let Ok((mut conn, _)) = ouvinte_stream.accept() {
                let mut buf = [0u8; 4096];
                let _ = conn.read(&mut buf);
                let _ = write!(conn, "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n");
                let bloco = vec![b'a'; 8192];
                for _ in 0..16 {
                    if conn.write_all(&bloco).is_err() {
                        break;
                    }
                }
            }
        });
        let c_stream = Config {
            relay: base_stream.clone(),
            relay_key: "r".into(),
            orbit: base_stream,
            orbit_key: "o".into(),
        };
        let res_stream = tauri::async_runtime::block_on(repetir_no_orbit(
            &http,
            &c_stream,
            "GET",
            "/api/device/summary",
            String::new(),
        ));
        assert_eq!(res_stream.status, 502);
        assert_eq!(res_stream.corpo, r#"{"error":"resposta grande demais"}"#);
        assert!(res_stream.cacheavel);
    }

    #[test]
    fn ler_orbit_recusa_resposta_acima_do_limite() {
        use std::io::{Read, Write};

        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let ouvinte = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", ouvinte.local_addr().unwrap());
        let tamanho_excedido = MAX_CORPO_ORBIT + 1;
        std::thread::spawn(move || {
            if let Ok((mut conn, _)) = ouvinte.accept() {
                let mut buf = [0u8; 4096];
                let _ = conn.read(&mut buf);
                let _ = write!(
                    conn,
                    "HTTP/1.1 200 OK\r\nContent-Length: {tamanho_excedido}\r\nConnection: close\r\n\r\n"
                );
            }
        });
        let c = Config {
            relay: base.clone(),
            relay_key: "r".into(),
            orbit: base,
            orbit_key: "o".into(),
        };
        let res = tauri::async_runtime::block_on(ler_orbit(&http, &c, "/api/device/summary"));
        assert_eq!(res, Err("orbit"));
    }

    #[test]
    fn juntar_paginas_deduplica_por_id_em_ordem_e_preserva_total() {
        let p1 = json!({
            "schema": 2,
            "day": "2026-12-09",
            "total": 500,
            "offset": 0,
            "hasMore": true,
            "items": [{"id": 1}, {"id": 2}, {"id": 2}]
        });
        let p2 = json!({
            "schema": 2,
            "day": "2026-12-09",
            "total": 500,
            "offset": 2,
            "hasMore": false,
            "items": [{"id": 2}, {"id": 3}, {"id": 1}, {"id": 4}]
        });
        let v = juntar_paginas(vec![p1, p2]).unwrap();
        assert_eq!(v["total"], 500);
        assert_eq!(v["offset"], 0);
        assert_eq!(v["hasMore"], false);
        let ids: Vec<i64> = v["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["id"].as_i64().unwrap())
            .collect();
        assert_eq!(ids, vec![1, 2, 3, 4]);

        // Quando chegam mais itens únicos que o total da primeira página, usa itens.len().
        let q1 =
            json!({"schema": 2, "total": 1, "offset": 0, "hasMore": true, "items": [{"id": 10}]});
        let q2 =
            json!({"schema": 2, "total": 2, "offset": 1, "hasMore": false, "items": [{"id": 11}]});
        let w = juntar_paginas(vec![q1, q2]).unwrap();
        assert_eq!(w["total"], 2);
    }

    fn servidor_tarefas_mock(
        total: usize,
        teto_offset: Option<usize>,
    ) -> (Config, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
        use std::io::{Read, Write};
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let ouvinte = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", ouvinte.local_addr().unwrap());
        let requisicoes = Arc::new(AtomicUsize::new(0));
        let contador = requisicoes.clone();

        std::thread::spawn(move || {
            for conexao in ouvinte.incoming().flatten() {
                let contador = contador.clone();
                std::thread::spawn(move || {
                    let mut conexao = conexao;
                    let mut buf = [0u8; 4096];
                    let n = conexao.read(&mut buf).unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    contador.fetch_add(1, Ordering::SeqCst);
                    let pedido = String::from_utf8_lossy(&buf[..n]);
                    let rota = pedido
                        .lines()
                        .next()
                        .and_then(|l| l.split_whitespace().nth(1))
                        .unwrap_or("");
                    let query = rota.split_once('?').map(|(_, q)| q).unwrap_or("");
                    let mut offset = 0usize;
                    let mut limit = 20usize;
                    for par in query.split('&') {
                        if let Some((k, v)) = par.split_once('=') {
                            if k == "offset" {
                                offset = v.parse().unwrap_or(0);
                            } else if k == "limit" {
                                limit = v.parse().unwrap_or(20);
                            }
                        }
                    }
                    let efetivo = teto_offset.map_or(offset, |teto| offset.min(teto));
                    let fim = (efetivo + limit).min(total);
                    let itens: Vec<Value> = if efetivo < total {
                        (efetivo..fim)
                            .map(|i| json!({"id": i + 1, "title": format!("Tarefa {}", i + 1)}))
                            .collect()
                    } else {
                        Vec::new()
                    };
                    let has_more = efetivo + itens.len() < total;
                    let corpo = json!({
                        "schema": 2,
                        "generatedAt": "2026-12-09T15:00:00Z",
                        "timezone": "America/Sao_Paulo",
                        "day": "2026-12-09",
                        "total": total,
                        "offset": efetivo,
                        "hasMore": has_more,
                        "items": itens,
                    })
                    .to_string();
                    let _ = write!(
                        conexao,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corpo}",
                        corpo.len()
                    );
                });
            }
        });

        (
            Config {
                relay: base.clone(),
                relay_key: "r".into(),
                orbit: base,
                orbit_key: "o".into(),
            },
            requisicoes,
        )
    }

    #[test]
    fn ler_tarefas_busca_250_tarefas_em_ordem_sem_duplicar() {
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let (c, requisicoes) = servidor_tarefas_mock(250, None);
        let texto = tauri::async_runtime::block_on(ler_tarefas(&http, &c)).unwrap();
        let v: Value = serde_json::from_str(&texto).unwrap();
        assert_eq!(requisicoes.load(Ordering::SeqCst), 13);
        assert_eq!(v["total"], 250);
        assert_eq!(v["offset"], 0);
        assert_eq!(v["hasMore"], false);
        let ids: Vec<usize> = v["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["id"].as_u64().unwrap() as usize)
            .collect();
        let esperado: Vec<usize> = (1..=250).collect();
        assert_eq!(ids, esperado);
    }

    #[test]
    fn ler_tarefas_respeita_teto_de_paginas_e_preserva_total_de_500() {
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let (c, requisicoes) = servidor_tarefas_mock(500, None);
        let texto = tauri::async_runtime::block_on(ler_tarefas(&http, &c)).unwrap();
        let v: Value = serde_json::from_str(&texto).unwrap();
        assert_eq!(requisicoes.load(Ordering::SeqCst), MAX_PAGINAS_TAREFAS);
        assert_eq!(v["total"], 500);
        assert_eq!(v["offset"], 0);
        assert_eq!(v["hasMore"], false);
        let ids: Vec<usize> = v["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["id"].as_u64().unwrap() as usize)
            .collect();
        let esperado: Vec<usize> = (1..=400).collect();
        assert_eq!(ids, esperado);
    }

    #[test]
    fn ler_tarefas_para_sem_duplicar_quando_orbit_trava_offset_em_200() {
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let (c, requisicoes) = servidor_tarefas_mock(250, Some(200));
        let texto = tauri::async_runtime::block_on(ler_tarefas(&http, &c)).unwrap();
        let v: Value = serde_json::from_str(&texto).unwrap();
        // Página 0 + 12 páginas paralelas previstas por total=250; descarta offset=220/240 que voltaram travados em 200 e não entra no fallback.
        assert_eq!(requisicoes.load(Ordering::SeqCst), 13);
        assert_eq!(v["total"], 250);
        assert_eq!(v["offset"], 0);
        assert_eq!(v["hasMore"], false);
        let ids: Vec<usize> = v["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["id"].as_u64().unwrap() as usize)
            .collect();
        let esperado: Vec<usize> = (1..=220).collect();
        assert_eq!(ids, esperado);
    }

    #[test]
    fn chave_dedup_ignora_apenas_generated_at_de_topo_e_faz_fallback_seguro() {
        let a = r#"{"generatedAt":"2026-12-16T01:00:00Z","count":3,"items":[{"id":1,"generatedAt":"2026-12-16T00:00:00Z"}]}"#;
        let b = r#"{"count":3,"generatedAt":"2026-12-16T01:00:15Z","items":[{"id":1,"generatedAt":"2026-12-16T00:00:00Z"}]}"#;
        let mudou_conteudo = r#"{"generatedAt":"2026-12-16T01:00:15Z","count":4,"items":[{"id":1,"generatedAt":"2026-12-16T00:00:00Z"}]}"#;
        let mudou_aninhado = r#"{"generatedAt":"2026-12-16T01:00:15Z","count":3,"items":[{"id":1,"generatedAt":"2026-12-16T00:01:00Z"}]}"#;

        assert_eq!(chave_dedup(a), chave_dedup(b));
        assert_ne!(chave_dedup(a), chave_dedup(mudou_conteudo));
        assert_ne!(chave_dedup(a), chave_dedup(mudou_aninhado));

        // Não-objetos JSON e JSON malformado caem no fallback bruto sem pânico.
        assert_eq!(chave_dedup("[1,2,3]"), "[1,2,3]");
        assert_eq!(chave_dedup("42"), "42");
        assert_eq!(chave_dedup("\"texto\""), "\"texto\"");
        assert_eq!(chave_dedup("null"), "null");
        assert_eq!(chave_dedup("{malformado"), "{malformado");
    }

    #[test]
    fn deve_enviar_respeita_conteudo_e_janela_de_heartbeat() {
        let t0 = Instant::now();
        assert!(deve_enviar(None, "k1", t0));

        let ultimo = UltimoEnvio {
            chave: "k1".into(),
            enviado_em: t0,
        };
        // Mesmo conteúdo dentro de 180 s: pula.
        assert!(!deve_enviar(Some(&ultimo), "k1", t0));
        assert!(!deve_enviar(
            Some(&ultimo),
            "k1",
            t0 + Duration::from_secs(179)
        ));
        // Mesmo conteúdo após 180 s: força heartbeat.
        assert!(deve_enviar(
            Some(&ultimo),
            "k1",
            t0 + Duration::from_secs(180)
        ));
        // Conteúdo diferente: envia de imediato mesmo no mesmo instante.
        assert!(deve_enviar(Some(&ultimo), "k2", t0));
    }

    /// Servidor falso de Orbit + relay para testar deduplicação, heartbeat e falha no PUT.
    fn iniciar_servidor_dados(
        respostas_orbit: Arc<Mutex<HashMap<String, String>>>,
        relay_ok: Arc<std::sync::atomic::AtomicBool>,
        puts_recebidos: Arc<Mutex<Vec<(String, String)>>>,
    ) -> Config {
        use std::io::{Read, Write};
        use std::sync::atomic::Ordering;

        let ouvinte = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", ouvinte.local_addr().unwrap());
        std::thread::spawn(move || {
            for conexao in ouvinte.incoming().flatten() {
                let respostas_c = respostas_orbit.clone();
                let relay_ok_c = relay_ok.clone();
                let puts_c = puts_recebidos.clone();
                std::thread::spawn(move || {
                    let mut conn = conexao;
                    let mut buf = [0u8; 16 * 1024];
                    let mut total = conn.read(&mut buf).unwrap_or(0);
                    if total == 0 {
                        return;
                    }
                    let mut req = String::from_utf8_lossy(&buf[..total]).into_owned();
                    let content_len = req
                        .lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            if k.eq_ignore_ascii_case("content-length") {
                                v.trim().parse::<usize>().ok()
                            } else {
                                None
                            }
                        })
                        .unwrap_or(0);
                    while let Some(pos) = req.find("\r\n\r\n") {
                        if req.len() - (pos + 4) >= content_len {
                            break;
                        }
                        let n = conn.read(&mut buf[total..]).unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        total += n;
                        req = String::from_utf8_lossy(&buf[..total]).into_owned();
                    }
                    let primeira_linha = req.lines().next().unwrap_or("");
                    let mut partes = primeira_linha.split_whitespace();
                    let metodo = partes.next().unwrap_or("");
                    let alvo = partes.next().unwrap_or("");
                    if metodo == "GET" {
                        let corpo = respostas_c
                            .lock()
                            .unwrap()
                            .get(alvo)
                            .cloned()
                            .unwrap_or_else(|| {
                                r#"{"generatedAt":"2026-12-16T00:00:00Z","items":[],"hasMore":false}"#
                                    .into()
                            });
                        let _ = write!(
                            conn,
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corpo}",
                            corpo.len()
                        );
                    } else if metodo == "PUT" {
                        let corpo_req = req
                            .split_once("\r\n\r\n")
                            .map(|(_, b)| b.to_string())
                            .unwrap_or_default();
                        puts_c.lock().unwrap().push((alvo.to_string(), corpo_req));
                        let status = if relay_ok_c.load(Ordering::SeqCst) {
                            "200 OK"
                        } else {
                            "500 Internal Server Error"
                        };
                        let _ = write!(
                            conn,
                            "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        );
                    }
                });
            }
        });
        Config {
            relay: base.clone(),
            relay_key: "r".into(),
            orbit: base,
            orbit_key: "o".into(),
        }
    }

    fn preencher_respostas(
        mapa: &mut HashMap<String, String>,
        generated_at: &str,
        summary_count: u32,
    ) {
        mapa.insert(
            "/api/device/summary?v=1.1".into(),
            format!(r#"{{"generatedAt":"{generated_at}","count":{summary_count}}}"#),
        );
        mapa.insert(
            "/api/device/review".into(),
            format!(r#"{{"generatedAt":"{generated_at}","pending":0}}"#),
        );
        mapa.insert(
            "/api/device/agenda?v=2".into(),
            format!(r#"{{"generatedAt":"{generated_at}","events":[]}}"#),
        );
        mapa.insert(
            "/api/device/messages/queue?limit=8".into(),
            format!(r#"{{"generatedAt":"{generated_at}","items":[]}}"#),
        );
        mapa.insert(
            "/api/device/messages/last".into(),
            format!(r#"{{"generatedAt":"{generated_at}","last":null}}"#),
        );
        mapa.insert(
            "/api/device/tasks?v=2&offset=0&limit=20".into(),
            format!(
                r#"{{"generatedAt":"{generated_at}","total":0,"offset":0,"hasMore":false,"items":[]}}"#
            ),
        );
    }

    #[test]
    fn enviar_dados_pula_quando_so_generated_at_muda_envia_na_mudanca_e_no_heartbeat() {
        use std::sync::atomic::AtomicBool;

        let respostas = Arc::new(Mutex::new(HashMap::new()));
        preencher_respostas(&mut respostas.lock().unwrap(), "2026-12-16T01:00:00Z", 1);
        let relay_ok = Arc::new(AtomicBool::new(true));
        let puts = Arc::new(Mutex::new(Vec::new()));
        let c = iniciar_servidor_dados(respostas.clone(), relay_ok, puts.clone());
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut enviados = HashMap::new();
        let t0 = Instant::now();

        tauri::async_runtime::block_on(async {
            // 1a leitura: envia todos os 6 recursos preservando o generatedAt original.
            assert_eq!(enviar_dados_em(&http, &c, &mut enviados, t0).await, None);
            {
                let p = puts.lock().unwrap();
                assert_eq!(p.len(), 6);
                let summary = p.iter().find(|(u, _)| u == "/instantaneo/summary").unwrap();
                assert!(summary
                    .1
                    .contains(r#""generatedAt":"2026-12-16T01:00:00Z""#));
            }
            puts.lock().unwrap().clear();

            // 2a leitura (+15 s): apenas generatedAt mudou -> nenhum PUT enviado.
            preencher_respostas(&mut respostas.lock().unwrap(), "2026-12-16T01:00:15Z", 1);
            assert_eq!(
                enviar_dados_em(&http, &c, &mut enviados, t0 + Duration::from_secs(15)).await,
                None
            );
            assert!(puts.lock().unwrap().is_empty());

            // 3a leitura (+30 s): summary mudou de count=1 para count=2 -> envia apenas summary.
            preencher_respostas(&mut respostas.lock().unwrap(), "2026-12-16T01:00:30Z", 2);
            let t_mudanca = t0 + Duration::from_secs(30);
            assert_eq!(
                enviar_dados_em(&http, &c, &mut enviados, t_mudanca).await,
                None
            );
            {
                let p = puts.lock().unwrap();
                assert_eq!(p.len(), 1);
                assert_eq!(p[0].0, "/instantaneo/summary");
                assert!(p[0].1.contains(r#""count":2"#));
                assert!(p[0].1.contains(r#""generatedAt":"2026-12-16T01:00:30Z""#));
            }
            assert_eq!(enviados.get("summary").unwrap().enviado_em, t_mudanca);
            puts.lock().unwrap().clear();

            // 4a leitura (+180 s de t0): os 5 recursos sem mudança atingem heartbeat; summary (t0+30s) ainda não.
            preencher_respostas(&mut respostas.lock().unwrap(), "2026-12-16T01:03:00Z", 2);
            let t_hb = t0 + Duration::from_secs(180);
            assert_eq!(enviar_dados_em(&http, &c, &mut enviados, t_hb).await, None);
            {
                let p = puts.lock().unwrap();
                assert_eq!(p.len(), 5);
                assert!(p.iter().all(|(u, _)| u != "/instantaneo/summary"));
                assert!(p
                    .iter()
                    .all(|(_, body)| body.contains(r#""generatedAt":"2026-12-16T01:03:00Z""#)));
            }
            puts.lock().unwrap().clear();

            // 5a leitura (+210 s de t0 = +180 s de t_mudanca): summary atinge seu heartbeat com novo generatedAt.
            preencher_respostas(&mut respostas.lock().unwrap(), "2026-12-16T01:03:30Z", 2);
            let t_hb_summary = t_mudanca + Duration::from_secs(180);
            assert_eq!(
                enviar_dados_em(&http, &c, &mut enviados, t_hb_summary).await,
                None
            );
            {
                let p = puts.lock().unwrap();
                assert_eq!(p.len(), 1);
                assert_eq!(p[0].0, "/instantaneo/summary");
                assert!(p[0].1.contains(r#""generatedAt":"2026-12-16T01:03:30Z""#));
            }
        });
    }

    #[test]
    fn falha_no_put_do_relay_nao_atualiza_cache_nem_timestamp_e_tenta_novamente() {
        use std::sync::atomic::{AtomicBool, Ordering};

        let respostas = Arc::new(Mutex::new(HashMap::new()));
        preencher_respostas(&mut respostas.lock().unwrap(), "2026-12-16T01:00:00Z", 1);
        let relay_ok = Arc::new(AtomicBool::new(false));
        let puts = Arc::new(Mutex::new(Vec::new()));
        let c = iniciar_servidor_dados(respostas.clone(), relay_ok.clone(), puts.clone());
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut enviados = HashMap::new();
        let t0 = Instant::now();

        tauri::async_runtime::block_on(async {
            // Falha no envio inicial: cache continua vazio.
            assert_eq!(
                enviar_dados_em(&http, &c, &mut enviados, t0).await,
                Some("relay")
            );
            assert!(enviados.is_empty());
            assert_eq!(puts.lock().unwrap().len(), 6);
            puts.lock().unwrap().clear();

            // Relay volta: todos os 6 recursos são enviados e gravados no cache.
            relay_ok.store(true, Ordering::SeqCst);
            let t1 = t0 + Duration::from_secs(15);
            assert_eq!(enviar_dados_em(&http, &c, &mut enviados, t1).await, None);
            assert_eq!(enviados.len(), 6);
            assert_eq!(puts.lock().unwrap().len(), 6);
            let chave_anterior = enviados.get("summary").unwrap().chave.clone();
            let ts_anterior = enviados.get("summary").unwrap().enviado_em;
            puts.lock().unwrap().clear();

            // Conteúdo muda mas relay falha: cache preserva chave e timestamp anteriores.
            preencher_respostas(&mut respostas.lock().unwrap(), "2026-12-16T01:00:30Z", 9);
            relay_ok.store(false, Ordering::SeqCst);
            let t2 = t1 + Duration::from_secs(15);
            assert_eq!(
                enviar_dados_em(&http, &c, &mut enviados, t2).await,
                Some("relay")
            );
            assert_eq!(enviados.get("summary").unwrap().chave, chave_anterior);
            assert_eq!(enviados.get("summary").unwrap().enviado_em, ts_anterior);
            puts.lock().unwrap().clear();

            // Relay volta na leitura seguinte: summary é reenviado mesmo sem nova mudança.
            relay_ok.store(true, Ordering::SeqCst);
            let t3 = t2 + Duration::from_secs(15);
            assert_eq!(enviar_dados_em(&http, &c, &mut enviados, t3).await, None);
            {
                let p = puts.lock().unwrap();
                assert_eq!(p.len(), 1);
                assert_eq!(p[0].0, "/instantaneo/summary");
                assert!(p[0].1.contains(r#""count":9"#));
            }
            assert_eq!(enviados.get("summary").unwrap().enviado_em, t3);
        });
    }

    #[test]
    fn enviar_dados_lida_com_payload_nao_objeto_ou_malformado_sem_panico() {
        use std::sync::atomic::AtomicBool;

        let respostas = Arc::new(Mutex::new(HashMap::new()));
        preencher_respostas(&mut respostas.lock().unwrap(), "2026-12-16T01:00:00Z", 1);
        respostas
            .lock()
            .unwrap()
            .insert("/api/device/summary?v=1.1".into(), "[1,2,3]".into());
        respostas
            .lock()
            .unwrap()
            .insert("/api/device/review".into(), "{json quebrado".into());

        let relay_ok = Arc::new(AtomicBool::new(true));
        let puts = Arc::new(Mutex::new(Vec::new()));
        let c = iniciar_servidor_dados(respostas.clone(), relay_ok, puts.clone());
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut enviados = HashMap::new();
        let t0 = Instant::now();

        tauri::async_runtime::block_on(async {
            assert_eq!(enviar_dados_em(&http, &c, &mut enviados, t0).await, None);
            assert_eq!(puts.lock().unwrap().len(), 6);
            puts.lock().unwrap().clear();

            // Mesmos payloads brutos dentro da janela: pula PUT.
            assert_eq!(
                enviar_dados_em(&http, &c, &mut enviados, t0 + Duration::from_secs(15)).await,
                None
            );
            assert!(puts.lock().unwrap().is_empty());

            // Alteração no payload malformado dispara PUT normalmente.
            respostas
                .lock()
                .unwrap()
                .insert("/api/device/review".into(), "{json quebrado 2".into());
            assert_eq!(
                enviar_dados_em(&http, &c, &mut enviados, t0 + Duration::from_secs(30)).await,
                None
            );
            let p = puts.lock().unwrap();
            assert_eq!(p.len(), 1);
            assert_eq!(p[0].0, "/instantaneo/review");
            assert_eq!(p[0].1, "{json quebrado 2");
        });
    }

    #[test]
    fn estado_ponte_compartilhado_preserva_erros_independentes() {
        let mut estado = EstadoPonte::default();
        assert_eq!(
            estado.registrar_fila(None),
            Some("ponte orbit: fila=ok dados=ok".to_string())
        );
        assert_eq!(estado.registrar_dados(None), None);
        assert_eq!(
            estado.registrar_dados(Some("orbit")),
            Some("ponte orbit: fila=ok dados=orbit".to_string())
        );
        // Fila continua ok e não sobrescreve o erro de dados.
        assert_eq!(estado.registrar_fila(None), None);
        assert_eq!(
            estado.registrar_fila(Some("relay")),
            Some("ponte orbit: fila=relay dados=orbit".to_string())
        );
        assert_eq!(
            estado.registrar_dados(None),
            Some("ponte orbit: fila=relay dados=ok".to_string())
        );
        assert_eq!(
            estado.registrar_fila(None),
            Some("ponte orbit: fila=ok dados=ok".to_string())
        );
    }

    #[test]
    fn atraso_em_enviar_dados_nao_atrasa_ciclo_de_2s_da_fila() {
        use std::io::{Read, Write};
        use std::sync::atomic::{AtomicUsize, Ordering};

        let ouvinte = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", ouvinte.local_addr().unwrap());
        let leituras_fila = Arc::new(AtomicUsize::new(0));
        let leituras_fila_srv = leituras_fila.clone();
        let leituras_dados = Arc::new(AtomicUsize::new(0));
        let leituras_dados_srv = leituras_dados.clone();

        std::thread::spawn(move || {
            for conexao in ouvinte.incoming().flatten() {
                let fila_c = leituras_fila_srv.clone();
                let dados_c = leituras_dados_srv.clone();
                std::thread::spawn(move || {
                    let mut conn = conexao;
                    let mut buf = [0u8; 4096];
                    let n = conn.read(&mut buf).unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let linha = req.lines().next().unwrap_or("");
                    let corpo = if linha.starts_with("GET /fila ") {
                        fila_c.fetch_add(1, Ordering::SeqCst);
                        r#"{"acoes":[]}"#
                    } else if linha.starts_with("GET /api/device/summary") {
                        dados_c.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_secs(3));
                        r#"{"generatedAt":"2026-12-16T00:00:00Z","ok":true}"#
                    } else if linha.starts_with("GET /api/device/tasks") {
                        r#"{"schema":2,"total":0,"offset":0,"hasMore":false,"items":[]}"#
                    } else if linha.starts_with("GET /api/device/") {
                        r#"{"generatedAt":"2026-12-16T00:00:00Z","ok":true}"#
                    } else {
                        "{}"
                    };
                    let _ = write!(
                        conn,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corpo}",
                        corpo.len()
                    );
                });
            }
        });

        let c = Config {
            relay: base.clone(),
            relay_key: "r".into(),
            orbit: base,
            orbit_key: "o".into(),
        };
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let (config_tx, config_rx) = watch::channel(EstadoConfig {
            cfg: Some(c),
            pausado: false,
            geracao: 1,
        });
        let sinal_dados = Arc::new(Notify::new());
        let estado = Arc::new(Mutex::new(EstadoPonte::default()));

        tauri::async_runtime::block_on(async {
            let t_fila = tokio::spawn(ciclo_fila(
                http.clone(),
                config_rx.clone(),
                sinal_dados.clone(),
                estado.clone(),
            ));
            let t_dados = tokio::spawn(ciclo_dados(http, config_rx, sinal_dados, estado));

            // Enquanto `enviar_dados` está preso no atraso de 3 s, `drenar_fila` precisa completar
            // o primeiro tick (t=0) e o segundo tick (t=2 s) antes dos 3 s terminarem.
            tokio::time::sleep(Duration::from_millis(2600)).await;
            assert!(
                leituras_dados.load(Ordering::SeqCst) >= 1,
                "enviar_dados deve ter iniciado"
            );
            let polls = leituras_fila.load(Ordering::SeqCst);
            assert!(
                polls >= 2,
                "drenar_fila deveria ter completado ao menos 2 ciclos de 2 s durante o atraso de 3 s, fez {polls}"
            );

            drop(config_tx);
            t_fila.abort();
            t_dados.abort();
        });
    }

    #[test]
    fn enviar_dados_le_e_envia_todos_os_recursos_em_paralelo() {
        use std::io::{Read, Write};
        use std::sync::atomic::{AtomicUsize, Ordering};

        let ouvinte = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", ouvinte.local_addr().unwrap());
        let gets = Arc::new(AtomicUsize::new(0));
        let puts = Arc::new(Mutex::new(Vec::<String>::new()));
        let gets_srv = gets.clone();
        let puts_srv = puts.clone();

        std::thread::spawn(move || {
            for conexao in ouvinte.incoming().flatten() {
                let gets_c = gets_srv.clone();
                let puts_c = puts_srv.clone();
                std::thread::spawn(move || {
                    let mut conn = conexao;
                    let mut buf = [0u8; 4096];
                    let n = conn.read(&mut buf).unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let linha = req.lines().next().unwrap_or("");
                    std::thread::sleep(Duration::from_millis(200));
                    let corpo = if linha.starts_with("GET /api/device/tasks") {
                        gets_c.fetch_add(1, Ordering::SeqCst);
                        r#"{"schema":2,"generatedAt":"2026-12-16T00:00:00Z","total":1,"offset":0,"hasMore":false,"items":[{"id":1}]}"#
                    } else if linha.starts_with("GET /api/device/") {
                        gets_c.fetch_add(1, Ordering::SeqCst);
                        r#"{"generatedAt":"2026-12-16T00:00:00Z","ok":true}"#
                    } else if let Some(rest) = linha.strip_prefix("PUT /instantaneo/") {
                        let recurso = rest.split_whitespace().next().unwrap_or("").to_string();
                        puts_c.lock().unwrap().push(recurso);
                        "{}"
                    } else {
                        "{}"
                    };
                    let _ = write!(
                        conn,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corpo}",
                        corpo.len()
                    );
                });
            }
        });

        let c = Config {
            relay: base.clone(),
            relay_key: "r".into(),
            orbit: base,
            orbit_key: "o".into(),
        };
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut enviados = HashMap::new();

        let inicio = Instant::now();
        let erro = tauri::async_runtime::block_on(enviar_dados(&http, &c, &mut enviados));
        let decorrido = inicio.elapsed();

        assert_eq!(erro, None);
        assert_eq!(gets.load(Ordering::SeqCst), 6);
        assert_eq!(puts.lock().unwrap().len(), 6);
        assert_eq!(enviados.len(), 6);
        // 6 GETs + 6 PUTs sequenciais a 200 ms levariam >= 2400 ms; em paralelo leva ~400 ms.
        assert!(
            decorrido < Duration::from_millis(1500),
            "esperava sincronização concorrente (<1500 ms), levou {decorrido:?}"
        );
    }

    #[test]
    fn deduplica_ignorando_generated_at_e_reenvia_heartbeat_apos_180s() {
        use std::io::{Read, Write};
        use std::sync::atomic::{AtomicUsize, Ordering};

        let ouvinte = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", ouvinte.local_addr().unwrap());
        let rodada = Arc::new(AtomicUsize::new(0));
        let puts = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
        let rodada_srv = rodada.clone();
        let puts_srv = puts.clone();

        std::thread::spawn(move || {
            for conexao in ouvinte.incoming().flatten() {
                let rodada_c = rodada_srv.clone();
                let puts_c = puts_srv.clone();
                std::thread::spawn(move || {
                    let mut conn = conexao;
                    let mut buf = [0u8; 8192];
                    let mut total = conn.read(&mut buf).unwrap_or(0);
                    let mut req = String::from_utf8_lossy(&buf[..total]).into_owned();
                    let content_len = req
                        .lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            if k.eq_ignore_ascii_case("content-length") {
                                v.trim().parse::<usize>().ok()
                            } else {
                                None
                            }
                        })
                        .unwrap_or(0);
                    while let Some(pos) = req.find("\r\n\r\n") {
                        if req.len() - (pos + 4) >= content_len {
                            break;
                        }
                        let n = conn.read(&mut buf[total..]).unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        total += n;
                        req = String::from_utf8_lossy(&buf[..total]).into_owned();
                    }
                    let linha = req.lines().next().unwrap_or("");
                    let r = rodada_c.load(Ordering::SeqCst);
                    let ts = format!("2026-12-16T00:0{r}:00Z");
                    let corpo = if linha.starts_with("GET /api/device/tasks") {
                        format!(
                            r#"{{"schema":2,"generatedAt":"{ts}","total":1,"offset":0,"hasMore":false,"items":[{{"id":1}}]}}"#
                        )
                    } else if linha.starts_with("GET /api/device/") {
                        format!(r#"{{"generatedAt":"{ts}","valor":42}}"#)
                    } else if let Some(rest) = linha.strip_prefix("PUT /instantaneo/") {
                        let recurso = rest.split_whitespace().next().unwrap_or("").to_string();
                        let body = req
                            .split_once("\r\n\r\n")
                            .map(|(_, b)| b.to_string())
                            .unwrap_or_default();
                        puts_c.lock().unwrap().push((recurso, body));
                        "{}".to_string()
                    } else {
                        "{}".to_string()
                    };
                    let _ = write!(
                        conn,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corpo}",
                        corpo.len()
                    );
                });
            }
        });

        let c = Config {
            relay: base.clone(),
            relay_key: "r".into(),
            orbit: base,
            orbit_key: "o".into(),
        };
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut enviados = HashMap::new();
        let t0 = Instant::now();

        tauri::async_runtime::block_on(async {
            // Rodada 0 (t=0): envia todos os 6 recursos.
            assert_eq!(enviar_dados_em(&http, &c, &mut enviados, t0).await, None);
            assert_eq!(puts.lock().unwrap().len(), 6);

            // Rodada 1 (t+120s): apenas `generatedAt` muda -> nenhum PUT deve ser enviado ainda.
            rodada.store(1, Ordering::SeqCst);
            assert_eq!(
                enviar_dados_em(&http, &c, &mut enviados, t0 + Duration::from_secs(120)).await,
                None
            );
            assert_eq!(puts.lock().unwrap().len(), 6);

            // Rodada 2 (t+180s): heartbeat vence -> reenvia os 6 recursos com o JSON original intacto.
            rodada.store(2, Ordering::SeqCst);
            assert_eq!(
                enviar_dados_em(&http, &c, &mut enviados, t0 + Duration::from_secs(180)).await,
                None
            );
            let gravados = puts.lock().unwrap();
            assert_eq!(gravados.len(), 12);
            let ultimo_summary = gravados
                .iter()
                .rev()
                .find(|(rec, _)| rec == "summary")
                .map(|(_, b)| b.as_str())
                .unwrap();
            assert_eq!(
                ultimo_summary,
                r#"{"generatedAt":"2026-12-16T00:02:00Z","valor":42}"#
            );
        });
    }

    #[test]
    fn ler_tarefas_busca_paginas_em_paralelo_preservando_ordem_de_offset() {
        use std::io::{Read, Write};

        let ouvinte = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", ouvinte.local_addr().unwrap());

        // 5 páginas (90 tarefas, 20 por página nas 4 primeiras e 10 na última).
        // Atraso invertido nas páginas 1..4 para garantir que respostas fora de ordem
        // continuam sendo montadas na ordem exata de offset.
        std::thread::spawn(move || {
            for conexao in ouvinte.incoming().flatten() {
                std::thread::spawn(move || {
                    let mut conn = conexao;
                    let mut buf = [0u8; 4096];
                    let n = conn.read(&mut buf).unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let linha = req.lines().next().unwrap_or("");
                    let offset: usize = linha
                        .split("offset=")
                        .nth(1)
                        .and_then(|s| s.split('&').next())
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(0);
                    if offset > 0 {
                        let atraso_ms = match offset {
                            20 => 180,
                            40 => 120,
                            60 => 60,
                            _ => 10,
                        };
                        std::thread::sleep(Duration::from_millis(atraso_ms));
                    }
                    let total = 90usize;
                    let fim = (offset + 20).min(total);
                    let items: Vec<Value> = (offset..fim).map(|i| json!({ "id": i })).collect();
                    let has_more = fim < total;
                    let corpo = json!({
                        "schema": 2,
                        "day": "2026-12-16",
                        "total": total,
                        "offset": offset,
                        "hasMore": has_more,
                        "items": items
                    })
                    .to_string();
                    let _ = write!(
                        conn,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corpo}",
                        corpo.len()
                    );
                });
            }
        });

        let c = Config {
            relay: base.clone(),
            relay_key: "r".into(),
            orbit: base,
            orbit_key: "o".into(),
        };
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let texto = tauri::async_runtime::block_on(ler_tarefas(&http, &c)).unwrap();
        let obtido: Value = serde_json::from_str(&texto).unwrap();

        let paginas_esperadas: Vec<Value> = (0..5)
            .map(|p| {
                let offset = p * 20;
                let fim = (offset + 20).min(90);
                let items: Vec<Value> = (offset..fim).map(|i| json!({ "id": i })).collect();
                json!({
                    "schema": 2,
                    "day": "2026-12-16",
                    "total": 90,
                    "offset": offset,
                    "hasMore": fim < 90,
                    "items": items
                })
            })
            .collect();
        let esperado = juntar_paginas(paginas_esperadas).unwrap();
        assert_eq!(obtido, esperado);
    }

    #[test]
    fn acao_aplicada_acorda_ciclo_de_dados_sem_esperar_15s() {
        use std::io::{Read, Write};
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

        let ouvinte = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", ouvinte.local_addr().unwrap());
        let acao_entregue = Arc::new(AtomicBool::new(false));
        let leituras_summary = Arc::new(AtomicUsize::new(0));
        let acao_srv = acao_entregue.clone();
        let summary_srv = leituras_summary.clone();

        std::thread::spawn(move || {
            for conexao in ouvinte.incoming().flatten() {
                let acao_c = acao_srv.clone();
                let summary_c = summary_srv.clone();
                std::thread::spawn(move || {
                    let mut conn = conexao;
                    let mut buf = [0u8; 4096];
                    let n = conn.read(&mut buf).unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let linha = req.lines().next().unwrap_or("");
                    let corpo = if linha.starts_with("GET /fila ") {
                        if !acao_c.swap(true, Ordering::SeqCst) {
                            r#"{"acoes":[{"id":"ac-1","metodo":"POST","rota":"/api/device/tasks/7/done"}]}"#
                        } else {
                            r#"{"acoes":[]}"#
                        }
                    } else if linha.starts_with("GET /api/device/summary") {
                        summary_c.fetch_add(1, Ordering::SeqCst);
                        r#"{"generatedAt":"2026-12-16T00:00:00Z","ok":true}"#
                    } else if linha.starts_with("GET /api/device/tasks") {
                        r#"{"schema":2,"total":0,"offset":0,"hasMore":false,"items":[]}"#
                    } else {
                        "{}"
                    };
                    let _ = write!(
                        conn,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corpo}",
                        corpo.len()
                    );
                });
            }
        });

        let c = Config {
            relay: base.clone(),
            relay_key: "r".into(),
            orbit: base,
            orbit_key: "o".into(),
        };
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let (config_tx, config_rx) = watch::channel(EstadoConfig {
            cfg: Some(c),
            pausado: false,
            geracao: 1,
        });
        let sinal_dados = Arc::new(Notify::new());
        let estado = Arc::new(Mutex::new(EstadoPonte::default()));

        tauri::async_runtime::block_on(async {
            let t_dados = tokio::spawn(ciclo_dados(
                http.clone(),
                config_rx.clone(),
                sinal_dados.clone(),
                estado.clone(),
            ));

            // Aguarda a primeira sincronização completar e `ciclo_dados` entrar no sleep de 15 s.
            for _ in 0..50 {
                if leituras_summary.load(Ordering::SeqCst) >= 1 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            assert_eq!(leituras_summary.load(Ordering::SeqCst), 1);

            let t_fila = tokio::spawn(ciclo_fila(http, config_rx, sinal_dados, estado));

            // A ação aplicada deve acordar `ciclo_dados` imediatamente (bem antes dos 15 s).
            for _ in 0..50 {
                if leituras_summary.load(Ordering::SeqCst) >= 2 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            assert!(
                leituras_summary.load(Ordering::SeqCst) >= 2,
                "ciclo_dados deveria ter sido acordado pelo sinal de ação aplicada"
            );

            drop(config_tx);
            t_fila.abort();
            t_dados.abort();
        });
    }
}
