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

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::Ordering;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::sync::Notify;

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

/// Estado observado no ciclo para registrar no log apenas transições reais, sem perder
/// `erro_dados` nos ticks de 2 s em que `enviar_dados` não roda.
#[derive(Default)]
struct EstadoPonte {
    erro_dados: Option<&'static str>,
    ultimo_estado: String,
}

impl EstadoPonte {
    fn resetar_dados(&mut self) {
        self.erro_dados = None;
    }

    fn registrar(
        &mut self,
        erro_fila: Option<&'static str>,
        novo_erro_dados: Option<Option<&'static str>>,
    ) -> Option<String> {
        if let Some(erro) = novo_erro_dados {
            self.erro_dados = erro;
        }
        let fila = erro_fila.unwrap_or("ok");
        let dados = self.erro_dados.unwrap_or("ok");
        let estado = format!("{fila} {dados}");
        if estado != self.ultimo_estado {
            self.ultimo_estado = estado;
            Some(format!("ponte orbit: fila={fila} dados={dados}"))
        } else {
            None
        }
    }
}

struct UltimoEnvio {
    chave: String,
    enviado_em: Instant,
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

fn deve_enviar(ultimo: Option<&UltimoEnvio>, chave: &str, agora: Instant) -> bool {
    match ultimo {
        Some(u) if u.chave == chave => {
            agora.saturating_duration_since(u.enviado_em) >= INTERVALO_HEARTBEAT
        }
        _ => true,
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
    let mut cfg: Option<Config> = None;
    let mut enviados: HashMap<&'static str, UltimoEnvio> = HashMap::new();
    let mut proximos_dados = Instant::now();
    let mut estado = EstadoPonte::default();
    let mut feitas = Feitas::default();
    let mut ler_agora = true;
    let mut falhas: u32 = 0;

    loop {
        if crate::integrations::PAUSED.load(Ordering::Relaxed) {
            WAKE.notified().await;
            ler_agora = true;
            falhas = 0;
            continue;
        }
        if ler_agora {
            let nova = tauri::async_runtime::spawn_blocking(ler_config)
                .await
                .ok()
                .flatten();
            if nova != cfg {
                enviados.clear();
                estado.resetar_dados();
                proximos_dados = Instant::now();
                falhas = 0;
                crate::log::line(if nova.is_some() {
                    "ponte orbit: ligada"
                } else {
                    "ponte orbit: desligada"
                });
            }
            cfg = nova;
            ler_agora = false;
        }
        let Some(c) = &cfg else {
            // Sem configuração ativa: dorme até alguma chave ser salva (0 wakeups).
            WAKE.notified().await;
            ler_agora = true;
            continue;
        };

        let (aplicadas, erro_fila) = drenar_fila(&http, c, &mut feitas).await;
        let novo_erro_dados = if aplicadas > 0 || Instant::now() >= proximos_dados {
            let erro = enviar_dados(&http, c, &mut enviados).await;
            proximos_dados = Instant::now() + INTERVALO_DADOS;
            Some(erro)
        } else {
            None
        };
        let houve_erro = erro_fila.is_some() || novo_erro_dados.flatten().is_some();
        if houve_erro {
            falhas = falhas.saturating_add(1);
        } else {
            falhas = 0;
        }
        if let Some(linha) = estado.registrar(erro_fila, novo_erro_dados) {
            crate::log::line(linha);
        }

        let espera = proximo_intervalo(falhas);
        tokio::select! {
            _ = tokio::time::sleep(espera) => {}
            _ = WAKE.notified() => {
                // Acordado por retorno de rede, wake pós-sleep ou mudança de configuração.
                ler_agora = true;
                falhas = 0;
                proximos_dados = Instant::now();
            }
        }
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
    let mut lidos: Vec<(&'static str, String)> = Vec::new();
    for (recurso, rota) in RECURSOS {
        match ler_orbit(http, c, rota).await {
            Ok(texto) => lidos.push((recurso, texto)),
            Err(e) => {
                erro.get_or_insert(e);
            }
        }
    }
    match ler_tarefas(http, c).await {
        Ok(texto) => lidos.push(("tasks", texto)),
        Err(e) => {
            erro.get_or_insert(e);
        }
    }
    for (recurso, texto) in lidos {
        let chave = chave_dedup(&texto);
        if !deve_enviar(enviados.get(recurso), &chave, agora) {
            continue;
        }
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

/// O Orbit pagina as tarefas de 20 em 20; o relay quer a lista inteira e pagina sozinho.
async fn ler_tarefas(http: &reqwest::Client, c: &Config) -> Result<String, &'static str> {
    let mut paginas = Vec::new();
    let mut offset = 0usize;
    for _ in 0..MAX_PAGINAS_TAREFAS {
        let texto = ler_orbit(
            http,
            c,
            &format!("/api/device/tasks?v=2&offset={offset}&limit=20"),
        )
        .await?;
        let pagina: Value = serde_json::from_str(&texto).map_err(|_| "orbit-json")?;
        let n = pagina
            .get("items")
            .and_then(Value::as_array)
            .map_or(0, Vec::len);
        let mais = pagina
            .get("hasMore")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        paginas.push(pagina);
        if !mais || n == 0 {
            break;
        }
        offset += n;
    }
    juntar_paginas(paginas)
        .map(|v| v.to_string())
        .ok_or("orbit-json")
}

/// Junta as páginas `v2` numa só, mantendo os campos da primeira.
fn juntar_paginas(paginas: Vec<Value>) -> Option<Value> {
    let mut iter = paginas.into_iter();
    let mut primeira = iter.next()?;
    let mut itens: Vec<Value> = primeira.get("items")?.as_array()?.clone();
    for p in iter {
        itens.extend(
            p.get("items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
        );
    }
    let obj = primeira.as_object_mut()?;
    obj.insert("total".into(), json!(itens.len()));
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
        respostas_orbit: std::sync::Arc<std::sync::Mutex<HashMap<String, String>>>,
        relay_ok: std::sync::Arc<std::sync::atomic::AtomicBool>,
        puts_recebidos: std::sync::Arc<std::sync::Mutex<Vec<(String, String)>>>,
    ) -> Config {
        use std::io::{Read, Write};
        use std::sync::atomic::Ordering;

        let ouvinte = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", ouvinte.local_addr().unwrap());
        std::thread::spawn(move || {
            for conexao in ouvinte.incoming() {
                let Ok(mut conn) = conexao else { break };
                let mut buf = [0u8; 16 * 1024];
                let mut total = conn.read(&mut buf).unwrap_or(0);
                if total == 0 {
                    continue;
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
                    let corpo = respostas_orbit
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
                    puts_recebidos
                        .lock()
                        .unwrap()
                        .push((alvo.to_string(), corpo_req));
                    let status = if relay_ok.load(Ordering::SeqCst) {
                        "200 OK"
                    } else {
                        "500 Internal Server Error"
                    };
                    let _ = write!(
                        conn,
                        "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    );
                }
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
        use std::sync::{Arc, Mutex};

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
        use std::sync::{Arc, Mutex};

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
        use std::sync::{Arc, Mutex};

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
}
