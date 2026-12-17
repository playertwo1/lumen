// Clima na ilha (Open-Meteo, sem chave). Desligado até o dono escolher uma cidade em Ajustes → Clima:
// sem cidade, nenhuma rede. Com ela, a previsão é lida no máximo a cada 30 min (cache em memória) e
// só quando a ilha pede (visível). A busca de cidade usa a geocodificação do Open-Meteo e só roda
// quando o dono digita na página Clima. Nada daqui vai a log além de "falhou".
//
// A cidade escolhida fica em `clima.json` (nome, latitude e longitude: dado de lugar que o dono
// escolheu, sem segredo) na pasta de configuração. A parte pura (leitura das respostas, o código do
// tempo, a dica de chuva) tem testes; a rede é só `fetch_json`.
//
// Dados: Open-Meteo.com (CC BY 4.0, https://open-meteo.com). A ideia de mostrar temperatura, ícone e
// aviso de chuva vem do BrimDeck (Apache-2.0); o código aqui é próprio, nenhum trecho foi copiado.

use std::sync::{LazyLock, Mutex, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::tasks::model::{days_from_civil, now_utc_ms};

/// A previsão vale 30 min: entre uma leitura e outra responde o cache.
const CACHE_MS: i64 = 30 * 60_000;
/// A dica de chuva só aparece se a chuva começa dentro desta janela.
const RAIN_WINDOW_MIN: i64 = 60;
/// Chuva que conta: a partir de 0,1 mm no intervalo.
const RAIN_MM: f64 = 0.1;
const MAX_BODY: usize = 256 * 1024;
pub const CLIMA_CHANGED_EVENT: &str = "clima-changed";

fn emit_changed(app: &AppHandle) {
    let _ = app.emit_to(crate::island::WINDOW_LABEL, CLIMA_CHANGED_EVENT, ());
    let _ = app.emit_to(crate::HUB_LABEL, CLIMA_CHANGED_EVENT, ());
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct City {
    pub name: String,
    /// Estado ou região e país, para distinguir cidades de mesmo nome.
    pub region: String,
    pub latitude: f64,
    pub longitude: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub city: Option<City>,
    /// "c" (padrão) ou "f".
    pub unit: String,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            city: None,
            unit: "c".into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Weather {
    pub city: String,
    pub unit: String,
    pub temperature: i64,
    pub code: i64,
    pub is_day: bool,
    pub label: &'static str,
    /// Chave do ícone: "sol", "lua", "parcial", "nublado", "neblina", "garoa", "chuva", "neve", "tempestade".
    pub icon: &'static str,
    /// Quando a chuva começa (instante em ms), se a previsão diz que vem nos próximos 60 min.
    pub rain_at_ms: Option<i64>,
    pub fetched_ms: i64,
    /// Próximos dias (hoje primeiro), da previsão diária.
    pub days: Vec<Day>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Day {
    /// `aaaa-mm-dd`, data local da cidade.
    pub date: String,
    pub max: i64,
    pub min: i64,
    pub label: &'static str,
    pub icon: &'static str,
    /// Chance de chuva em %, se a previsão informar.
    pub rain_pct: Option<i64>,
}

// ── Parte pura ────────────────────────────────────────────────────────────────

/// `aaaa-mm-ddThh:mm` (hora local da cidade) em minutos desde 1970, como se fosse UTC: serve para
/// comparar horários da mesma resposta entre si.
pub fn local_minutes(text: &str) -> Option<i64> {
    let b = text.as_bytes();
    if b.len() < 16 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' {
        return None;
    }
    let y: i64 = text[0..4].parse().ok()?;
    let m: i64 = text[5..7].parse().ok()?;
    let d: i64 = text[8..10].parse().ok()?;
    let hh: i64 = text[11..13].parse().ok()?;
    let mm: i64 = text[14..16].parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) || hh > 23 || mm > 59 {
        return None;
    }
    Some(days_from_civil(y, m, d) * 1440 + hh * 60 + mm)
}

/// Em quantos minutos a chuva começa. `slots` são (início do intervalo em minutos locais, mm no
/// intervalo), `width` a duração de cada um (15 ou 60 min). `Some(0)` = chovendo agora; `None` = não
/// vem chuva dentro de 60 min.
pub fn rain_in_minutes(now_min: i64, slots: &[(i64, f64)], width: i64) -> Option<i64> {
    slots
        .iter()
        .filter(|(start, mm)| *mm >= RAIN_MM && start + width > now_min)
        .map(|(start, _)| (start - now_min).max(0))
        .min()
        .filter(|m| *m <= RAIN_WINDOW_MIN)
}

/// Código do tempo (WMO) em texto e ícone.
pub fn describe(code: i64, is_day: bool) -> (&'static str, &'static str) {
    match code {
        0 => (
            if is_day { "Céu limpo" } else { "Noite limpa" },
            if is_day { "sol" } else { "lua" },
        ),
        1 | 2 => ("Parcialmente nublado", "parcial"),
        3 => ("Nublado", "nublado"),
        45 | 48 => ("Neblina", "neblina"),
        51 | 53 | 55 | 56 | 57 => ("Garoa", "garoa"),
        61 | 63 | 65 | 66 | 67 | 80 | 81 | 82 => ("Chuva", "chuva"),
        71 | 73 | 75 | 77 | 85 | 86 => ("Neve", "neve"),
        95 | 96 | 99 => ("Tempestade", "tempestade"),
        _ => ("Tempo instável", "nublado"),
    }
}

/// A resposta da busca de cidades.
pub fn parse_cities(body: &Value) -> Vec<City> {
    body["results"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|r| {
                    let name = r["name"].as_str()?.trim();
                    let (lat, lon) = (r["latitude"].as_f64()?, r["longitude"].as_f64()?);
                    if name.is_empty() || !valid_coords(lat, lon) {
                        return None;
                    }
                    let region = [r["admin1"].as_str(), r["country"].as_str()]
                        .into_iter()
                        .flatten()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join(", ");
                    Some(City {
                        name: name.to_string(),
                        region,
                        latitude: lat,
                        longitude: lon,
                    })
                })
                .take(8)
                .collect()
        })
        .unwrap_or_default()
}

fn valid_coords(lat: f64, lon: f64) -> bool {
    lat.is_finite()
        && lon.is_finite()
        && (-90.0..=90.0).contains(&lat)
        && (-180.0..=180.0).contains(&lon)
}

/// A previsão diária (até 7 dias); linhas incompletas são descartadas.
pub fn parse_days(body: &Value) -> Vec<Day> {
    let daily = &body["daily"];
    let Some(dates) = daily["time"].as_array() else {
        return Vec::new();
    };
    let at = |key: &str, i: usize| daily[key].as_array().and_then(|a| a.get(i)).cloned();
    dates
        .iter()
        .enumerate()
        .take(7)
        .filter_map(|(i, date)| {
            let date = date.as_str()?;
            if date.len() != 10 {
                return None;
            }
            let max = at("temperature_2m_max", i)?.as_f64()?;
            let min = at("temperature_2m_min", i)?.as_f64()?;
            let code = at("weather_code", i)?.as_i64()?;
            let (label, icon) = describe(code, true);
            Some(Day {
                date: date.to_string(),
                max: max.round() as i64,
                min: min.round() as i64,
                label,
                icon,
                rain_pct: at("precipitation_probability_max", i)
                    .and_then(|v| v.as_f64())
                    .map(|v| v.round() as i64),
            })
        })
        .collect()
}

/// A resposta da previsão.
pub fn parse_forecast(city: &City, unit: &str, body: &Value, now_ms: i64) -> Option<Weather> {
    let current = &body["current"];
    let temp = current["temperature_2m"].as_f64()?;
    let code = current["weather_code"].as_i64()?;
    let is_day = current["is_day"].as_i64().unwrap_or(1) == 1;
    let now_min = local_minutes(current["time"].as_str()?)?;
    let slots = |key: &str, value: &str| -> Vec<(i64, f64)> {
        let times = body[key]["time"].as_array();
        let values = body[key][value].as_array();
        match (times, values) {
            (Some(t), Some(v)) => t
                .iter()
                .zip(v)
                .filter_map(|(t, v)| Some((local_minutes(t.as_str()?)?, v.as_f64()?)))
                .collect(),
            _ => Vec::new(),
        }
    };
    let quarter = slots("minutely_15", "precipitation");
    let rain_min = if quarter.is_empty() {
        rain_in_minutes(now_min, &slots("hourly", "precipitation"), 60)
    } else {
        rain_in_minutes(now_min, &quarter, 15)
    };
    let (label, icon) = describe(code, is_day);
    Some(Weather {
        city: city.name.clone(),
        unit: unit.to_string(),
        temperature: temp.round() as i64,
        code,
        is_day,
        label,
        icon,
        rain_at_ms: rain_min.map(|m| now_ms + m * 60_000),
        fetched_ms: now_ms,
        days: parse_days(body),
    })
}

fn forecast_url(city: &City, unit: &str) -> String {
    let unit = if unit == "f" { "fahrenheit" } else { "celsius" };
    format!(
        "https://api.open-meteo.com/v1/forecast?latitude={:.4}&longitude={:.4}&current=temperature_2m,weather_code,is_day&minutely_15=precipitation&hourly=precipitation&forecast_hours=3&forecast_minutely_15=8&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=7&temperature_unit={unit}&timezone=auto",
        city.latitude, city.longitude
    )
}

fn search_url(query: &str) -> Option<String> {
    let mut url = reqwest::Url::parse("https://geocoding-api.open-meteo.com/v1/search").ok()?;
    url.query_pairs_mut()
        .append_pair("name", query)
        .append_pair("count", "8")
        .append_pair("language", "pt")
        .append_pair("format", "json");
    Some(url.to_string())
}

// ── Estado e rede ─────────────────────────────────────────────────────────────

fn config_path() -> std::path::PathBuf {
    crate::platform::config_dir().join("clima.json")
}

fn load() -> Config {
    std::fs::read_to_string(config_path())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save(config: &Config) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(config)
        .map_err(|_| "Não foi possível salvar o clima.".to_string())?;
    crate::tasks::store::write_atomic(&config_path(), &bytes)
        .map_err(|_| "Não foi possível salvar o clima.".to_string())
}

static CACHE: LazyLock<Mutex<Option<Weather>>> = LazyLock::new(|| Mutex::new(None));

fn cache() -> std::sync::MutexGuard<'static, Option<Weather>> {
    CACHE.lock().unwrap_or_else(PoisonError::into_inner)
}

async fn fetch_json(url: &str) -> Result<Value, String> {
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .user_agent("Lumen")
        .build()
        .map_err(|_| "Sem conexão.".to_string())?;
    let mut response = http
        .get(url)
        .send()
        .await
        .map_err(|_| "Sem conexão com o Open-Meteo.".to_string())?;
    if !response.status().is_success() {
        return Err("O Open-Meteo não respondeu agora.".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Sem conexão com o Open-Meteo.".to_string())?
    {
        if body.len() + chunk.len() > MAX_BODY {
            return Err("Resposta grande demais.".into());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| "Resposta inesperada do Open-Meteo.".to_string())
}

/// O que está configurado, sem rede.
#[tauri::command]
pub fn clima_estado(window: WebviewWindow) -> Result<Config, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    Ok(load())
}

/// A busca da página Clima: as cidades que combinam com o que o dono digitou.
#[tauri::command]
pub async fn clima_buscar(window: WebviewWindow, query: String) -> Result<Vec<City>, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    let query = query.trim();
    if query.chars().count() < 2 || query.chars().count() > 80 {
        return Ok(Vec::new());
    }
    let url = search_url(query).ok_or("Busca inválida.")?;
    Ok(parse_cities(&fetch_json(&url).await?))
}

/// O clique numa cidade da lista: liga o clima.
#[tauri::command]
pub fn clima_escolher(
    window: WebviewWindow,
    city: City,
    unit: Option<String>,
) -> Result<Config, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    if !valid_coords(city.latitude, city.longitude)
        || city.name.trim().is_empty()
        || city.name.len() > 120
        || city.region.len() > 160
    {
        return Err("Cidade inválida.".into());
    }
    let mut config = load();
    config.city = Some(city);
    if let Some(unit) = unit {
        config.unit = if unit == "f" { "f".into() } else { "c".into() };
    }
    save(&config)?;
    *cache() = None;
    emit_changed(window.app_handle());
    Ok(config)
}

/// °C ou °F, sem trocar a cidade.
#[tauri::command]
pub fn clima_unidade(window: WebviewWindow, unit: String) -> Result<Config, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    let mut config = load();
    config.unit = if unit == "f" { "f".into() } else { "c".into() };
    save(&config)?;
    *cache() = None;
    emit_changed(window.app_handle());
    Ok(config)
}

/// Desliga o clima: esquece a cidade e o cache.
#[tauri::command]
pub fn clima_desligar(window: WebviewWindow) -> Result<Config, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    let config = Config::default();
    save(&config)?;
    *cache() = None;
    emit_changed(window.app_handle());
    Ok(config)
}

/// A previsão da cidade escolhida (cache de 30 min). `None` sem cidade: nenhuma rede.
#[tauri::command]
pub async fn clima_ler(window: WebviewWindow) -> Result<Option<Weather>, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    let config = load();
    let Some(city) = config.city.clone() else {
        return Ok(None);
    };
    let now = now_utc_ms();
    if let Some(hit) = cache()
        .as_ref()
        .filter(|w| w.city == city.name && w.unit == config.unit && now - w.fetched_ms < CACHE_MS)
    {
        return Ok(Some(hit.clone()));
    }
    let body = fetch_json(&forecast_url(&city, &config.unit)).await;
    match body
        .ok()
        .and_then(|b| parse_forecast(&city, &config.unit, &b, now))
    {
        Some(weather) => {
            *cache() = Some(weather.clone());
            Ok(Some(weather))
        }
        // Sem rede: a última leitura da mesma cidade ainda serve, senão o erro aparece.
        None => cache()
            .clone()
            .filter(|w| w.city == city.name && w.unit == config.unit)
            .map(Some)
            .ok_or_else(|| "Sem previsão agora.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn city() -> City {
        City {
            name: "Cidade Sintética".into(),
            region: "Região, País".into(),
            latitude: -10.0,
            longitude: -50.0,
        }
    }

    #[test]
    fn local_minutes_orders_times_of_one_answer() {
        let a = local_minutes("2026-12-08T14:15").unwrap();
        assert_eq!(local_minutes("2026-12-08T14:45").unwrap() - a, 30);
        assert_eq!(
            local_minutes("2026-12-09T00:00").unwrap() - local_minutes("2026-12-08T23:45").unwrap(),
            15
        );
        assert!(local_minutes("amanhã").is_none() && local_minutes("2026-13-01T10:00").is_none());
    }

    #[test]
    fn rain_hint_picks_the_first_wet_slot_inside_the_hour() {
        let now = local_minutes("2026-12-08T14:10").unwrap();
        let slot = |t: &str, mm: f64| (local_minutes(t).unwrap(), mm);
        let dry = [
            slot("2026-12-08T14:00", 0.0),
            slot("2026-12-08T14:15", 0.0),
            slot("2026-12-08T14:30", 0.0),
        ];
        assert_eq!(rain_in_minutes(now, &dry, 15), None);
        let coming = [
            slot("2026-12-08T14:00", 0.0),
            slot("2026-12-08T14:15", 0.0),
            slot("2026-12-08T14:30", 0.4),
            slot("2026-12-08T14:45", 1.0),
        ];
        assert_eq!(rain_in_minutes(now, &coming, 15), Some(20));
        // O intervalo em curso com chuva: chovendo agora.
        let raining = [slot("2026-12-08T14:00", 0.3)];
        assert_eq!(rain_in_minutes(now, &raining, 15), Some(0));
        let raining_now = [slot("2026-12-08T14:00", 0.3), slot("2026-12-08T14:15", 0.0)];
        assert_eq!(
            rain_in_minutes(local_minutes("2026-12-08T14:05").unwrap(), &raining_now, 15),
            Some(0)
        );
        // Chuva depois da janela de 60 min não vira dica.
        let late = [slot("2026-12-08T15:30", 2.0)];
        assert_eq!(rain_in_minutes(now, &late, 15), None);
        assert_eq!(
            rain_in_minutes(now, &[slot("2026-12-08T15:00", 2.0)], 60),
            Some(50)
        );
    }

    #[test]
    fn weather_codes_have_a_text_and_an_icon() {
        assert_eq!(describe(0, true), ("Céu limpo", "sol"));
        assert_eq!(describe(0, false), ("Noite limpa", "lua"));
        assert_eq!(describe(63, true).1, "chuva");
        assert_eq!(describe(95, true).1, "tempestade");
        assert_eq!(describe(1234, true).1, "nublado");
    }

    #[test]
    fn geocoding_answers_become_a_short_list_and_bad_rows_are_dropped() {
        let body = json!({"results":[
            {"name":"Cidade Sintética","admin1":"Estado","country":"País","latitude":-10.5,"longitude":-50.25},
            {"name":"","latitude":1.0,"longitude":2.0},
            {"name":"Fora","latitude":123.0,"longitude":2.0},
            {"name":"Só nome","latitude":3.0,"longitude":4.0}
        ]});
        let list = parse_cities(&body);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].region, "Estado, País");
        assert_eq!(list[1].region, "");
        assert!(parse_cities(&json!({})).is_empty());
    }

    #[test]
    fn forecast_gives_temperature_icon_and_a_rain_instant() {
        let body = json!({
            "current":{"time":"2026-12-08T14:10","temperature_2m":23.6,"weather_code":3,"is_day":1},
            "minutely_15":{"time":["2026-12-08T14:00","2026-12-08T14:15","2026-12-08T14:30"],"precipitation":[0.0,0.0,0.5]}
        });
        let w = parse_forecast(&city(), "c", &body, 1_000_000).unwrap();
        assert_eq!((w.temperature, w.icon, w.label), (24, "nublado", "Nublado"));
        assert_eq!(w.rain_at_ms, Some(1_000_000 + 20 * 60_000));
        // Sem o bloco de 15 min, a previsão por hora faz a vez.
        let hourly = json!({
            "current":{"time":"2026-12-08T14:10","temperature_2m":20.0,"weather_code":0,"is_day":1},
            "hourly":{"time":["2026-12-08T14:00","2026-12-08T15:00"],"precipitation":[0.0,1.2]}
        });
        assert_eq!(
            parse_forecast(&city(), "c", &hourly, 0).unwrap().rain_at_ms,
            Some(50 * 60_000)
        );
        assert!(parse_forecast(&city(), "c", &json!({"current":{}}), 0).is_none());
        // Previsão diária: dias completos entram, linha sem temperatura cai.
        let daily = json!({
            "current":{"time":"2026-12-08T14:10","temperature_2m":20.0,"weather_code":0,"is_day":1},
            "daily":{"time":["2026-12-08","2026-12-09"],"weather_code":[63,0],
                "temperature_2m_max":[28.4,31.0],"temperature_2m_min":[19.6,null],
                "precipitation_probability_max":[80,10]}
        });
        let days = parse_forecast(&city(), "c", &daily, 0).unwrap().days;
        assert_eq!(days.len(), 1);
        assert_eq!(
            (days[0].max, days[0].min, days[0].icon, days[0].rain_pct),
            (28, 20, "chuva", Some(80))
        );
    }

    #[test]
    fn urls_carry_only_the_chosen_place_and_unit() {
        let url = forecast_url(&city(), "f");
        assert!(url.starts_with(
            "https://api.open-meteo.com/v1/forecast?latitude=-10.0000&longitude=-50.0000"
        ));
        assert!(url.contains("temperature_unit=fahrenheit"));
        assert!(search_url("São Paulo")
            .unwrap()
            .starts_with("https://geocoding-api.open-meteo.com/v1/search?name="));
    }

    #[test]
    fn mutation_commands_invalidate_and_emit_clima_changed() {
        assert_eq!(CLIMA_CHANGED_EVENT, "clima-changed");
        let prod = include_str!("clima.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(prod.contains("app.emit_to(crate::island::WINDOW_LABEL, CLIMA_CHANGED_EVENT, ())"));
        assert_eq!(
            prod.matches("emit_changed(window.app_handle());").count(),
            3
        );
    }
}
