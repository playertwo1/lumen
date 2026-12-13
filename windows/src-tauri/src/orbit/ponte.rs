// Ponte do Orbit com a placa pelo relay (questionário de 2026-12-09, P1 e P2; spec em
// docs/superpowers/specs/2026-12-09-ponte-relay-orbit.md).
//
// O Lumen repassa a API `/api/device` do Orbit local ao Worker `assistente-relay`, e a placa lê de
// lá em qualquer rede:
// - a cada 15 s, as respostas de leitura do Orbit viram instantâneos no relay (só o que mudou);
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
const MAX_FEITAS: usize = 128;

/// Últimas ações já repetidas no Orbit, com a resposta (status e corpo). Se o relay não recebeu a
/// resposta e a ação continua na fila, ela é só devolvida de novo, sem rodar outra vez.
#[derive(Default)]
struct Feitas(VecDeque<(String, u16, String)>);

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
    let mut enviados: HashMap<&'static str, String> = HashMap::new();
    let mut proximos_dados = Instant::now();
    let mut ultimo_estado = String::new();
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
        let mut erro_dados = None;
        if aplicadas > 0 || Instant::now() >= proximos_dados {
            erro_dados = enviar_dados(&http, c, &mut enviados).await;
            proximos_dados = Instant::now() + INTERVALO_DADOS;
        }
        let houve_erro = erro_fila.is_some() || erro_dados.is_some();
        if houve_erro {
            falhas = falhas.saturating_add(1);
        } else {
            falhas = 0;
        }
        let estado = format!(
            "{} {}",
            erro_fila.unwrap_or("ok"),
            erro_dados.unwrap_or("ok")
        );
        if estado != ultimo_estado {
            crate::log::line(format!(
                "ponte orbit: fila={} dados={}",
                erro_fila.unwrap_or("ok"),
                erro_dados.unwrap_or("ok")
            ));
            ultimo_estado = estado;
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

/// Lê o Orbit local e envia ao relay o que mudou. Devolve o código do primeiro erro, se houver.
async fn enviar_dados(
    http: &reqwest::Client,
    c: &Config,
    enviados: &mut HashMap<&'static str, String>,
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
        if enviados.get(recurso) == Some(&texto) {
            continue;
        }
        let url = format!("{}/instantaneo/{recurso}", c.relay);
        let ok = http
            .put(url)
            .bearer_auth(&c.relay_key)
            .header("Content-Type", "application/json")
            .body(texto.clone())
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false);
        if ok {
            enviados.insert(recurso, texto);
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
    r.text().await.map_err(|_| "orbit")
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
        Ok(r) if r.status().is_success() => match r.json().await {
            Ok(v) => v,
            Err(_) => return (0, Some("relay-json")),
        },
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
                let (status, resposta) = if !rota_permitida(rota) {
                    (400, r#"{"error":"rota não permitida"}"#.to_string())
                } else {
                    repetir_no_orbit(http, c, metodo, rota, corpo).await
                };
                if feitas.0.len() == MAX_FEITAS {
                    feitas.0.pop_front();
                }
                feitas.0.push_back((chave, status, resposta.clone()));
                (status, resposta)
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
) -> (u16, String) {
    let metodo = match metodo {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        "DELETE" => reqwest::Method::DELETE,
        _ => return (405, r#"{"error":"Method Not Allowed"}"#.to_string()),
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
            let mut texto = r.text().await.unwrap_or_default();
            if texto.len() > MAX_CORPO_RESPOSTA {
                texto = r#"{"error":"resposta grande demais"}"#.to_string();
            }
            (status, texto)
        }
        Err(_) => (503, r#"{"error":"Orbit fora do ar"}"#.to_string()),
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
}
