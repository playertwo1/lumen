//! As cotas do OpenUsage para a aba Agentes do painel: quanto sobra em cada janela (5 h e semana) de cada
//! conta, e quando a semanal renova. O roteador (`OpenUsage.QuotaRouter.exe`) é lido só em leitura:
//! `accounts` (texto, uma linha por conta e uma por janela) e `suggest` (JSON, um por provedor, em paralelo,
//! só para saber a data de renovação da semana). Nada de token, `accounts.dat` ou `router.json` é lido,
//! nada é gravado, nenhuma rede nova é aberta e nenhum segredo vai para log.
//!
//! Sem o executável, a resposta é `ausente`; se ele não responder ou a saída não for a esperada, é
//! `indisponivel`. Em nenhum dos dois casos aparece 0 %: a tela mostra um estado vazio.
//!
//! As decisões são funções puras (`ler_contas`, `ler_renovacoes`, `consultar_com`). O processo entra pelo
//! trait `Processo` de `delegar_contas`, então os testes rodam com uma saída falsa.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::delegar_contas::{self, Processo, ProcessoReal};

/// Quanto cada chamada ao roteador tem para responder; depois disso a aba mostra "indisponível".
pub const PRAZO: Duration = Duration::from_secs(5);
/// Tempo em que uma leitura `ok` fica reaproveitada em memória antes de consultar o roteador de novo.
pub const CACHE_TTL: Duration = Duration::from_secs(30);
/// Teto de contas lidas, para uma saída estranha não encher a memória nem a tela.
const MAX_CONTAS: usize = 64;
/// Teto de uma chave de janela ou de instância (o roteador manda ids curtos).
const MAX_NOME: usize = 64;

/// Os provedores que a aba consulta: o provedor, um modelo de referência e o perfil. O `suggest` pede um
/// modelo; o que a aba usa dele é só a janela semanal e a data de renovação de cada conta.
const PROVEDORES: [(&str, &str, &str); 4] = [
    ("claude", "claude-sonnet-5-5", "short"),
    ("antigravity", "gemini-4-neon", "short"),
    ("codex", "gpt-6-luna", "short"),
    ("grok", "grok-4.7", "long"),
];

/// Uma janela de uma conta: a chave que o roteador usa (`session`, `weekly`, `gemini-5h`…), quanto sobra
/// (em %, o "livre" do roteador), se a leitura está atual e quando a janela renova, se o `suggest` disse.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JanelaCota {
    pub janela: String,
    pub livre_pct: f64,
    pub atual: bool,
    pub minutos: Option<u32>,
    pub renova_em: Option<String>,
}

/// Uma conta do OpenUsage. O id da conta (`acc-…`) não sai daqui; a tela mostra o provedor e a instância.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContaCota {
    pub provedor: String,
    pub instancia: String,
    pub janelas: Vec<JanelaCota>,
}

/// O que a aba recebe: `ok` (o roteador respondeu, mesmo sem contas), `ausente` (o OpenUsage não está
/// instalado) ou `indisponivel` (instalado, mas sem uma resposta que dê para ler).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Resposta {
    pub estado: &'static str,
    pub contas: Vec<ContaCota>,
}

impl Resposta {
    fn sem_contas(estado: &'static str) -> Self {
        Self {
            estado,
            contas: Vec::new(),
        }
    }
}

// ── A saída de `accounts` ─────────────────────────────────────────────────────

/// Lê o texto de `accounts`. Cada conta é uma linha sem recuo (`acc-… provedor → instância`), seguida de
/// uma linha com recuo onde as janelas vêm separadas por dois espaços (`session=83% livre(current, 2 min)`).
/// Uma janela cujo número não se lê é deixada de fora (nunca vira 0 %). Texto vazio é `Some(vec![])`;
/// texto que não tem a forma esperada é `None`.
pub fn ler_contas(texto: &str) -> Option<Vec<ContaCota>> {
    let mut contas: Vec<ContaCota> = Vec::new();
    let mut atual: Option<ContaCota> = None;
    for linha in texto.lines() {
        if linha.trim().is_empty() {
            continue;
        }
        if !linha.starts_with(char::is_whitespace) {
            if let Some(conta) = atual.take() {
                contas.push(conta);
            }
            atual = Some(cabecalho(linha)?);
        } else {
            let conta = atual.as_mut()?;
            for pedaco in linha.split("  ").map(str::trim).filter(|p| !p.is_empty()) {
                // Uma janela que não se lê some; a conta continua com as outras.
                if let Some(janela) = janela(pedaco) {
                    conta.janelas.push(janela);
                }
            }
        }
    }
    if let Some(conta) = atual {
        contas.push(conta);
    }
    contas.truncate(MAX_CONTAS);
    Some(contas)
}

/// `acc-… provedor → instância`: o provedor e a instância; o id da conta fica de fora.
fn cabecalho(linha: &str) -> Option<ContaCota> {
    let (esquerda, direita) = linha.split_once('→')?;
    let provedor = esquerda.split_whitespace().nth(1)?;
    let instancia = direita.trim();
    if !nome_valido(provedor) || !nome_valido(instancia) {
        return None;
    }
    Some(ContaCota {
        provedor: provedor.to_string(),
        instancia: instancia.to_string(),
        janelas: Vec::new(),
    })
}

/// `session=83% livre(current, 2 min)`: a chave, o % livre, a situação e a frescura entre parênteses.
fn janela(pedaco: &str) -> Option<JanelaCota> {
    let (chave, resto) = pedaco.split_once('=')?;
    let (numero, depois) = resto.split_once('%')?;
    let livre = numero.trim().parse::<f64>().ok()?;
    if !livre.is_finite() || !(0.0..=100.0).contains(&livre) || !nome_valido(chave) {
        return None;
    }
    let (atual, minutos) = match (depois.find('('), depois.rfind(')')) {
        (Some(a), Some(f)) if a < f => frescura(&depois[a + 1..f]),
        _ => (false, None),
    };
    Some(JanelaCota {
        janela: chave.to_string(),
        livre_pct: livre,
        atual,
        minutos,
        renova_em: None,
    })
}

/// `current, 2 min` ou `stale, 6 min`: se a leitura é atual e quantos minutos ela tem.
fn frescura(dentro: &str) -> (bool, Option<u32>) {
    let mut partes = dentro.split(',');
    let atual = partes.next().is_some_and(|s| s.trim() == "current");
    let minutos = partes.next().and_then(|s| {
        s.split_whitespace()
            .next()
            .and_then(|n| n.parse::<u32>().ok())
    });
    (atual, minutos)
}

/// Um nome do roteador: letras, números, `-`, `_`, `.`, até `MAX_NOME` caracteres.
fn nome_valido(s: &str) -> bool {
    !s.is_empty()
        && s.chars().count() <= MAX_NOME
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

// ── A renovação que o `suggest` traz ──────────────────────────────────────────

/// A data em que a janela semanal de uma conta renova, como o `suggest` a disse.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Renovacao {
    pub instancia: String,
    pub janela: String,
    pub renova_em: String,
}

/// O `suggest` diz `weeklyResetsAt` para a conta recomendada e para as alternativas (a janela é a de
/// `metrics.weekly`). As rejeitadas não trazem a data em campo próprio. Sem JSON válido, nada.
pub fn ler_renovacoes(saida: &[u8]) -> Vec<Renovacao> {
    let Ok(raiz) = serde_json::from_slice::<Value>(saida) else {
        return Vec::new();
    };
    let Some(janela) = raiz
        .pointer("/metrics/weekly")
        .and_then(Value::as_str)
        .filter(|j| nome_valido(j))
    else {
        return Vec::new();
    };
    let mut candidatos: Vec<&Value> = Vec::new();
    if let Some(rec) = raiz.get("recommendation").filter(|v| v.is_object()) {
        candidatos.push(rec);
    }
    if let Some(alts) = raiz.get("alternatives").and_then(Value::as_array) {
        candidatos.extend(alts.iter());
    }
    candidatos
        .into_iter()
        .filter_map(|c| {
            let instancia = c.get("providerInstanceId")?.as_str()?;
            let renova_em = c.get("weeklyResetsAt")?.as_str()?;
            (nome_valido(instancia) && renova_em.len() <= 40).then(|| Renovacao {
                instancia: instancia.to_string(),
                janela: janela.to_string(),
                renova_em: renova_em.to_string(),
            })
        })
        .collect()
}

/// Põe a data de renovação na janela certa (mesma instância e mesma chave de janela).
fn aplicar(mut contas: Vec<ContaCota>, renovacoes: &[Renovacao]) -> Vec<ContaCota> {
    for conta in &mut contas {
        for janela in &mut conta.janelas {
            if let Some(r) = renovacoes
                .iter()
                .find(|r| r.instancia == conta.instancia && r.janela == janela.janela)
            {
                janela.renova_em = Some(r.renova_em.clone());
            }
        }
    }
    contas
}

// ── A consulta ────────────────────────────────────────────────────────────────

fn argumentos_suggest(provedor: &str, modelo: &str, perfil: &str) -> Vec<String> {
    [
        "suggest",
        "--provider",
        provedor,
        "--model",
        modelo,
        "--profile",
        perfil,
    ]
    .iter()
    .map(|s| (*s).to_string())
    .collect()
}

/// Consulta o roteador. Sem executável, `ausente` e nada é executado. `accounts` falhou ou não se lê:
/// `indisponivel`. Os `suggest` só acrescentam a data de renovação: se nenhum responder, as contas
/// saem assim mesmo, sem data.
pub fn consultar_com<P: Processo + Sync>(processo: &P, exe: Option<&Path>) -> Resposta {
    let Some(exe) = exe else {
        return Resposta::sem_contas("ausente");
    };
    let Ok(saida) = processo.rodar(exe, &["accounts".to_string()], PRAZO) else {
        return Resposta::sem_contas("indisponivel");
    };
    let Some(contas) = ler_contas(&String::from_utf8_lossy(&saida.stdout)) else {
        return Resposta::sem_contas("indisponivel");
    };
    let presentes: HashSet<&str> = contas.iter().map(|c| c.provedor.as_str()).collect();
    let ativos: Vec<_> = PROVEDORES
        .iter()
        .copied()
        .filter(|(provedor, _, _)| presentes.contains(provedor))
        .collect();
    if ativos.is_empty() {
        return Resposta {
            estado: "ok",
            contas,
        };
    }
    let renovacoes: Vec<Renovacao> = std::thread::scope(|s| {
        let tarefas: Vec<_> = ativos
            .into_iter()
            .map(|(provedor, modelo, perfil)| {
                s.spawn(move || {
                    processo
                        .rodar(exe, &argumentos_suggest(provedor, modelo, perfil), PRAZO)
                        .map(|saida| ler_renovacoes(&saida.stdout))
                        .unwrap_or_default()
                })
            })
            .collect();
        tarefas
            .into_iter()
            .flat_map(|t| t.join().unwrap_or_default())
            .collect()
    });
    Resposta {
        estado: "ok",
        contas: aplicar(contas, &renovacoes),
    }
}

// ── Cache curto e coalescência em andamento ───────────────────────────────────

struct EntradaCache {
    exe: PathBuf,
    capturada_em: Instant,
    resposta: Resposta,
}

struct EmAndamento {
    exe: PathBuf,
    geracao: u64,
}

struct ResultadoVoo {
    geracao: u64,
    capturada_em: Instant,
    resposta: Resposta,
}

#[derive(Default)]
struct EstadoCache {
    entrada: Option<EntradaCache>,
    em_andamento: Option<EmAndamento>,
    proxima_geracao: u64,
    ultimo_voo: Option<ResultadoVoo>,
}

/// Cache em memória com TTL e coalescência de consultas em paralelo para o roteador do OpenUsage.
/// Só guarda respostas `ok` (chaveadas pelo caminho do executável) e nunca segura o `Mutex` durante E/S.
pub struct CacheCotas {
    ttl: Duration,
    estado: Mutex<EstadoCache>,
    condvar: Condvar,
}

struct GuardaVoo<'a> {
    cache: &'a CacheCotas,
    geracao: u64,
    ativo: bool,
}

impl Drop for GuardaVoo<'_> {
    fn drop(&mut self) {
        if !self.ativo {
            return;
        }
        let mut estado = self
            .cache
            .estado
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if estado
            .em_andamento
            .as_ref()
            .is_some_and(|v| v.geracao == self.geracao)
        {
            estado.em_andamento = None;
        }
        self.cache.condvar.notify_all();
    }
}

/// Soma os minutos inteiros decorridos desde a captura em cada `JanelaCota.minutos`, sem alterar a
/// resposta guardada no cache. Mantém a validade de 15 min fiel em `cotas::cotas_escolha::converter`.
fn envelhecer(resposta: &Resposta, decorrido: Duration) -> Resposta {
    let minutos_passados = u32::try_from(decorrido.as_secs() / 60).unwrap_or(u32::MAX);
    let mut copia = resposta.clone();
    if minutos_passados == 0 {
        return copia;
    }
    for conta in &mut copia.contas {
        for janela in &mut conta.janelas {
            if let Some(minutos) = janela.minutos.as_mut() {
                *minutos = minutos.saturating_add(minutos_passados);
            }
        }
    }
    copia
}

impl CacheCotas {
    pub fn new(ttl: Duration) -> Self {
        Self {
            ttl,
            estado: Mutex::new(EstadoCache::default()),
            condvar: Condvar::new(),
        }
    }

    /// Lê do cache se ainda dentro do TTL; se já houver consulta em andamento para o mesmo executável,
    /// aguarda no `Condvar` e recebe o resultado dela; caso contrário executa `consultar_com` fora do lock.
    pub fn ler_com<P, F>(&self, processo: &P, exe: Option<&Path>, agora: F) -> Resposta
    where
        P: Processo + Sync,
        F: Fn() -> Instant,
    {
        let Some(exe) = exe else {
            return Resposta::sem_contas("ausente");
        };

        loop {
            let mut estado = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
            let instante = agora();
            if let Some(entrada) = &estado.entrada {
                if entrada.exe == exe {
                    let decorrido = instante.saturating_duration_since(entrada.capturada_em);
                    if decorrido < self.ttl {
                        return envelhecer(&entrada.resposta, decorrido);
                    }
                }
            }

            if let Some(voo) = &estado.em_andamento {
                let minha_geracao = voo.geracao;
                let mesmo_exe = voo.exe == exe;
                while estado
                    .em_andamento
                    .as_ref()
                    .is_some_and(|v| v.geracao == minha_geracao)
                {
                    estado = self
                        .condvar
                        .wait(estado)
                        .unwrap_or_else(PoisonError::into_inner);
                }
                if mesmo_exe {
                    if let Some(resultado) = &estado.ultimo_voo {
                        if resultado.geracao == minha_geracao {
                            let decorrido =
                                agora().saturating_duration_since(resultado.capturada_em);
                            return envelhecer(&resultado.resposta, decorrido);
                        }
                    }
                }
                continue;
            }

            let geracao = estado.proxima_geracao.wrapping_add(1);
            estado.proxima_geracao = geracao;
            estado.em_andamento = Some(EmAndamento {
                exe: exe.to_path_buf(),
                geracao,
            });
            drop(estado);

            let mut guarda = GuardaVoo {
                cache: self,
                geracao,
                ativo: true,
            };
            let resposta = consultar_com(processo, Some(exe));
            let capturada_em = agora();

            let mut estado = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
            guarda.ativo = false;
            estado.em_andamento = None;
            if resposta.estado == "ok" {
                estado.entrada = Some(EntradaCache {
                    exe: exe.to_path_buf(),
                    capturada_em,
                    resposta: resposta.clone(),
                });
            }
            estado.ultimo_voo = Some(ResultadoVoo {
                geracao,
                capturada_em,
                resposta: resposta.clone(),
            });
            self.condvar.notify_all();
            return resposta;
        }
    }
}

static CACHE: OnceLock<CacheCotas> = OnceLock::new();

fn cache() -> &'static CacheCotas {
    CACHE.get_or_init(|| CacheCotas::new(CACHE_TTL))
}

/// Lê as cotas do roteador (sem janela de console, com prazo, cache curto e coalescência em paralelo).
pub fn ler() -> Resposta {
    let exe = delegar_contas::localizar();
    let resposta = cache().ler_com(&ProcessoReal, exe.as_deref(), Instant::now);
    if resposta.estado != "ok" {
        crate::log::line(format!("cotas do OpenUsage: {}", resposta.estado));
    }
    resposta
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// Uma conta, só com dados sintéticos (sem ids reais, sem caminhos).
    const CONTAS: &str = "\
acc-000000000001  claude       → claude-exemplo-a
    session=10% livre(stale, 6 min)  weekly=74% livre(stale, 6 min)
acc-000000000002  claude       → claude-exemplo-b
    session=80% livre(current, 1 min)  weekly=13% livre(current, 1 min)
acc-000000000003  antigravity  → antigravity-exemplo
    gemini-5h=100% livre(current, 0 min)  gemini-weekly=4.3% livre(current, 0 min)  3p-5h=100% livre(current, 0 min)  3p-weekly=100% livre(current, 0 min)
acc-000000000004  grok         → grok-exemplo
    weekly=0% livre(current, 1 min)
";

    const SUGGEST_CLAUDE: &str = r#"{
  "recommendation": {
    "alias": "exemplo",
    "providerInstanceId": "claude-exemplo-b",
    "remaining5hPercent": 80,
    "remainingWeeklyPercent": 13,
    "weeklyResetsAt": "2026-12-20T15:00:00Z"
  },
  "metrics": { "fiveHour": "session", "weekly": "weekly" },
  "alternatives": [
    {
      "providerInstanceId": "claude-exemplo-a",
      "remaining5hPercent": 10,
      "weeklyResetsAt": "2026-12-22T05:00:00Z"
    }
  ],
  "rejected": []
}"#;

    fn saida(texto: &str) -> crate::delegar_contas::Saida {
        crate::delegar_contas::Saida {
            codigo: Some(0),
            stdout: texto.as_bytes().to_vec(),
        }
    }

    /// Um roteador falso: `accounts` devolve o texto dado e cada `suggest` devolve o JSON do provedor
    /// (ou falha). Conta as chamadas para provar que nada roda sem o executável.
    struct Falso {
        accounts: Result<String, String>,
        suggest_claude: Option<String>,
        chamadas: AtomicUsize,
    }

    impl Processo for Falso {
        fn rodar(
            &self,
            _exe: &Path,
            args: &[String],
            _prazo: Duration,
        ) -> Result<crate::delegar_contas::Saida, String> {
            self.chamadas.fetch_add(1, Ordering::SeqCst);
            if args.first().map(String::as_str) == Some("accounts") {
                return self
                    .accounts
                    .as_ref()
                    .map(|t| saida(t))
                    .map_err(Clone::clone);
            }
            let provedor = args.get(2).map(String::as_str).unwrap_or("");
            match (provedor, &self.suggest_claude) {
                ("claude", Some(json)) => Ok(saida(json)),
                _ => Err("sem resposta".to_string()),
            }
        }
    }

    fn falso(accounts: &str, suggest_claude: Option<&str>) -> Falso {
        Falso {
            accounts: Ok(accounts.to_string()),
            suggest_claude: suggest_claude.map(str::to_string),
            chamadas: AtomicUsize::new(0),
        }
    }

    #[test]
    fn ler_contas_le_as_janelas_livres_e_a_frescura() {
        let contas = ler_contas(CONTAS).expect("a saída tem a forma do roteador");
        assert_eq!(contas.len(), 4);
        let claude = &contas[0];
        assert_eq!(claude.provedor, "claude");
        assert_eq!(claude.instancia, "claude-exemplo-a");
        assert_eq!(claude.janelas.len(), 2);
        assert_eq!(claude.janelas[0].janela, "session");
        assert_eq!(claude.janelas[0].livre_pct, 10.0);
        assert!(!claude.janelas[0].atual, "stale não é leitura atual");
        assert_eq!(claude.janelas[0].minutos, Some(6));
        assert_eq!(claude.janelas[1].janela, "weekly");
        assert_eq!(claude.janelas[1].livre_pct, 74.0);
        // A antigravity traz quatro janelas, com o % decimal do roteador.
        let agy = &contas[2];
        assert_eq!(agy.janelas.len(), 4);
        assert_eq!(agy.janelas[1].livre_pct, 4.3);
        assert!(agy.janelas[0].atual);
        // O id da conta (acc-…) não entra na resposta.
        let json = serde_json::to_string(&contas).unwrap();
        assert!(!json.contains("acc-"));
    }

    #[test]
    fn saida_vazia_e_lista_vazia_mas_forma_estranha_nao_se_le() {
        assert_eq!(ler_contas(""), Some(Vec::new()));
        assert_eq!(ler_contas("Roteador: ligado\nsem contas aqui"), None);
    }

    #[test]
    fn janela_com_numero_ilegivel_some_em_vez_de_virar_zero() {
        let texto = "acc-000000000009  codex  → codex-exemplo\n    session=abc% livre(current, 2 min)  weekly=51% livre(current, 2 min)\n";
        let contas = ler_contas(texto).unwrap();
        assert_eq!(contas[0].janelas.len(), 1, "só a semanal se leu");
        assert_eq!(contas[0].janelas[0].janela, "weekly");
        assert_eq!(contas[0].janelas[0].livre_pct, 51.0);
    }

    #[test]
    fn renovacao_do_suggest_vai_para_a_semanal_da_conta_certa() {
        let falso = falso(CONTAS, Some(SUGGEST_CLAUDE));
        let r = consultar_com(&falso, Some(Path::new("C:/exe/OpenUsage.QuotaRouter.exe")));
        assert_eq!(r.estado, "ok");
        let a = r
            .contas
            .iter()
            .find(|c| c.instancia == "claude-exemplo-a")
            .unwrap();
        let semana = a.janelas.iter().find(|j| j.janela == "weekly").unwrap();
        assert_eq!(semana.renova_em.as_deref(), Some("2026-12-22T05:00:00Z"));
        let sessao = a.janelas.iter().find(|j| j.janela == "session").unwrap();
        assert_eq!(
            sessao.renova_em, None,
            "a janela de 5 h não traz data no roteador"
        );
        let b = r
            .contas
            .iter()
            .find(|c| c.instancia == "claude-exemplo-b")
            .unwrap();
        assert_eq!(
            b.janelas[1].renova_em.as_deref(),
            Some("2026-12-20T15:00:00Z")
        );
        // Contas que o suggest não citou ficam sem data, sem erro.
        let agy = r
            .contas
            .iter()
            .find(|c| c.provedor == "antigravity")
            .unwrap();
        assert!(agy.janelas.iter().all(|j| j.renova_em.is_none()));
    }

    #[test]
    fn sem_executavel_e_ausente_e_nada_roda() {
        let falso = falso(CONTAS, Some(SUGGEST_CLAUDE));
        let r = consultar_com(&falso, None);
        assert_eq!(r.estado, "ausente");
        assert!(r.contas.is_empty());
        assert_eq!(falso.chamadas.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn roteador_que_nao_responde_ou_cuja_saida_nao_se_le_e_indisponivel() {
        let caido = Falso {
            accounts: Err("o prazo acabou".into()),
            suggest_claude: None,
            chamadas: AtomicUsize::new(0),
        };
        let r = consultar_com(&caido, Some(Path::new("x.exe")));
        assert_eq!((r.estado, r.contas.len()), ("indisponivel", 0));

        let estranho = falso("erro inesperado do roteador", None);
        let r = consultar_com(&estranho, Some(Path::new("x.exe")));
        assert_eq!(r.estado, "indisponivel");
        assert!(r.contas.is_empty());
    }

    #[test]
    fn suggest_que_falha_nao_derruba_as_contas() {
        let falso = falso(CONTAS, None);
        let r = consultar_com(&falso, Some(Path::new("x.exe")));
        assert_eq!(r.estado, "ok");
        assert_eq!(r.contas.len(), 4);
        assert!(r.contas[0].janelas.iter().all(|j| j.renova_em.is_none()));
    }

    #[test]
    fn suggest_so_com_rejeitadas_nao_traz_renovacao() {
        let rejeitadas = r#"{"recommendation":null,"metrics":{"weekly":"weekly"},"rejected":[{"alias":"x","providerInstanceId":"claude-exemplo-a","reason":"semanal renova em 4.8d"}]}"#;
        assert!(ler_renovacoes(rejeitadas.as_bytes()).is_empty());
        assert!(ler_renovacoes(b"nao e json").is_empty());
        assert_eq!(ler_renovacoes(SUGGEST_CLAUDE.as_bytes()).len(), 2);
    }

    #[test]
    fn a_resposta_sai_em_camel_case_para_a_tela() {
        let falso = falso(CONTAS, Some(SUGGEST_CLAUDE));
        let r = consultar_com(&falso, Some(Path::new("x.exe")));
        let v = serde_json::to_value(&r).unwrap();
        assert_eq!(v["estado"], "ok");
        let janela = &v["contas"][0]["janelas"][1];
        assert_eq!(janela["livrePct"], 74.0);
        assert_eq!(janela["renovaEm"], "2026-12-22T05:00:00Z");
        assert!(v["contas"][0].get("accountId").is_none());
        // Cada janela carrega a frescura para a tela dizer quando foi lida.
        assert_eq!(janela["atual"], false);
        assert_eq!(janela["minutos"], 6);
    }

    #[test]
    fn frescura_sem_parenteses_fica_como_nao_atual() {
        let janela = super::janela("weekly=51%").unwrap();
        assert!(!janela.atual);
        assert_eq!(janela.minutos, None);
        assert_eq!(janela.livre_pct, 51.0);
    }

    #[test]
    fn nomes_fora_do_padrao_sao_recusados() {
        assert!(nome_valido("claude-exemplo_a.1"));
        assert!(!nome_valido("rm -rf"));
        assert!(!nome_valido(""));
        assert!(super::janela("session=150% livre(current, 0 min)").is_none());
    }

    #[test]
    fn consultar_com_filtra_suggest_pelos_provedores_ativos() {
        // Sem contas: só `accounts` roda (1 subprocesso, sem `thread::scope`).
        let vazio = falso("", None);
        let r = consultar_com(&vazio, Some(Path::new("x.exe")));
        assert_eq!(r.estado, "ok");
        assert!(r.contas.is_empty());
        assert_eq!(vazio.chamadas.load(Ordering::SeqCst), 1);

        // Um provedor conhecido com duas contas + um provedor desconhecido: 1 + 1 = 2 chamadas.
        let um_provedor = "\
acc-000000000001  claude  → claude-a
    session=80% livre(current, 1 min)  weekly=70% livre(current, 1 min)
acc-000000000002  claude  → claude-b
    session=60% livre(current, 1 min)  weekly=50% livre(current, 1 min)
acc-000000000003  outro   → outro-a
    session=90% livre(current, 1 min)
";
        let um = falso(um_provedor, Some(SUGGEST_CLAUDE));
        let r = consultar_com(&um, Some(Path::new("x.exe")));
        assert_eq!(r.estado, "ok");
        assert_eq!(um.chamadas.load(Ordering::SeqCst), 2);

        // CONTAS tem 3 provedores distintos de PROVEDORES (claude x2, antigravity, grok): 1 + 3 = 4.
        let tres = falso(CONTAS, Some(SUGGEST_CLAUDE));
        let r = consultar_com(&tres, Some(Path::new("x.exe")));
        assert_eq!(r.estado, "ok");
        assert_eq!(tres.chamadas.load(Ordering::SeqCst), 4);
    }

    struct RelogioFalso {
        base: Instant,
        offset_secs: std::sync::atomic::AtomicU64,
    }

    impl RelogioFalso {
        fn novo() -> Self {
            Self {
                base: Instant::now(),
                offset_secs: std::sync::atomic::AtomicU64::new(0),
            }
        }

        fn agora(&self) -> Instant {
            self.base + Duration::from_secs(self.offset_secs.load(Ordering::SeqCst))
        }

        fn avancar_secs(&self, secs: u64) {
            self.offset_secs.fetch_add(secs, Ordering::SeqCst);
        }
    }

    #[test]
    fn cache_reaproveita_dentro_do_ttl_e_renova_ao_expirar() {
        let cache = CacheCotas::new(Duration::from_secs(30));
        let relogio = RelogioFalso::novo();
        let processo = falso("", None);
        let exe = Path::new("C:/exe/OpenUsage.QuotaRouter.exe");

        let r1 = cache.ler_com(&processo, Some(exe), || relogio.agora());
        assert_eq!(r1.estado, "ok");
        assert_eq!(processo.chamadas.load(Ordering::SeqCst), 1);

        // Dentro do TTL (29 s): zero novas chamadas ao processo.
        relogio.avancar_secs(29);
        let r2 = cache.ler_com(&processo, Some(exe), || relogio.agora());
        assert_eq!(r2, r1);
        assert_eq!(processo.chamadas.load(Ordering::SeqCst), 1);

        // No limite do TTL (30 s): expira e consulta de novo.
        relogio.avancar_secs(1);
        let r3 = cache.ler_com(&processo, Some(exe), || relogio.agora());
        assert_eq!(r3.estado, "ok");
        assert_eq!(processo.chamadas.load(Ordering::SeqCst), 2);

        // Outro caminho de executável não reaproveita o cache anterior.
        let outro_exe = Path::new("C:/outro/OpenUsage.QuotaRouter.exe");
        let _ = cache.ler_com(&processo, Some(outro_exe), || relogio.agora());
        assert_eq!(processo.chamadas.load(Ordering::SeqCst), 3);

        // Executável ausente devolve `ausente` direto sem usar cache nem rodar processo.
        let ausente = cache.ler_com(&processo, None, || relogio.agora());
        assert_eq!(ausente.estado, "ausente");
        assert_eq!(processo.chamadas.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn cache_envelhece_minutos_por_minutos_inteiros_decorridos() {
        let cache = CacheCotas::new(Duration::from_secs(300));
        let relogio = RelogioFalso::novo();
        let texto = "\
acc-000000000001  claude  → claude-exemplo-b
    session=80% livre(current, 1 min)  weekly=50%
";
        let processo = falso(texto, None);
        let exe = Path::new("x.exe");

        let r0 = cache.ler_com(&processo, Some(exe), || relogio.agora());
        assert_eq!(r0.contas[0].janelas[0].minutos, Some(1));
        assert_eq!(r0.contas[0].janelas[1].minutos, None);

        // 59 s: 0 minutos inteiros.
        relogio.avancar_secs(59);
        let r59 = cache.ler_com(&processo, Some(exe), || relogio.agora());
        assert_eq!(r59.contas[0].janelas[0].minutos, Some(1));
        assert_eq!(r59.contas[0].janelas[1].minutos, None);

        // +1 s (60 s total): +1 minuto.
        relogio.avancar_secs(1);
        let r60 = cache.ler_com(&processo, Some(exe), || relogio.agora());
        assert_eq!(r60.contas[0].janelas[0].minutos, Some(2));
        assert_eq!(r60.contas[0].janelas[1].minutos, None);

        // +120 s (180 s total): +3 minutos a partir da captura (sem somar em dobro).
        relogio.avancar_secs(120);
        let r180 = cache.ler_com(&processo, Some(exe), || relogio.agora());
        assert_eq!(r180.contas[0].janelas[0].minutos, Some(4));
        assert_eq!(processo.chamadas.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn indisponivel_nao_fica_em_cache_e_recupera_na_proxima_chamada() {
        struct Recuperavel {
            falhar: std::sync::atomic::AtomicBool,
            chamadas: AtomicUsize,
        }

        impl Processo for Recuperavel {
            fn rodar(
                &self,
                _exe: &Path,
                _args: &[String],
                _prazo: Duration,
            ) -> Result<crate::delegar_contas::Saida, String> {
                self.chamadas.fetch_add(1, Ordering::SeqCst);
                if self.falhar.load(Ordering::SeqCst) {
                    Err("roteador fora".into())
                } else {
                    Ok(saida(""))
                }
            }
        }

        let cache = CacheCotas::new(Duration::from_secs(30));
        let relogio = RelogioFalso::novo();
        let processo = Recuperavel {
            falhar: std::sync::atomic::AtomicBool::new(true),
            chamadas: AtomicUsize::new(0),
        };
        let exe = Path::new("x.exe");

        let r1 = cache.ler_com(&processo, Some(exe), || relogio.agora());
        assert_eq!(r1.estado, "indisponivel");
        assert_eq!(processo.chamadas.load(Ordering::SeqCst), 1);

        // Mesmo sem avançar o relógio, a falha não foi cacheada e a próxima chamada tenta de novo.
        processo
            .falhar
            .store(false, std::sync::atomic::Ordering::SeqCst);
        let r2 = cache.ler_com(&processo, Some(exe), || relogio.agora());
        assert_eq!(r2.estado, "ok");
        assert_eq!(processo.chamadas.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn chamadas_concorrentes_em_cache_frio_coalescem_numa_unica_consulta() {
        use std::sync::{Arc, Barrier};

        struct Bloqueante {
            entrou: Arc<Barrier>,
            liberar: Arc<Barrier>,
            chamadas: AtomicUsize,
        }

        impl Processo for Bloqueante {
            fn rodar(
                &self,
                _exe: &Path,
                args: &[String],
                _prazo: Duration,
            ) -> Result<crate::delegar_contas::Saida, String> {
                self.chamadas.fetch_add(1, Ordering::SeqCst);
                if args.first().map(String::as_str) == Some("accounts") {
                    self.entrou.wait();
                    self.liberar.wait();
                    return Ok(saida(
                        "acc-000000000002  claude  → claude-exemplo-b\n    session=80% livre(current, 1 min)  weekly=13% livre(current, 1 min)\n",
                    ));
                }
                Ok(saida(SUGGEST_CLAUDE))
            }
        }

        let cache = Arc::new(CacheCotas::new(Duration::from_secs(30)));
        let entrou = Arc::new(Barrier::new(2));
        let liberar = Arc::new(Barrier::new(2));
        let processo = Arc::new(Bloqueante {
            entrou: Arc::clone(&entrou),
            liberar: Arc::clone(&liberar),
            chamadas: AtomicUsize::new(0),
        });
        let base = Instant::now();

        let (r1, r2) = std::thread::scope(|s| {
            let c1 = Arc::clone(&cache);
            let p1 = Arc::clone(&processo);
            let t1 = s.spawn(move || c1.ler_com(&*p1, Some(Path::new("x.exe")), || base));

            // Garante que t1 já soltou o mutex e está dentro de `consultar_com`.
            entrou.wait();
            assert!(
                cache.estado.try_lock().is_ok(),
                "o mutex do cache não pode ficar preso durante o subprocesso"
            );

            let c2 = Arc::clone(&cache);
            let p2 = Arc::clone(&processo);
            let t2 = s.spawn(move || c2.ler_com(&*p2, Some(Path::new("x.exe")), || base));

            // Dá um breve instante para t2 entrar na espera do Condvar antes de liberar t1.
            std::thread::sleep(Duration::from_millis(20));
            liberar.wait();

            (t1.join().unwrap(), t2.join().unwrap())
        });

        assert_eq!(r1.estado, "ok");
        assert_eq!(r1, r2);
        // Apenas uma consulta completa: 1 `accounts` + 1 `suggest` (claude) = 2 chamadas.
        assert_eq!(processo.chamadas.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn fixar_conta_em_sequencia_usa_cache_com_zero_subprocessos_e_menos_de_5ms() {
        struct Lento {
            atraso: Duration,
            chamadas: AtomicUsize,
        }

        impl Processo for Lento {
            fn rodar(
                &self,
                _exe: &Path,
                args: &[String],
                _prazo: Duration,
            ) -> Result<crate::delegar_contas::Saida, String> {
                self.chamadas.fetch_add(1, Ordering::SeqCst);
                std::thread::sleep(self.atraso);
                if args.first().map(String::as_str) == Some("accounts") {
                    return Ok(saida(
                        "acc-000000000002  claude  → claude-exemplo-b\n    session=80% livre(current, 1 min)  weekly=13% livre(current, 1 min)\n",
                    ));
                }
                Ok(saida(SUGGEST_CLAUDE))
            }
        }

        let cache = CacheCotas::new(CACHE_TTL);
        let processo = Lento {
            atraso: Duration::from_millis(15),
            chamadas: AtomicUsize::new(0),
        };
        let exe = Path::new("x.exe");

        // Abertura da tela (`proativo_escolha`): cache frio com 1 provedor ativo -> 1 + 1 = 2 subprocessos (antes eram 5).
        let inicio_frio = Instant::now();
        let frio = cache.ler_com(&processo, Some(exe), Instant::now);
        let duracao_fria = inicio_frio.elapsed();
        assert_eq!(frio.estado, "ok");
        assert_eq!(processo.chamadas.load(Ordering::SeqCst), 2);
        assert!(duracao_fria >= Duration::from_millis(15));

        // Trocas repetidas de conta fixada (`proativo_escolha_fixar`) dentro do TTL: 0 subprocessos e < 5 ms.
        let inicio_quente = Instant::now();
        for _ in 0..3 {
            let quente = cache.ler_com(&processo, Some(exe), Instant::now);
            assert_eq!(quente.estado, "ok");
            assert_eq!(quente.contas.len(), 1);
        }
        let duracao_quente = inicio_quente.elapsed();
        assert_eq!(processo.chamadas.load(Ordering::SeqCst), 2);
        assert!(
            duracao_quente < Duration::from_millis(5),
            "cache hit deve responder em menos de 5 ms (levou {duracao_quente:?})"
        );
    }
}
