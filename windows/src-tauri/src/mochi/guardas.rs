//! Guardas do laço de ferramentas (J9.7 e J9.8, L-LE1): o que o chat do Lumen e as rotinas têm em
//! comum para não girar em falso. Tudo aqui é puro (sem Tauri, sem log); a spec está em
//! `docs/superpowers/specs/2026-12-05-j9b-rotinas-guardas.md`.
//!
//! - reparo **só do trivial** dos argumentos, antes do schema;
//! - a mesma ferramenta com os mesmos argumentos não executa duas vezes no mesmo turno;
//! - parar depois de 5 resultados iguais seguidos e no teto de rodadas;
//! - prazo total por turno, que não conta a espera pelo clique do dono;
//! - o relato final, montado sem modelo, para que a resposta sempre exista.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Map, Number, Value};

/// Resultados iguais seguidos que encerram o laço.
pub const MAX_IGUAIS: usize = 5;
/// Rodadas por ativação de rotina.
pub const MAX_RODADAS_ROTINA: usize = 30;
/// Prazo total por turno (tempo ativo; a espera pelo clique não conta).
pub const PRAZO_TURNO: Duration = Duration::from_secs(120);

// ── Reparo do trivial ─────────────────────────────────────────────────────────

/// Conserta só o que não muda o sentido: "20", " 20 " e "20%" viram número onde o schema pede
/// `integer` ou `number`, e os espaços das pontas dos textos saem. Argumento ausente continua
/// ausente (o schema o recusa) e texto que não é só um número não é mexido.
#[allow(dead_code)]
pub fn reparar_argumentos(schema: &Value, args: &Value) -> Value {
    reparar_no(schema, args, false)
}

/// Como `reparar_argumentos`, mas preserva espaços nas pontas e quebras de linha do campo `texto`
/// de `agir_na_tela` (necessários para `modo: "acrescentar"`).
pub fn reparar_argumentos_de(ferramenta: &str, schema: &Value, args: &Value) -> Value {
    reparar_no(schema, args, ferramenta == "agir_na_tela")
}

fn reparar_no(schema: &Value, valor: &Value, preservar_texto: bool) -> Value {
    match valor {
        Value::String(s) => {
            let t = s.trim();
            match schema.get("type").and_then(Value::as_str) {
                Some("integer") => {
                    numero_trivial(t, false).unwrap_or_else(|| Value::String(t.to_string()))
                }
                Some("number") => {
                    numero_trivial(t, true).unwrap_or_else(|| Value::String(t.to_string()))
                }
                Some("string") => Value::String(t.to_string()),
                _ => valor.clone(),
            }
        }
        Value::Object(mapa) => {
            let props = schema.get("properties").and_then(Value::as_object);
            let mut novo = Map::new();
            for (chave, v) in mapa {
                let reparado = if preservar_texto && chave == "texto" && v.is_string() {
                    v.clone()
                } else {
                    match props.and_then(|p| p.get(chave)) {
                        Some(sub) => reparar_no(sub, v, preservar_texto),
                        None => v.clone(),
                    }
                };
                novo.insert(chave.clone(), reparado);
            }
            Value::Object(novo)
        }
        Value::Array(itens) => match schema.get("items") {
            Some(sub) => Value::Array(
                itens
                    .iter()
                    .map(|v| reparar_no(sub, v, preservar_texto))
                    .collect(),
            ),
            None => valor.clone(),
        },
        outro => outro.clone(),
    }
}

/// "20" ou "20%" (e "-5", e "2.5" quando decimal é aceito). Nada além: "vinte" e "2,5" ficam.
fn numero_trivial(texto: &str, decimal: bool) -> Option<Value> {
    let sem_percentual = texto.strip_suffix('%').map_or(texto, str::trim_end);
    let corpo = sem_percentual.strip_prefix('-').unwrap_or(sem_percentual);
    if corpo.is_empty() || !corpo.bytes().all(|b| b.is_ascii_digit()) {
        if decimal {
            let partes: Vec<&str> = corpo.split('.').collect();
            let ok = partes.len() == 2
                && partes
                    .iter()
                    .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
            if ok {
                return sem_percentual
                    .parse::<f64>()
                    .ok()
                    .and_then(Number::from_f64)
                    .map(Value::Number);
            }
        }
        return None;
    }
    sem_percentual
        .parse::<i64>()
        .ok()
        .map(|n| Value::Number(n.into()))
}

// ── Chamada repetida e resultados iguais ──────────────────────────────────────

/// JSON com as chaves em ordem, para comparar argumentos sem depender da ordem em que vieram.
pub fn canonico(valor: &Value) -> String {
    match valor {
        Value::Object(mapa) => {
            let mut chaves: Vec<&String> = mapa.keys().collect();
            chaves.sort();
            let partes: Vec<String> = chaves
                .into_iter()
                .map(|k| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(k).unwrap_or_default(),
                        canonico(&mapa[k])
                    )
                })
                .collect();
            format!("{{{}}}", partes.join(","))
        }
        Value::Array(itens) => format!(
            "[{}]",
            itens.iter().map(canonico).collect::<Vec<_>>().join(",")
        ),
        outro => serde_json::to_string(outro).unwrap_or_default(),
    }
}

pub fn chave_chamada(ferramenta: &str, args: &Value) -> String {
    format!("{ferramenta}|{}", canonico(args))
}

/// Por que o laço parou por conta própria.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Parada {
    /// Cinco resultados iguais seguidos.
    Iguais,
    /// Passou do teto de rodadas.
    #[allow(dead_code)]
    Rodadas,
    /// Acabou o prazo do turno.
    Prazo,
}

#[derive(Debug, Default)]
pub struct Guardas {
    vistos: HashMap<String, String>,
    ultimo: Option<String>,
    iguais: usize,
    #[allow(dead_code)]
    rodadas: usize,
}

impl Guardas {
    pub fn novo() -> Self {
        Self::default()
    }

    /// O resumo do resultado da primeira vez que esta chamada executou neste turno.
    pub fn resultado_anterior(&self, chave: &str) -> Option<&str> {
        self.vistos.get(chave).map(String::as_str)
    }

    pub fn lembrar(&mut self, chave: String, resumo: String) {
        self.vistos.entry(chave).or_insert(resumo);
    }

    /// Ferramentas que mudam o estado da tela/janelas (`apps`, `agir_na_tela`) liberam novas
    /// leituras de `ler_tela` e `janelas` no mesmo turno para não devolver estado obsoleto.
    pub fn apos_execucao(&mut self, ferramenta: &str) {
        if matches!(ferramenta, "apps" | "agir_na_tela") {
            self.vistos.retain(|chave, _| {
                !["ler_tela", "janelas"]
                    .iter()
                    .any(|f| chave.starts_with(f) && chave.as_bytes().get(f.len()) == Some(&b'|'))
            });
        }
    }

    /// Conta uma observação devolvida ao modelo. `Some(Iguais)` na quinta igual seguida.
    pub fn observar(&mut self, resultado: &str) -> Option<Parada> {
        if self.ultimo.as_deref() == Some(resultado) {
            self.iguais += 1;
        } else {
            self.ultimo = Some(resultado.to_string());
            self.iguais = 1;
        }
        (self.iguais >= MAX_IGUAIS).then_some(Parada::Iguais)
    }

    /// Conta uma rodada. `Some(Rodadas)` quando passa do teto.
    #[allow(dead_code)]
    pub fn nova_rodada(&mut self, teto: usize) -> Option<Parada> {
        self.rodadas += 1;
        (self.rodadas > teto).then_some(Parada::Rodadas)
    }
}

/// O que o modelo lê no lugar da segunda execução: o texto do resultado, sem as tags e sem `<`.
pub fn resumo_resultado(xml: &str) -> String {
    let miolo = xml
        .split_once('>')
        .map(|(_, resto)| resto)
        .and_then(|resto| resto.rsplit_once("</mochi_tool_result"))
        .map_or(xml, |(dentro, _)| dentro);
    let limpo: String = miolo.replace(['<', '>'], " ");
    limpo.chars().take(300).collect()
}

// ── Prazo ─────────────────────────────────────────────────────────────────────

#[derive(Debug)]
struct EstadoPrazo {
    inicio: Instant,
    pausado_desde: Option<Instant>,
    pausado: Duration,
}

/// O prazo do turno. Pausa enquanto o dono decide um clique (o pedido tem prazo próprio).
#[derive(Debug)]
pub struct Prazo {
    total: Duration,
    estado: Mutex<EstadoPrazo>,
}

impl Prazo {
    pub fn novo(total: Duration) -> Self {
        Self {
            total,
            estado: Mutex::new(EstadoPrazo {
                inicio: Instant::now(),
                pausado_desde: None,
                pausado: Duration::ZERO,
            }),
        }
    }

    pub fn pausar(&self) {
        let mut e = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        if e.pausado_desde.is_none() {
            e.pausado_desde = Some(Instant::now());
        }
    }

    pub fn retomar(&self) {
        let mut e = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(desde) = e.pausado_desde.take() {
            e.pausado += desde.elapsed();
        }
    }

    pub fn restante(&self) -> Duration {
        let e = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let parado = e.pausado + e.pausado_desde.map_or(Duration::ZERO, |d| d.elapsed());
        let ativo = e.inicio.elapsed().saturating_sub(parado);
        self.total.saturating_sub(ativo)
    }

    pub fn estourou(&self) -> bool {
        self.restante().is_zero()
    }
}

/// Pausa o prazo enquanto o dono decide um clique e o retoma quando a ferramenta começa.
pub(crate) struct PrazoObserver<'a> {
    pub inner: &'a dyn super::RunProgressObserver,
    pub prazo: &'a Prazo,
}

impl super::RunProgressObserver for PrazoObserver<'_> {
    fn on_awaiting_click(&self, tool_id: &str) {
        self.prazo.pausar();
        self.inner.on_awaiting_click(tool_id);
    }

    fn on_executing(&self, tool_id: &str) {
        self.prazo.retomar();
        self.inner.on_executing(tool_id);
    }
}

// ── O relato final ────────────────────────────────────────────────────────────

/// Uma ferramenta que o turno chegou a rodar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Feito {
    pub ferramenta: String,
    pub ok: bool,
}

fn unicos(feitos: &[Feito], ok: bool) -> Vec<&str> {
    let mut vistos: Vec<&str> = Vec::new();
    for f in feitos.iter().filter(|f| f.ok == ok) {
        if !vistos.contains(&f.ferramenta.as_str()) {
            vistos.push(&f.ferramenta);
        }
    }
    vistos
}

/// A resposta final de um turno que parou sozinho. Não usa modelo: sempre existe.
pub fn relato_parada(parada: Parada, feitos: &[Feito]) -> String {
    let mut texto = match parada {
        Parada::Prazo => format!(
            "Não deu tempo: o limite de {} s por pedido acabou.",
            PRAZO_TURNO.as_secs()
        ),
        Parada::Iguais => format!("Parei: a mesma resposta voltou {MAX_IGUAIS} vezes seguidas."),
        Parada::Rodadas => format!("Parei: cheguei ao teto de {MAX_RODADAS_ROTINA} rodadas."),
    };
    let certos = unicos(feitos, true);
    let falhas = unicos(feitos, false);
    if certos.is_empty() {
        texto.push_str(" Nada foi concluído.");
    } else {
        texto.push_str(&format!(" Feito: {}.", certos.join(", ")));
    }
    if !falhas.is_empty() {
        texto.push_str(&format!(" Falhou: {}.", falhas.join(", ")));
    }
    texto.push_str(" Faltou: o restante do pedido.");
    texto
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn schema() -> Value {
        json!({
            "type": "object",
            "properties": {
                "nivel": {"type": "integer", "minimum": 0, "maximum": 100},
                "ganho": {"type": "number"},
                "nome": {"type": "string"},
                "modo": {"type": "string", "enum": ["a", "b"]},
                "lista": {"type": "array", "items": {"type": "integer"}}
            },
            "required": ["nivel"],
            "additionalProperties": false
        })
    }

    #[test]
    fn twenty_percent_becomes_twenty_where_the_schema_wants_a_number() {
        for texto in ["20", " 20 ", "20%", "20 %", "\t20%\n"] {
            let r = reparar_argumentos(&schema(), &json!({ "nivel": texto }));
            assert_eq!(r, json!({ "nivel": 20 }), "{texto:?}");
        }
        assert_eq!(
            reparar_argumentos(&schema(), &json!({ "nivel": "-5" })),
            json!({ "nivel": -5 })
        );
        assert_eq!(
            reparar_argumentos(&schema(), &json!({ "ganho": "2.5" })),
            json!({ "ganho": 2.5 })
        );
        assert_eq!(
            reparar_argumentos(&schema(), &json!({ "lista": ["1", "2%"] })),
            json!({ "lista": [1, 2] })
        );
    }

    #[test]
    fn only_the_trivial_is_repaired() {
        // Não é só um número: fica como veio (o schema recusa).
        for texto in [
            "vinte",
            "20 por cento",
            "2,5",
            "20%%",
            "",
            "%",
            "1e3",
            "2.5",
        ] {
            let r = reparar_argumentos(&schema(), &json!({ "nivel": texto }));
            assert_eq!(r["nivel"], json!(texto.trim()), "{texto:?}");
        }
        // Texto onde o schema pede texto só perde os espaços das pontas; o enum não é adivinhado.
        assert_eq!(
            reparar_argumentos(&schema(), &json!({ "nome": "  Ana  ", "modo": " a " })),
            json!({ "nome": "Ana", "modo": "a" })
        );
        // Número em texto onde o schema pede texto não vira número.
        assert_eq!(
            reparar_argumentos(&schema(), &json!({ "nome": "20%" })),
            json!({ "nome": "20%" })
        );
        // Chave fora do schema não é tocada.
        assert_eq!(
            reparar_argumentos(&schema(), &json!({ "extra": " 5 " })),
            json!({ "extra": " 5 " })
        );
    }

    #[test]
    fn a_missing_argument_stays_missing() {
        assert_eq!(reparar_argumentos(&schema(), &json!({})), json!({}));
        assert_eq!(
            reparar_argumentos(&schema(), &json!({ "nome": "x" })),
            json!({ "nome": "x" })
        );
    }

    #[test]
    fn the_same_call_has_the_same_key_whatever_the_key_order() {
        let a = chave_chamada(
            "volume",
            &json!({ "nivel": 20, "modo": "x", "fundo": { "b": 1, "a": 2 } }),
        );
        let b = chave_chamada(
            "volume",
            &json!({ "fundo": { "a": 2, "b": 1 }, "modo": "x", "nivel": 20 }),
        );
        assert_eq!(a, b);
        assert_ne!(
            a,
            chave_chamada(
                "volume",
                &json!({ "nivel": 21, "modo": "x", "fundo": { "b": 1, "a": 2 } })
            )
        );
        assert_ne!(
            a,
            chave_chamada(
                "brilho",
                &json!({ "nivel": 20, "modo": "x", "fundo": { "b": 1, "a": 2 } })
            )
        );
    }

    #[test]
    fn the_fifth_equal_result_in_a_row_stops_and_a_different_one_resets() {
        let mut g = Guardas::novo();
        for _ in 0..4 {
            assert_eq!(g.observar("igual"), None);
        }
        assert_eq!(g.observar("outro"), None);
        for _ in 0..4 {
            assert_eq!(g.observar("igual"), None);
        }
        assert_eq!(g.observar("igual"), Some(Parada::Iguais));
    }

    #[test]
    fn thirty_rounds_are_allowed_and_the_thirty_first_stops() {
        let mut g = Guardas::novo();
        for _ in 0..MAX_RODADAS_ROTINA {
            assert_eq!(g.nova_rodada(MAX_RODADAS_ROTINA), None);
        }
        assert_eq!(g.nova_rodada(MAX_RODADAS_ROTINA), Some(Parada::Rodadas));
    }

    #[test]
    fn the_first_result_of_a_call_is_the_one_remembered() {
        let mut g = Guardas::novo();
        g.lembrar("a|{}".into(), "primeiro".into());
        g.lembrar("a|{}".into(), "segundo".into());
        assert_eq!(g.resultado_anterior("a|{}"), Some("primeiro"));
        assert_eq!(g.resultado_anterior("b|{}"), None);
    }

    #[test]
    fn apps_and_agir_na_tela_invalidate_previous_screen_and_window_reads() {
        let mut g = Guardas::novo();
        let k_tela = chave_chamada("ler_tela", &json!({"acao": "janelas"}));
        let k_jan = chave_chamada("janelas", &json!({"acao": "listar"}));
        let k_outro = chave_chamada("volume", &json!({"nivel": 50}));
        g.lembrar(k_tela.clone(), "antes".into());
        g.lembrar(k_jan.clone(), "antes".into());
        g.lembrar(k_outro.clone(), "ok".into());

        // Ferramenta que não muda a tela mantém o cache de leitura.
        g.apos_execucao("volume");
        assert_eq!(g.resultado_anterior(&k_tela), Some("antes"));
        assert_eq!(g.resultado_anterior(&k_jan), Some("antes"));

        // `apps` libera re-leitura de tela e janelas, sem esquecer outras ferramentas.
        g.apos_execucao("apps");
        assert_eq!(g.resultado_anterior(&k_tela), None);
        assert_eq!(g.resultado_anterior(&k_jan), None);
        assert_eq!(g.resultado_anterior(&k_outro), Some("ok"));

        // O mesmo vale depois de `agir_na_tela`.
        g.lembrar(k_tela.clone(), "depois_apps".into());
        g.apos_execucao("agir_na_tela");
        assert_eq!(g.resultado_anterior(&k_tela), None);
    }

    #[test]
    fn agir_na_tela_preserves_whitespace_and_newlines_in_texto() {
        let s = json!({
            "type": "object",
            "properties": {
                "app": { "type": "string" },
                "passos": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "acao": { "type": "string" },
                            "texto": { "type": "string" },
                            "modo": { "type": "string" }
                        }
                    }
                }
            }
        });
        let args = json!({
            "app": "  Notepad  ",
            "passos": [{
                "acao": " digitar ",
                "texto": "\n  segunda linha \n",
                "modo": " acrescentar "
            }]
        });
        let reparado = reparar_argumentos_de("agir_na_tela", &s, &args);
        assert_eq!(reparado["app"], "Notepad");
        assert_eq!(reparado["passos"][0]["acao"], "digitar");
        assert_eq!(reparado["passos"][0]["modo"], "acrescentar");
        assert_eq!(reparado["passos"][0]["texto"], "\n  segunda linha \n");
    }

    #[test]
    fn the_summary_for_the_model_has_no_tags() {
        let xml = "<mochi_tool_result tool=\"x\" ok=\"true\">{\"a\":\"<mochi_tool_call>\"}</mochi_tool_result>";
        let r = resumo_resultado(xml);
        assert!(!r.contains('<') && !r.contains('>'), "{r}");
        assert!(r.contains("\"a\""));
    }

    #[test]
    fn the_deadline_does_not_run_while_waiting_for_a_click() {
        let prazo = Prazo::novo(Duration::from_millis(120));
        prazo.pausar();
        std::thread::sleep(Duration::from_millis(200));
        assert!(!prazo.estourou(), "parado esperando o clique");
        prazo.retomar();
        assert!(prazo.restante() > Duration::from_millis(60));
        std::thread::sleep(Duration::from_millis(150));
        assert!(prazo.estourou());
    }

    #[test]
    fn the_final_report_says_what_was_done_and_what_is_missing() {
        let feitos = vec![
            Feito {
                ferramenta: "apps".into(),
                ok: true,
            },
            Feito {
                ferramenta: "apps".into(),
                ok: true,
            },
            Feito {
                ferramenta: "janelas".into(),
                ok: false,
            },
        ];
        let r = relato_parada(Parada::Prazo, &feitos);
        assert!(r.contains("Não deu tempo"), "{r}");
        assert!(r.contains("Feito: apps."), "{r}");
        assert!(r.contains("Falhou: janelas."), "{r}");
        assert!(r.contains("Faltou: o restante do pedido."), "{r}");
        assert!(relato_parada(Parada::Iguais, &[]).contains("Nada foi concluído."));
        assert!(relato_parada(Parada::Rodadas, &[]).contains("30 rodadas"));
    }
}
