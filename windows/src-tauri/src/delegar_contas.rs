//! J11.8: a margem das contas agy pela cota do OpenUsage, para o cartão do `delegar_codigo`. O roteador
//! (`OpenUsage.QuotaRouter.exe suggest`) diz qual das contas tem mais margem; o Lumen só lê a resposta
//! dele (stdout em JSON). Nada de token, `accounts.dat`, `router.json` ou pasta do T3 é lido, e nada é
//! gravado.
//!
//! O `agy` abre sempre na conta logada no computador: o `agy -i` interativo não troca de conta por
//! `GEMINI_HOME` nem por `HOME` (teste real de 2026-12-11 com `agy usage`). Por isso o cartão só mostra a
//! margem de cada conta; não promete abrir outra.
//!
//! As decisões são funções puras (`ler_sugestao`, `cartao`). O processo entra por um trait (`Processo`),
//! como em `computer_use/adaptador.rs`, para os testes não rodarem o roteador.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;

/// O modelo que a sugestão usa quando o pedido não nomeia outro.
pub const MODELO_PADRAO: &str = "gemini-3-flash";
/// Quanto o roteador tem para responder; depois disso a delegação segue sem a leitura de cota.
pub const PRAZO: Duration = Duration::from_secs(5);
/// O teto do que se lê da saída do roteador.
pub const MAX_SAIDA: usize = 256 * 1024;
const PROVEDOR: &str = "antigravity";
const MAX_MODELO: usize = 64;
/// O motivo do cartão é curto: o texto inteiro não cabe numa linha do chat.
const MAX_MOTIVO: usize = 60;
/// O que o cartão diz sempre sobre a conta que abre.
const ABRE: &str = "abre na conta logada no agy";

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidata {
    pub alias: String,
    pub provider_instance_id: String,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemRecomendacao {
    pub code: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sugestao {
    #[serde(default)]
    pub recommendation: Option<Candidata>,
    #[serde(default)]
    pub alternatives: Vec<Candidata>,
    #[serde(default)]
    pub rejected: Vec<Candidata>,
    #[serde(default)]
    pub no_recommendation: Option<SemRecomendacao>,
}

/// O que se sabe das contas agy. `Indisponivel` leva um código curto (nunca a saída do roteador).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Consulta {
    /// Ou há uma recomendação, ou o roteador disse `no_candidates` (todas abaixo da reserva).
    Sugestao(Sugestao),
    Indisponivel(&'static str),
}

// ── A saída do roteador ───────────────────────────────────────────────────────

/// A saída de um processo: o código de saída (pode ser diferente de 0 quando há JSON) e o stdout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Saida {
    pub codigo: Option<i32>,
    pub stdout: Vec<u8>,
}

/// Lê a saída do roteador. Um código de saída diferente de 0 não basta para recusar: o JSON no stdout
/// é o que vale. Sem `recommendation` nem `noRecommendation`, a saída não é a do roteador.
pub fn ler_sugestao(saida: &Saida) -> Consulta {
    if saida.stdout.len() > MAX_SAIDA {
        return Consulta::Indisponivel("saida_grande");
    }
    let Ok(valor) = serde_json::from_slice::<Value>(&saida.stdout) else {
        return Consulta::Indisponivel("saida_invalida");
    };
    let Some(obj) = valor.as_object() else {
        return Consulta::Indisponivel("saida_invalida");
    };
    if !obj.contains_key("recommendation") && !obj.contains_key("noRecommendation") {
        return Consulta::Indisponivel("saida_invalida");
    }
    let Ok(sugestao) = serde_json::from_value::<Sugestao>(valor) else {
        return Consulta::Indisponivel("saida_invalida");
    };
    if sugestao.recommendation.is_some() {
        return Consulta::Sugestao(sugestao);
    }
    match sugestao
        .no_recommendation
        .as_ref()
        .map(|sem| sem.code.as_str())
    {
        Some("no_candidates") => Consulta::Sugestao(sugestao),
        Some("router_off") => Consulta::Indisponivel("router_off"),
        _ => Consulta::Indisponivel("codigo_desconhecido"),
    }
}

// ── O processo do roteador ────────────────────────────────────────────────────

pub trait Processo {
    /// Roda o executável com os argumentos (sem shell) e o prazo. `Err` quando não abriu, quando o prazo
    /// acabou ou quando a saída passa de `MAX_SAIDA`.
    fn rodar(&self, exe: &Path, args: &[String], prazo: Duration) -> Result<Saida, String>;
}

pub struct ProcessoReal;

impl Processo for ProcessoReal {
    fn rodar(&self, exe: &Path, args: &[String], prazo: Duration) -> Result<Saida, String> {
        use std::io::Read;
        use std::process::Stdio;
        use std::time::Instant;

        let mut cmd = Command::new(exe);
        cmd.args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        crate::platform::no_console(&mut cmd);
        let mut filho = cmd.spawn().map_err(|_| "não abriu".to_string())?;
        crate::platform::job::adopt_std(&filho);
        // A leitura roda à parte, limitada a um byte acima do teto: uma saída maior não enche a memória.
        let leitor = filho.stdout.take().map(|mut saida| {
            std::thread::spawn(move || {
                let mut buf = Vec::new();
                let _ = saida
                    .by_ref()
                    .take(MAX_SAIDA as u64 + 1)
                    .read_to_end(&mut buf);
                buf
            })
        });
        let inicio = Instant::now();
        let codigo = loop {
            match filho.try_wait() {
                Ok(Some(st)) => break st.code(),
                Ok(None) if inicio.elapsed() >= prazo => {
                    let _ = filho.kill();
                    let _ = filho.wait();
                    return Err("o prazo acabou".into());
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(25)),
                Err(e) => return Err(e.to_string()),
            }
        };
        let stdout = leitor.and_then(|h| h.join().ok()).unwrap_or_default();
        if stdout.len() > MAX_SAIDA {
            return Err("a saída é grande demais".into());
        }
        Ok(Saida { codigo, stdout })
    }
}

/// `%LOCALAPPDATA%\OpenUsage.QuotaRouter\bin\OpenUsage.QuotaRouter.exe`, se existir.
pub fn localizar_em(local_app_data: Option<&Path>) -> Option<PathBuf> {
    let exe = local_app_data?
        .join("OpenUsage.QuotaRouter")
        .join("bin")
        .join("OpenUsage.QuotaRouter.exe");
    exe.is_file().then_some(exe)
}

pub fn localizar() -> Option<PathBuf> {
    localizar_em(
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .as_deref(),
    )
}

/// Os argumentos do `suggest`, cada um como um item próprio (nada passa por shell).
pub fn argumentos(modelo: &str) -> Vec<String> {
    [
        "suggest",
        "--provider",
        PROVEDOR,
        "--model",
        modelo,
        "--profile",
        "short",
    ]
    .iter()
    .map(|s| (*s).to_string())
    .collect()
}

/// Consulta o roteador. Sem executável, falha ou prazo estourado, a consulta é `Indisponivel` e a
/// delegação segue, com o cartão dizendo que a cota não foi lida.
pub fn consultar_com(processo: &dyn Processo, exe: Option<&Path>, modelo: &str) -> Consulta {
    let Some(exe) = exe else {
        return Consulta::Indisponivel("ausente");
    };
    match processo.rodar(exe, &argumentos(modelo), PRAZO) {
        Ok(saida) => ler_sugestao(&saida),
        Err(_) => Consulta::Indisponivel("falhou"),
    }
}

pub fn consultar(modelo: &str) -> Consulta {
    let consulta = consultar_com(&ProcessoReal, localizar().as_deref(), modelo);
    if let Consulta::Indisponivel(motivo) = &consulta {
        crate::log::line(format!(
            "delegar: cota das contas agy indisponível ({motivo})"
        ));
    }
    consulta
}

// ── O modelo do pedido ────────────────────────────────────────────────────────

/// Modelo: letras, números, `.`, `_` e `-`, até 64 caracteres (só vai à consulta de cota).
pub fn modelo_valido(modelo: &str) -> bool {
    !modelo.is_empty()
        && modelo.chars().count() <= MAX_MODELO
        && modelo
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

// ── O cartão ──────────────────────────────────────────────────────────────────

/// O motivo do roteador, numa linha curta; `None` quando não veio.
fn curto(motivo: Option<&str>) -> Option<String> {
    let t = motivo?.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.is_empty() {
        return None;
    }
    if t.chars().count() <= MAX_MOTIVO {
        return Some(t);
    }
    let corte: String = t.chars().take(MAX_MOTIVO - 1).collect();
    Some(format!("{corte}…"))
}

/// O trecho do cartão do Antigravity. Diz a verdade: o `agy` abre na conta logada, e o cartão só mostra
/// a margem de cada conta pela cota do OpenUsage. Nunca promete abrir outra conta.
pub fn cartao(consulta: &Consulta) -> String {
    let Consulta::Sugestao(s) = consulta else {
        return format!("{ABRE}. Cota das contas agy indisponível.");
    };
    let linha = |c: &Candidata, rotulo: &str| match curto(c.reason.as_deref()) {
        Some(m) => format!("{} ({rotulo}: {m})", c.alias),
        None => format!("{} ({rotulo})", c.alias),
    };
    match &s.recommendation {
        Some(rec) => {
            let mut lista = vec![linha(rec, "mais margem")];
            lista.extend(s.alternatives.iter().map(|c| linha(c, "com margem")));
            lista.extend(s.rejected.iter().map(|c| linha(c, "sem margem")));
            format!(
                "{ABRE}. Margem pela cota do OpenUsage: {}. Para usar a {}, delegue pelo T3 ou troque a conta com `agy login`.",
                lista.join("; "),
                rec.alias
            )
        }
        None => {
            let lista: Vec<String> = s
                .rejected
                .iter()
                .map(|r| match curto(r.reason.as_deref()) {
                    Some(m) => format!("{}: {m}", r.alias),
                    None => r.alias.clone(),
                })
                .collect();
            if lista.is_empty() {
                format!("{ABRE}. Nenhuma conta agy com margem.")
            } else {
                format!(
                    "{ABRE}. Nenhuma conta agy com margem: {}.",
                    lista.join("; ")
                )
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const SHINY: &str = "antigravity_agyshiny";

    fn saida(texto: &str, codigo: Option<i32>) -> Saida {
        Saida {
            codigo,
            stdout: texto.as_bytes().to_vec(),
        }
    }

    fn sugestao(json: &str) -> Consulta {
        ler_sugestao(&saida(json, Some(0)))
    }

    const COM_RECOMENDACAO: &str = r#"{
        "recommendation": {"alias":"agy-shiny","providerInstanceId":"antigravity_agyshiny","reason":"40% livre na semana"},
        "alternatives": [{"alias":"agy-fael","providerInstanceId":"antigravity","reason":"30% livre"}],
        "rejected": [{"alias":"agy-tayne","providerInstanceId":"antigravity_agytayne","reason":"semana 98% usada"}]
    }"#;

    const SEM_MARGEM: &str = r#"{
        "recommendation": null,
        "noRecommendation": {"code":"no_candidates"},
        "rejected": [
            {"alias":"agy-fael","providerInstanceId":"antigravity","reason":"semana 0%"},
            {"alias":"agy-shiny","providerInstanceId":"antigravity_agyshiny","reason":"5h 100%"}
        ]
    }"#;

    // ── A leitura da saída ──

    #[test]
    fn le_a_recomendacao_com_alternativas_e_recusadas() {
        let Consulta::Sugestao(s) = sugestao(COM_RECOMENDACAO) else {
            panic!("devia ler a sugestão")
        };
        let r = s.recommendation.unwrap();
        assert_eq!(
            (r.alias.as_str(), r.provider_instance_id.as_str()),
            ("agy-shiny", SHINY)
        );
        assert_eq!(s.alternatives.len(), 1);
        assert_eq!(s.rejected[0].alias, "agy-tayne");
    }

    #[test]
    fn le_o_sem_candidatas_como_sugestao_sem_recomendacao() {
        let Consulta::Sugestao(s) = sugestao(SEM_MARGEM) else {
            panic!("devia ler a sugestão")
        };
        assert!(s.recommendation.is_none());
        assert_eq!(s.rejected.len(), 2);
    }

    #[test]
    fn router_off_e_indisponivel() {
        let off = r#"{"recommendation":null,"noRecommendation":{"code":"router_off"}}"#;
        assert_eq!(sugestao(off), Consulta::Indisponivel("router_off"));
    }

    #[test]
    fn codigo_de_saida_diferente_de_zero_vale_se_o_json_vier() {
        // O roteador sai com código != 0 quando não há recomendação; o JSON no stdout é o que conta.
        assert!(matches!(
            ler_sugestao(&saida(SEM_MARGEM, Some(2))),
            Consulta::Sugestao(_)
        ));
        assert!(matches!(
            ler_sugestao(&saida(COM_RECOMENDACAO, Some(1))),
            Consulta::Sugestao(_)
        ));
    }

    #[test]
    fn json_invalido_ou_sem_as_chaves_do_roteador_e_indisponivel() {
        assert_eq!(
            sugestao("não é json"),
            Consulta::Indisponivel("saida_invalida")
        );
        assert_eq!(sugestao(""), Consulta::Indisponivel("saida_invalida"));
        assert_eq!(sugestao("[1,2]"), Consulta::Indisponivel("saida_invalida"));
        // Um erro do roteador (outro JSON) não vira "nenhuma conta com margem".
        assert_eq!(
            sugestao(r#"{"error":"falhou"}"#),
            Consulta::Indisponivel("saida_invalida")
        );
        // Código desconhecido sem recomendação não decide nada.
        let estranho = r#"{"recommendation":null,"noRecommendation":{"code":"outra_coisa"}}"#;
        assert_eq!(
            sugestao(estranho),
            Consulta::Indisponivel("codigo_desconhecido")
        );
    }

    #[test]
    fn saida_grande_demais_e_indisponivel_sem_ler() {
        let grande = format!(
            "{{\"recommendation\":null,\"x\":\"{}\"}}",
            "a".repeat(MAX_SAIDA)
        );
        assert!(grande.len() > MAX_SAIDA);
        assert_eq!(sugestao(&grande), Consulta::Indisponivel("saida_grande"));
        // Logo abaixo do teto o JSON ainda é lido.
        let justo = format!(
            "{{\"noRecommendation\":{{\"code\":\"no_candidates\"}},\"x\":\"{}\"}}",
            "a".repeat(MAX_SAIDA - 100)
        );
        assert!(justo.len() <= MAX_SAIDA);
        assert!(matches!(sugestao(&justo), Consulta::Sugestao(_)));
    }

    // ── O processo ──

    /// Um processo de faz de conta: devolve a resposta fixa e grava o que recebeu.
    struct Falso {
        resposta: Result<Saida, String>,
        visto: RefCell<Vec<String>>,
    }

    impl Processo for Falso {
        fn rodar(&self, exe: &Path, args: &[String], prazo: Duration) -> Result<Saida, String> {
            *self.visto.borrow_mut() = std::iter::once(exe.to_string_lossy().into_owned())
                .chain(args.iter().cloned())
                .collect();
            assert_eq!(prazo, PRAZO);
            self.resposta.clone()
        }
    }

    #[test]
    fn consulta_passa_os_argumentos_do_suggest_e_le_a_saida() {
        let f = Falso {
            resposta: Ok(saida(COM_RECOMENDACAO, Some(0))),
            visto: RefCell::new(Vec::new()),
        };
        let c = consultar_com(
            &f,
            Some(Path::new("C:/x/OpenUsage.QuotaRouter.exe")),
            "gemini-3-flash",
        );
        assert!(matches!(c, Consulta::Sugestao(_)));
        assert_eq!(
            *f.visto.borrow(),
            [
                "C:/x/OpenUsage.QuotaRouter.exe",
                "suggest",
                "--provider",
                "antigravity",
                "--model",
                "gemini-3-flash",
                "--profile",
                "short"
            ]
        );
    }

    #[test]
    fn roteador_ausente_ou_com_falha_e_indisponivel_sem_chamar_nada() {
        let f = Falso {
            resposta: Err("não abriu".into()),
            visto: RefCell::new(Vec::new()),
        };
        assert_eq!(
            consultar_com(&f, None, "m"),
            Consulta::Indisponivel("ausente")
        );
        assert!(f.visto.borrow().is_empty());
        assert_eq!(
            consultar_com(&f, Some(Path::new("x.exe")), "m"),
            Consulta::Indisponivel("falhou")
        );
    }

    #[test]
    fn prazo_estourado_nao_bloqueia_a_delegacao() {
        // O prazo estourado chega como `Err` do processo; a consulta devolve no ato, sem esperar.
        let f = Falso {
            resposta: Err("o prazo acabou".into()),
            visto: RefCell::new(Vec::new()),
        };
        let inicio = std::time::Instant::now();
        assert_eq!(
            consultar_com(&f, Some(Path::new("x.exe")), "m"),
            Consulta::Indisponivel("falhou")
        );
        assert!(inicio.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn o_localizador_acha_o_exe_so_se_existir() {
        let raiz = std::env::temp_dir().join(format!(
            "lumen-delegar-contas-localizador-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&raiz);
        assert_eq!(localizar_em(Some(&raiz)), None);
        assert_eq!(localizar_em(None), None);
        let bin = raiz.join("OpenUsage.QuotaRouter").join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("OpenUsage.QuotaRouter.exe"), b"sintetico").unwrap();
        assert_eq!(
            localizar_em(Some(&raiz)),
            Some(bin.join("OpenUsage.QuotaRouter.exe"))
        );
        let _ = std::fs::remove_dir_all(&raiz);
    }

    #[cfg(windows)]
    #[test]
    fn processo_real_respeita_o_prazo_e_devolve_a_saida() {
        let cmd_exe = PathBuf::from(
            std::env::var_os("ComSpec").unwrap_or_else(|| "C:\\Windows\\System32\\cmd.exe".into()),
        );
        // Saída curta e código de saída: o stdout chega inteiro.
        let rapido = ProcessoReal
            .rodar(
                &cmd_exe,
                &["/C".into(), "echo".into(), "ola".into()],
                Duration::from_secs(10),
            )
            .unwrap();
        assert_eq!(rapido.codigo, Some(0));
        assert!(String::from_utf8_lossy(&rapido.stdout).contains("ola"));
        // Processo longo com prazo curto: volta no ato com erro, sem esperar o processo acabar.
        let inicio = std::time::Instant::now();
        let longo = ProcessoReal.rodar(
            &cmd_exe,
            &[
                "/C".into(),
                "ping".into(),
                "-n".into(),
                "12".into(),
                "127.0.0.1".into(),
            ],
            Duration::from_millis(300),
        );
        assert!(longo.is_err());
        assert!(
            inicio.elapsed() < Duration::from_secs(5),
            "não pode esperar o processo: {:?}",
            inicio.elapsed()
        );
    }

    #[test]
    fn modelo_so_passa_com_caracteres_seguros() {
        assert!(modelo_valido("gemini-3-flash") && modelo_valido("gemini.3_pro"));
        let longo = "m".repeat(65);
        for ruim in ["", "gemini 3", "a/b", "x;y", longo.as_str()] {
            assert!(!modelo_valido(ruim), "{ruim}");
        }
    }

    // ── O cartão (as três situações do roteador) ──

    #[test]
    fn com_recomendacao_o_cartao_mostra_a_margem_das_tres_e_diz_que_abre_a_conta_logada() {
        let texto = cartao(&sugestao(COM_RECOMENDACAO));
        assert_eq!(
            texto,
            "abre na conta logada no agy. Margem pela cota do OpenUsage: agy-shiny (mais margem: 40% livre na semana); \
             agy-fael (com margem: 30% livre); agy-tayne (sem margem: semana 98% usada). \
             Para usar a agy-shiny, delegue pelo T3 ou troque a conta com `agy login`."
        );
        assert!(
            !texto.contains("conta agy-shiny"),
            "o cartão não promete abrir a conta recomendada: {texto}"
        );
    }

    #[test]
    fn sem_recomendacao_o_cartao_lista_as_contas_sem_margem() {
        assert_eq!(
            cartao(&sugestao(SEM_MARGEM)),
            "abre na conta logada no agy. Nenhuma conta agy com margem: agy-fael: semana 0%; agy-shiny: 5h 100%."
        );
        let vazio =
            r#"{"recommendation":null,"noRecommendation":{"code":"no_candidates"},"rejected":[]}"#;
        assert_eq!(
            cartao(&sugestao(vazio)),
            "abre na conta logada no agy. Nenhuma conta agy com margem."
        );
    }

    #[test]
    fn roteador_indisponivel_diz_que_a_cota_nao_foi_lida() {
        assert_eq!(
            cartao(&Consulta::Indisponivel("ausente")),
            "abre na conta logada no agy. Cota das contas agy indisponível."
        );
        assert_eq!(
            cartao(&Consulta::Indisponivel("router_off")),
            "abre na conta logada no agy. Cota das contas agy indisponível."
        );
    }

    #[test]
    fn motivo_longo_e_cortado_no_cartao() {
        let longo = "x".repeat(200);
        let json = format!(
            r#"{{"recommendation":{{"alias":"agy-shiny","providerInstanceId":"{SHINY}","reason":"{longo}"}}}}"#
        );
        let texto = cartao(&sugestao(&json));
        assert!(!texto.contains(&"x".repeat(MAX_MOTIVO)), "{texto}");
        assert!(texto.contains("agy-shiny (mais margem: "), "{texto}");
        assert!(texto.contains("…)"), "{texto}");
    }
}
