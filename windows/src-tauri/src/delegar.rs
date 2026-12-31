//! J11: a ferramenta `delegar_codigo`. Um pedido do chat do Lumen abre uma sessão do Claude Code, do
//! Codex ou do Antigravity na pasta de um projeto, pelo mesmo `launch_session` da Nova sessão da ilha.
//! O Antigravity só abre por pedido explícito (`agente: "antigravity"`), na conta logada no agy; o cartão
//! mostra a margem de cada conta pelo OpenUsage (J11.8, `delegar_contas.rs`). O `auto` escolhe só entre
//! Claude Code e Codex.
//!
//! O que fica de fora de propósito:
//! - O texto do pedido nunca passa por shell: vai como argumento do processo (`launch.rs`).
//! - O projeto só vale se estiver na lista de pastas das sessões; fora dela a ferramenta recusa.
//! - O Lumen só abre a sessão. O que o CLI pedir depois continua pedindo no terminal ou na ilha.
//! - O registro guarda só a ferramenta, a hora, o risco e o resultado, nunca o texto do pedido.
//!
//! As decisões são funções puras (`planejar`, `escolher`, `executar` com a abertura injetada) para os
//! testes não abrirem terminal nem CLI.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::cotas::escolha::{
    self, Conta as ContaPolitica, Cota as CotaPolitica, EscolhaConta, FonteCota, Janela,
    ParametrosReserva, Perfil, Provedor, LIMITE_RENOVACAO_PROXIMA_MS,
};
use crate::cotas::fixadas::{self, Fixadas};
use crate::cotas::reserva::{self, ConfigReserva};
use crate::cotas::{Clock, SystemClock};
use crate::delegar_contas::{self, Consulta};
use crate::launch::{self, LaunchAgent, LaunchError, LaunchResult};
use crate::mochi::registry::{ExecutionContext, RiskLevel, ToolDefinition, ToolError, ToolFuture};

pub const ID: &str = "delegar_codigo";
/// Só o chat do Lumen dá esta capacidade (não o MCP dos agentes, nem as rotinas): um CLI aberto
/// pelo Lumen não abre outro sozinho.
pub const CAPABILITY: &str = "delegar_codigo";
/// O pedido inteiro aparece no cartão de clique; por isso o limite é curto.
pub const MAX_PEDIDO: usize = 500;
pub const MAX_PROJETOS: usize = 10;
/// A escolha mostrada no cartão vale por este tempo para a execução (a pessoa tem 108 s para clicar).
const VALIDADE_ESCOLHA: Duration = Duration::from_secs(600);
/// Diferença de folga (pontos de porcentagem) abaixo da qual as duas cotas contam como iguais.
const EMPATE: f64 = 5.0;

// ── A lista de projetos (J11.1) ───────────────────────────────────────────────

/// A lista de pastas das sessões mora na webview (`core/launch.ts`); a ilha manda uma cópia para cá a
/// cada mudança. Aqui ela é revalidada: pasta absoluta, existente, que não seja uma raiz.
fn pasta_valida(p: &str) -> bool {
    launch::valid_folder(p) && Path::new(p).parent().is_some()
}

pub(crate) fn sem_barra_final(p: &str) -> String {
    let t = p.trim();
    if t.len() > 3 {
        t.trim_end_matches(['/', '\\']).to_string()
    } else {
        t.to_string()
    }
}

pub(crate) fn mesma_pasta(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

/// A lista que o Rust aceita: sem barra final, sem repetição, só pastas que passam em `valida`, no
/// máximo 10, na ordem recebida (a mais recente primeiro).
pub fn filtrar_projetos(lista: &[String], valida: impl Fn(&str) -> bool) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for bruto in lista {
        let p = sem_barra_final(bruto);
        if p.is_empty() || !valida(&p) || out.iter().any(|x| mesma_pasta(x, &p)) {
            continue;
        }
        out.push(p);
        if out.len() >= MAX_PROJETOS {
            break;
        }
    }
    out
}

fn nome_da_pasta(p: &str) -> &str {
    crate::session_window::folder_name(p)
}

/// O projeto que o pedido nomeia: o caminho completo ou o nome da pasta (uma só na lista).
/// Devolve sempre o caminho que está na lista, nunca o texto que veio do modelo.
pub fn resolver_projeto(pedido: &str, lista: &[String]) -> Result<String, ToolError> {
    let alvo = sem_barra_final(pedido);
    let nomes = || {
        lista
            .iter()
            .map(|p| nome_da_pasta(p))
            .collect::<Vec<_>>()
            .join(", ")
    };
    if alvo.is_empty() {
        return Err(ToolError::InvalidInput("projeto vazio".into()));
    }
    if let Some(p) = lista.iter().find(|p| mesma_pasta(p, &alvo)) {
        return Ok(p.clone());
    }
    let por_nome: Vec<&String> = lista
        .iter()
        .filter(|p| mesma_pasta(nome_da_pasta(p), &alvo))
        .collect();
    match por_nome.as_slice() {
        [um] => Ok((*um).clone()),
        [] if lista.is_empty() => Err(ToolError::InvalidInput(
            "ainda não há projetos nas sessões; abra uma sessão no projeto primeiro".into(),
        )),
        [] => Err(ToolError::InvalidInput(format!(
            "projeto fora da lista das sessões; projetos disponíveis: {}",
            nomes()
        ))),
        _ => Err(ToolError::InvalidInput(
            "há mais de um projeto com esse nome; use o caminho completo".into(),
        )),
    }
}

static PROJETOS: Mutex<Option<Vec<String>>> = Mutex::new(None);

fn arquivo_projetos() -> PathBuf {
    crate::settings::local_dir().join("delegar-projetos.json")
}

pub fn carregar(path: &Path) -> Vec<String> {
    let lista: Vec<String> = std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    filtrar_projetos(&lista, pasta_valida)
}

pub fn salvar(path: &Path, lista: &[String]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        crate::platform::ensure_private_dir(dir).map_err(|e| e.to_string())?;
    }
    let bytes = serde_json::to_vec(lista).map_err(|e| e.to_string())?;
    crate::tasks::store::write_atomic(path, &bytes)
}

/// A lista de projetos de agora (lida do disco na primeira vez).
pub fn projetos() -> Vec<String> {
    let mut guard = PROJETOS.lock().unwrap_or_else(PoisonError::into_inner);
    guard
        .get_or_insert_with(|| carregar(&arquivo_projetos()))
        .clone()
}

/// A ilha manda a lista das sessões a cada mudança. Chamada pela webview do próprio app.
#[tauri::command]
pub fn delegar_projetos_sincronizar(projetos: Vec<String>) {
    let lista = filtrar_projetos(&projetos, pasta_valida);
    let mut guard = PROJETOS.lock().unwrap_or_else(PoisonError::into_inner);
    if guard.as_ref() == Some(&lista) {
        return;
    }
    if let Err(err) = salvar(&arquivo_projetos(), &lista) {
        crate::log::line(format!("delegar: não guardei a lista de projetos: {err}"));
    }
    *guard = Some(lista);
}

// ── O pedido (J11.1, J11.6) ───────────────────────────────────────────────────

/// O pedido como vai para o CLI: texto literal. Recusa o que o CLI leria como outra coisa que não o
/// pedido: um texto que começa com `-` viraria opção (`--dangerously-skip-permissions`), com `/` um
/// comando, com `!` uma linha de shell e com `#` uma anotação de memória.
pub fn validar_pedido(pedido: &str) -> Result<String, ToolError> {
    if pedido.trim().is_empty() {
        return Err(ToolError::InvalidInput("pedido vazio".into()));
    }
    if pedido.chars().count() > MAX_PEDIDO {
        return Err(ToolError::InvalidInput(format!(
            "pedido acima de {MAX_PEDIDO} caracteres"
        )));
    }
    if pedido.contains('\0') {
        return Err(ToolError::InvalidInput(
            "pedido com caractere inválido".into(),
        ));
    }
    if pedido.starts_with(['-', '/', '!', '#']) {
        return Err(ToolError::InvalidInput(
            "o pedido não pode começar com '-', '/', '!' ou '#'; comece com uma frase".into(),
        ));
    }
    Ok(pedido.to_string())
}

// ── Claude Code ou Codex pela cota (J11.2) ────────────────────────────────────

/// O que se sabe da cota de um agente: porcentagem usada na janela de 5 h e na da semana.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Cota {
    pub sessao: Option<f64>,
    pub semana: Option<f64>,
    /// A leitura é antiga (o app não a recebeu há tempo): não decide nada.
    pub velha: bool,
}

impl Cota {
    /// A folga é o que sobra na janela mais apertada. Sem as duas janelas, ou com leitura velha, não
    /// há folga conhecida (a ausência de leitura nunca vira 0 % nem 100 %).
    pub fn folga(&self) -> Option<f64> {
        if self.velha {
            return None;
        }
        let (a, b) = (self.sessao?, self.semana?);
        if !a.is_finite() || !b.is_finite() {
            return None;
        }
        Some((100.0 - a.max(b)).clamp(0.0, 100.0))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Preferencia {
    Auto,
    Agente(LaunchAgent),
}

impl Preferencia {
    fn de(args: &Value) -> Result<Preferencia, ToolError> {
        match args.get("agente").and_then(Value::as_str).unwrap_or("auto") {
            "auto" => Ok(Preferencia::Auto),
            "claude" => Ok(Preferencia::Agente(LaunchAgent::Claude)),
            "codex" => Ok(Preferencia::Agente(LaunchAgent::Codex)),
            "antigravity" => Ok(Preferencia::Agente(LaunchAgent::Antigravity)),
            _ => Err(ToolError::InvalidInput(
                "agente deve ser auto, claude, codex ou antigravity".into(),
            )),
        }
    }

    fn chave(self) -> &'static str {
        match self {
            Preferencia::Auto => "auto",
            Preferencia::Agente(a) => nome(a),
        }
    }
}

/// O nome do agente como o quadro e o registro o guardam (é o `coucou_agent` que o hook manda).
fn nome(a: LaunchAgent) -> &'static str {
    match a {
        LaunchAgent::Codex => "codex",
        LaunchAgent::Antigravity => "antigravity",
        _ => "claude",
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Escolha {
    pub agente: LaunchAgent,
    pub motivo: &'static str,
}

/// O padrão documentado em empate de cota elegível: o Claude Code.
pub const PADRAO: LaunchAgent = LaunchAgent::Claude;

const CINCO_HORAS_MS: i64 = 5 * 60 * 60 * 1000;
const SEMANA_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// Política compartilhada com o Hub (`escolha_hub.rs`): contas fixadas (`escolha.json`),
/// configuração completa de reserva (`reserva.json`, base + ajuste manual) e relógio.
#[derive(Debug, Clone)]
pub struct PoliticaDelegacao {
    pub fixadas: Fixadas,
    pub reserva: ConfigReserva,
    pub agora_ms: i64,
}

impl PoliticaDelegacao {
    /// Padrão puro para testes e chamadas sem estado do app: nada fixado, reserva padrão de 10%.
    #[allow(dead_code)]
    pub fn padrao() -> Self {
        Self {
            fixadas: Fixadas::default(),
            reserva: ConfigReserva::default(),
            agora_ms: SystemClock.now_ms(),
        }
    }

    /// Política viva configurada pelo dono no Hub (`escolha.json` e `reserva.json`).
    pub fn no_app() -> Self {
        Self {
            fixadas: fixadas::fixadas_no_app(),
            reserva: reserva::config_no_app(),
            agora_ms: SystemClock.now_ms(),
        }
    }
}

fn cota_para_politica(cota: Cota, agora_ms: i64) -> CotaPolitica {
    if cota.velha {
        return CotaPolitica {
            cinco_horas: None,
            semanal: None,
            atualizada_ms: agora_ms,
        };
    }
    let janela = |usado: Option<f64>, prazo_ms: i64| -> Option<Janela> {
        let pct = usado?;
        if !pct.is_finite() || !(0.0..=100.0).contains(&pct) {
            return None;
        }
        let restante = (100.0 - pct).clamp(0.0, 100.0).floor() as u32;
        Some(Janela {
            restante,
            total: 100,
            renova_ms: agora_ms.saturating_add(prazo_ms),
            renova_estimada: true,
            fonte: FonteCota::Confirmada,
        })
    };
    CotaPolitica {
        cinco_horas: janela(cota.sessao, CINCO_HORAS_MS),
        semanal: janela(cota.semana, SEMANA_MS),
        atualizada_ms: agora_ms,
    }
}

fn avaliar_provedor(provedor: Provedor, cota: Cota, politica: &PoliticaDelegacao) -> EscolhaConta {
    let chave = match provedor {
        Provedor::Claude => "claude",
        Provedor::Codex => "codex",
        Provedor::Antigravity => "antigravity",
        Provedor::Grok => "grok",
    };
    let fixada_id = politica.fixadas.conta_de(chave);
    let conta_id = fixada_id.unwrap_or(chave).to_string();
    let conta = ContaPolitica {
        id: conta_id.clone(),
        provedor,
        modelo: String::new(),
        capacidades: Vec::new(),
        privacidade_ok: false,
        disponivel: true,
        fixada: fixada_id.is_some(),
        custo_extra: false,
        custo: None,
    };
    let cota_pol = cota_para_politica(cota, politica.agora_ms);
    let params = ParametrosReserva {
        base: politica.reserva.base,
        ajuste_manual: politica.reserva.ajuste_manual,
        direto: false,
        agora_ms: politica.agora_ms,
        limite_renovacao_ms: LIMITE_RENOVACAO_PROXIMA_MS,
    };
    escolha::escolher_conta_com_reserva(
        provedor,
        Perfil::Curto,
        &[conta],
        &[(conta_id, cota_pol)],
        params,
    )
}

/// Escolhe o agente pela política compartilhada (`fixadas`, `reserva`, `escolher_conta`).
/// Pedido explícito vale (e falha se o CLI não está instalado, sem trocar em silêncio).
/// No automático: respeita conta fixada (nunca troca silenciosamente para outro provedor),
/// exige leitura fresca e conhecida acima do piso de reserva (padrão 10% em `RESERVA_BASE_PADRAO`),
/// e recusa quando nenhum agente elegível tem margem confirmada.
pub fn escolher_com_politica(
    pref: Preferencia,
    disponiveis: &[LaunchAgent],
    claude: Cota,
    codex: Cota,
    politica: &PoliticaDelegacao,
) -> Result<Escolha, ToolError> {
    let tem = |a: LaunchAgent| disponiveis.contains(&a);
    match pref {
        Preferencia::Agente(a) if tem(a) => Ok(Escolha {
            agente: a,
            motivo: "escolha do pedido",
        }),
        Preferencia::Agente(a) => Err(ToolError::PrerequisiteMissing(format!(
            "o {} não está instalado neste computador",
            rotulo(a)
        ))),
        Preferencia::Auto => {
            let tem_claude = tem(LaunchAgent::Claude);
            let tem_codex = tem(LaunchAgent::Codex);
            if !tem_claude && !tem_codex {
                return Err(ToolError::PrerequisiteMissing(
                    "nem o Claude Code nem o Codex estão instalados".into(),
                ));
            }
            let claude_fixado = politica.fixadas.conta_de("claude").is_some();
            let codex_fixado = politica.fixadas.conta_de("codex").is_some();
            if claude_fixado && !codex_fixado {
                if !tem_claude {
                    return Err(ToolError::PrerequisiteMissing(
                        "o Claude Code fixado não está instalado neste computador; não troco de agente"
                            .into(),
                    ));
                }
                let res = avaliar_provedor(Provedor::Claude, claude, politica);
                return if res.conta.is_some() {
                    Ok(Escolha {
                        agente: LaunchAgent::Claude,
                        motivo: "conta fixada pelo dono",
                    })
                } else {
                    Err(ToolError::PrerequisiteMissing(res.motivo))
                };
            }
            if codex_fixado && !claude_fixado {
                if !tem_codex {
                    return Err(ToolError::PrerequisiteMissing(
                        "o Codex fixado não está instalado neste computador; não troco de agente"
                            .into(),
                    ));
                }
                let res = avaliar_provedor(Provedor::Codex, codex, politica);
                return if res.conta.is_some() {
                    Ok(Escolha {
                        agente: LaunchAgent::Codex,
                        motivo: "conta fixada pelo dono",
                    })
                } else {
                    Err(ToolError::PrerequisiteMissing(res.motivo))
                };
            }

            let res_claude =
                tem_claude.then(|| avaliar_provedor(Provedor::Claude, claude, politica));
            let res_codex = tem_codex.then(|| avaliar_provedor(Provedor::Codex, codex, politica));
            let claude_ok = res_claude.as_ref().is_some_and(|r| r.conta.is_some());
            let codex_ok = res_codex.as_ref().is_some_and(|r| r.conta.is_some());

            match (claude_ok, codex_ok) {
                (false, false) => {
                    let motivo = res_claude
                        .or(res_codex)
                        .map(|r| r.motivo)
                        .unwrap_or_else(|| {
                            "nenhum agente com cota confirmada acima da reserva".into()
                        });
                    Err(ToolError::PrerequisiteMissing(motivo))
                }
                (true, false) => Ok(Escolha {
                    agente: LaunchAgent::Claude,
                    motivo: if tem_codex {
                        "o Claude Code tem mais cota sobrando"
                    } else {
                        "só o Claude Code está instalado"
                    },
                }),
                (false, true) => Ok(Escolha {
                    agente: LaunchAgent::Codex,
                    motivo: if tem_claude {
                        "o Codex tem mais cota sobrando"
                    } else {
                        "só o Codex está instalado"
                    },
                }),
                (true, true) => Ok(match (claude.folga(), codex.folga()) {
                    (Some(c), Some(x)) if (c - x).abs() < EMPATE => Escolha {
                        agente: PADRAO,
                        motivo: "cotas parecidas, padrão Claude Code",
                    },
                    (Some(c), Some(x)) if x > c => Escolha {
                        agente: LaunchAgent::Codex,
                        motivo: "o Codex tem mais cota sobrando",
                    },
                    _ => Escolha {
                        agente: LaunchAgent::Claude,
                        motivo: "o Claude Code tem mais cota sobrando",
                    },
                }),
            }
        }
    }
}

/// Escolhe o agente aplicando a política padrão (`RESERVA_BASE_PADRAO` = 10%, recusa cota
/// desconhecida ou velha). Em produção, `planejar` usa `PoliticaDelegacao::no_app()`.
#[allow(dead_code)]
pub fn escolher(
    pref: Preferencia,
    disponiveis: &[LaunchAgent],
    claude: Cota,
    codex: Cota,
) -> Result<Escolha, ToolError> {
    escolher_com_politica(
        pref,
        disponiveis,
        claude,
        codex,
        &PoliticaDelegacao::padrao(),
    )
}

// ── O plano e a execução ──────────────────────────────────────────────────────

/// O que as decisões precisam saber do computador. Em produção vem de `entradas_para()`; nos testes é fixo.
pub struct Entradas {
    pub projetos: Vec<String>,
    pub disponiveis: Vec<LaunchAgent>,
    pub claude: Cota,
    pub codex: Cota,
    /// J11.8: a leitura do OpenUsage das contas agy (só quando o pedido é do Antigravity).
    pub contas: Option<Consulta>,
    /// Política compartilhada do Hub: contas fixadas (`escolha.json`) e reserva (`reserva.json`).
    pub politica: PoliticaDelegacao,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plano {
    pub pasta: String,
    pub projeto: String,
    pub pedido: String,
    pub pref: Preferencia,
    pub escolha: Escolha,
    /// J11.8: só com o Antigravity: o trecho do cartão com a margem das contas agy.
    pub agy: Option<String>,
    /// O modelo da consulta de cota: entra na chave do cartão.
    pub modelo: Option<String>,
    /// L-DU8: abre o agente em modo somente leitura para planejar antes de editar arquivos.
    pub so_planejar: bool,
}

fn texto<'a>(args: &'a Value, campo: &str) -> &'a str {
    args.get(campo).and_then(Value::as_str).unwrap_or("")
}

fn opcional(args: &Value, campo: &str) -> Option<String> {
    let t = texto(args, campo).trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// `modelo` só vale com o Antigravity e é o da consulta de cota (padrão: o da sugestão). `conta` não
/// existe: o agy abre na conta logada, então um pedido de outra conta é recusado para o chat não
/// prometer o que não faz (J11.8, corrigido em 2026-12-11).
fn modelo_agy(args: &Value, pref: Preferencia) -> Result<Option<String>, ToolError> {
    if opcional(args, "conta").is_some() {
        return Err(ToolError::InvalidInput(
            "o agy abre na conta logada no computador; o pedido não escolhe conta. Para trocar de conta, use `agy login`".into(),
        ));
    }
    let modelo = opcional(args, "modelo");
    if pref != Preferencia::Agente(LaunchAgent::Antigravity) {
        if modelo.is_some() {
            return Err(ToolError::InvalidInput(
                "modelo só vale com agente antigravity".into(),
            ));
        }
        return Ok(None);
    }
    if modelo
        .as_deref()
        .is_some_and(|m| !delegar_contas::modelo_valido(m))
    {
        return Err(ToolError::InvalidInput("modelo inválido".into()));
    }
    Ok(Some(modelo.unwrap_or_else(|| {
        delegar_contas::MODELO_PADRAO.to_string()
    })))
}

fn so_planejar_de(args: &Value) -> Result<bool, ToolError> {
    match args.get("so_planejar") {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err(ToolError::InvalidInput(
            "so_planejar deve ser booleano".into(),
        )),
    }
}

pub fn planejar(args: &Value, e: &Entradas) -> Result<Plano, ToolError> {
    let pasta = resolver_projeto(texto(args, "projeto"), &e.projetos)?;
    let pedido = validar_pedido(texto(args, "pedido"))?;
    let pref = Preferencia::de(args)?;
    let modelo = modelo_agy(args, pref)?;
    let so_planejar = so_planejar_de(args)?;
    let escolha = escolher_com_politica(pref, &e.disponiveis, e.claude, e.codex, &e.politica)?;
    let agy = (escolha.agente == LaunchAgent::Antigravity).then(|| {
        e.contas.as_ref().map_or_else(
            || delegar_contas::cartao(&Consulta::Indisponivel("nao_consultada")),
            delegar_contas::cartao,
        )
    });
    Ok(Plano {
        projeto: nome_da_pasta(&pasta).to_string(),
        pasta,
        pedido,
        pref,
        escolha,
        agy,
        modelo,
        so_planejar,
    })
}

fn rotulo(a: LaunchAgent) -> &'static str {
    match a {
        LaunchAgent::Codex => "Codex",
        LaunchAgent::Antigravity => "Antigravity",
        _ => "Claude Code",
    }
}

/// O que o cartão de clique mostra (J11.5): o agente, o projeto e o texto inteiro, numa linha.
pub fn resumo(p: &Plano) -> String {
    let pedido = p.pedido.replace("\r\n", " / ").replace(['\n', '\r'], " / ");
    let quem = if let Some(d) = p
        .agy
        .as_ref()
        .filter(|_| p.escolha.agente == LaunchAgent::Antigravity)
    {
        // O ponto final do trecho some aqui: o cartão continua com "no projeto ...".
        format!("Antigravity · {}", d.trim_end_matches('.'))
    } else if p.pref == Preferencia::Auto {
        format!("{} ({})", rotulo(p.escolha.agente), p.escolha.motivo)
    } else {
        rotulo(p.escolha.agente).to_string()
    };
    let modo = if p.so_planejar { " (só planejar)" } else { "" };
    format!(
        "Abrir {quem}{modo} no projeto \"{}\" com o pedido: \"{pedido}\"",
        p.projeto
    )
}

fn mensagem_de_erro(e: LaunchError) -> &'static str {
    match e {
        LaunchError::InvalidFolder => "a pasta do projeto não existe mais",
        LaunchError::InvalidPrompt => "o pedido tem um caractere que o terminal não aceita",
        LaunchError::AgentUnavailable => "o CLI não está instalado",
        LaunchError::PlanOnlyUnsupported => "este agente não tem modo só planejar",
        LaunchError::TerminalStartFailed => "não consegui abrir o terminal",
    }
}

/// Abre a sessão. `abrir` é o `launch_session` de verdade em produção e um registro nos testes.
pub fn executar(
    p: &Plano,
    abrir: &dyn Fn(&str, &str, LaunchAgent, bool) -> LaunchResult,
) -> Result<Value, ToolError> {
    // O agy abre sempre na conta logada: a abertura é a normal, sem variável de conta (J11.8).
    let r = abrir(&p.pasta, &p.pedido, p.escolha.agente, p.so_planejar);
    if !r.ok {
        let motivo = r
            .error
            .map(mensagem_de_erro)
            .unwrap_or("falha desconhecida");
        return Err(ToolError::ExecutionFailed(motivo.into()));
    }
    let saida = json!({
        "ok": true,
        "agente": nome(p.escolha.agente),
        "projeto": p.projeto,
        "motivo": p.escolha.motivo,
        "so_planejar": p.so_planejar,
        "aviso": "A sessão abriu num terminal. O que o CLI pedir continua pedindo ali, na ilha ou no celular.",
    });
    Ok(saida)
}

/// Um clique do dono no Hub (o quadro de PRs) abre a sessão numa pasta que ele viu na tela. Vale a mesma
/// política de cota e o mesmo limite de texto da ferramenta; o clique na tela é o clique do cartão.
/// Devolve o nome do agente aberto.
pub fn abrir_por_clique(pasta: &str, pedido: &str, agente: &str) -> Result<String, String> {
    let args = json!({ "projeto": pasta, "pedido": pedido, "agente": agente });
    let mut entradas = entradas_para(&args, false);
    entradas.projetos = vec![pasta.to_string()];
    let abrir = || -> Result<String, ToolError> {
        let plano = planejar(&args, &entradas)?;
        executar(&plano, &|pasta, pedido, agente, so_planejar| {
            launch::launch_session(
                pasta.to_string(),
                pedido.to_string(),
                agente,
                Some(so_planejar),
            )
        })?;
        crate::delegar_quadro::abrir(
            nome(plano.escolha.agente),
            &plano.projeto,
            &plano.pasta,
            plano.so_planejar,
        );
        Ok(rotulo(plano.escolha.agente).to_string())
    };
    abrir().map_err(|e| match e {
        ToolError::InvalidInput(m)
        | ToolError::PrerequisiteMissing(m)
        | ToolError::PermissionDenied(m)
        | ToolError::ExecutionFailed(m) => m,
        outro => outro.to_string(),
    })
}

fn verificar(_args: &Value, out: &Value) -> Result<(), ToolError> {
    if out.get("ok") == Some(&json!(true)) && out.get("agente").is_some() {
        Ok(())
    } else {
        Err(ToolError::VerificationFailed("a sessão não abriu".into()))
    }
}

/// J11.6 do registro: só a ferramenta, o agente e o resultado; nunca o pedido nem a pasta. A conta não
/// entra: o agy abre na conta logada, e o Lumen não sabe qual é.
fn audit(args: &Value, res: &Result<Value, ToolError>) -> String {
    let so_planejar = match res {
        Ok(v) => v
            .get("so_planejar")
            .and_then(Value::as_bool)
            .unwrap_or_else(|| {
                args.get("so_planejar")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
            }),
        Err(_) => args
            .get("so_planejar")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    };
    let modo = if so_planejar { " (só planejar)" } else { "" };
    match res {
        Ok(v) => format!(
            "delegar código: sessão aberta com {}{modo}",
            v.get("agente").and_then(Value::as_str).unwrap_or("?")
        ),
        Err(_) => format!("delegar código: falhou{modo}"),
    }
}

// ── O que vem do computador ───────────────────────────────────────────────────

static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn setup(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

/// O app, para avisar o Hub (J11.4).
pub(crate) fn app() -> Option<&'static AppHandle> {
    APP.get()
}

/// As cotas já lidas pelo app (a do Claude vem da linha de status do Claude Code, a do Codex dos
/// arquivos locais dele). Nenhuma leitura nova, nenhum processo: sem leitura, o padrão.
fn cotas() -> (Cota, Cota) {
    let Some(app) = APP.get() else {
        return (Cota::default(), Cota::default());
    };
    let Some(s) = crate::uso_agentes::live_tokens(app) else {
        return (Cota::default(), Cota::default());
    };
    (
        Cota {
            sessao: s.claude_session_pct,
            semana: s.claude_week_pct,
            velha: s.claude_stale,
        },
        Cota {
            sessao: s.codex_session_pct,
            semana: s.codex_week_pct,
            velha: s.codex_stale,
        },
    )
}

/// As mesmas cotas que a delegação usa, para os ajudantes escolherem o agente do mesmo jeito (J12.2).
#[allow(dead_code)]
pub fn cotas_atuais() -> (Cota, Cota) {
    cotas()
}

/// As entradas do planejamento. Só um pedido do Antigravity consulta o OpenUsage (J11.8), e só quando
/// `consultar` é verdadeiro; os outros agentes seguem sem leitura nova.
fn entradas_para(args: &Value, consultar: bool) -> Entradas {
    let (claude, codex) = cotas();
    let disponiveis = launch::launch_agents()
        .into_iter()
        .filter(|s| {
            s.available
                && matches!(
                    s.agent,
                    LaunchAgent::Claude | LaunchAgent::Codex | LaunchAgent::Antigravity
                )
        })
        .map(|s| s.agent)
        .collect();
    let contas = (consultar && texto(args, "agente") == "antigravity").then(|| {
        // Um modelo inválido é recusado em `planejar`; aqui só não se usa para consultar.
        let modelo = opcional(args, "modelo")
            .filter(|m| delegar_contas::modelo_valido(m))
            .unwrap_or_else(|| delegar_contas::MODELO_PADRAO.to_string());
        delegar_contas::consultar(&modelo)
    });
    Entradas {
        projetos: projetos(),
        disponiveis,
        claude,
        codex,
        contas,
        politica: PoliticaDelegacao::no_app(),
    }
}

/// A escolha que o cartão mostrou, para a execução abrir o mesmo agente mesmo que a cota mude no
/// meio do caminho.
struct Mostrada {
    chave: String,
    agente: LaunchAgent,
    agy: Option<String>,
    quando: Instant,
}

static MOSTRADA: Mutex<Option<Mostrada>> = Mutex::new(None);

fn chave(p: &Plano) -> String {
    // O modelo e `so_planejar` entram na chave: mudar qualquer um não herda a escolha mostrada.
    format!(
        "{}\u{0}{}\u{0}{}\u{0}{}\u{0}{}",
        p.pasta,
        p.pedido,
        p.pref.chave(),
        p.modelo.as_deref().unwrap_or(""),
        if p.so_planejar { "1" } else { "0" }
    )
}

/// A escolha mostrada vale para este plano: a chave bate e ainda não passou o prazo.
fn mostrada_vale(p: &Plano, mostrada: Option<&Mostrada>, agora: Instant) -> bool {
    mostrada
        .is_some_and(|m| m.chave == chave(p) && agora.duration_since(m.quando) < VALIDADE_ESCOLHA)
}

/// Troca o agente e o trecho do cartão do plano pelo que foi mostrado, se a escolha ainda vale.
fn aplicar_mostrada(mut p: Plano, mostrada: Option<&Mostrada>, agora: Instant) -> Plano {
    if let Some(m) = mostrada.filter(|m| mostrada_vale(&p, Some(m), agora)) {
        p.escolha.agente = m.agente;
        if let Some(t) = &m.agy {
            p.agy = Some(t.clone());
        }
    }
    p
}

fn dry_run(args: &Value) -> Result<String, ToolError> {
    let plano = planejar(args, &entradas_para(args, true))?;
    *MOSTRADA.lock().unwrap_or_else(PoisonError::into_inner) = Some(Mostrada {
        chave: chave(&plano),
        agente: plano.escolha.agente,
        agy: plano.agy.clone(),
        quando: Instant::now(),
    });
    Ok(resumo(&plano))
}

/// O plano da execução. Se o cartão mostrado ainda vale para este pedido, reaproveita a margem dele e
/// não consulta o roteador de novo (J11.8: uma consulta por cartão). Senão, consulta.
fn plano_da_execucao(args: &Value) -> Result<Plano, ToolError> {
    let agora = Instant::now();
    let sem_consulta = planejar(args, &entradas_para(args, false))?;
    {
        let m = MOSTRADA.lock().unwrap_or_else(PoisonError::into_inner);
        if mostrada_vale(&sem_consulta, m.as_ref(), agora) {
            return Ok(aplicar_mostrada(sem_consulta, m.as_ref(), agora));
        }
    }
    planejar(args, &entradas_para(args, true))
}

fn exec(args: Value, ctx: ExecutionContext) -> ToolFuture {
    Box::pin(async move {
        if ctx.is_cancelled() {
            return Err(ToolError::Cancelled);
        }
        tokio::task::spawn_blocking(move || {
            if ctx.is_cancelled() {
                return Err(ToolError::Cancelled);
            }
            let plano = plano_da_execucao(&args)?;
            if ctx.is_cancelled() {
                return Err(ToolError::Cancelled);
            }
            let saida = executar(&plano, &|pasta, pedido, agente, so_planejar| {
                launch::launch_session(
                    pasta.to_string(),
                    pedido.to_string(),
                    agente,
                    Some(so_planejar),
                )
            })?;
            // J11.4: a sessão aberta vira um cartão "Em andamento" no kanban (agente e projeto, nunca o pedido).
            crate::delegar_quadro::abrir(
                nome(plano.escolha.agente),
                &plano.projeto,
                &plano.pasta,
                plano.so_planejar,
            );
            Ok(saida)
        })
        .await
        .map_err(|_| ToolError::ExecutionFailed("a abertura da sessão foi interrompida".into()))?
    })
}

pub fn tool() -> ToolDefinition {
    ToolDefinition {
        id: ID,
        description: "Abre uma sessão do Claude Code, do Codex ou do Antigravity num projeto do dono, com o pedido de código escrito por ele. O projeto é o nome (ou o caminho) de uma pasta das sessões do dono; fora dessa lista a ferramenta recusa. 'agente': auto (padrão, pela cota, só entre Claude Code e Codex), claude, codex ou antigravity (só quando o dono pede). 'so_planejar': opcional (booleano, padrão false); quando true, abre o agente em modo somente leitura para planejar antes de editar arquivos. Com antigravity, o agy abre na conta logada no computador (não dá para escolher outra conta aqui); o cartão mostra a margem das contas agy pelo OpenUsage. O pedido não pode começar com '-', '/', '!' ou '#'. O dono vê o projeto e o texto e clica antes de abrir. Você não aprova nada que o CLI pedir depois.",
        input_schema: json!({
            "type": "object",
            "properties": {
                "projeto": {"type": "string", "minLength": 1, "maxLength": 260},
                "pedido": {"type": "string", "minLength": 1, "maxLength": MAX_PEDIDO},
                "agente": {"type": "string", "enum": ["auto", "claude", "codex", "antigravity"]},
                "modelo": {"type": "string", "minLength": 1, "maxLength": 64},
                "so_planejar": {"type": "boolean"}
            },
            "required": ["projeto", "pedido"],
            "additionalProperties": false
        }),
        risk: RiskLevel::Medium,
        timeout: Duration::from_secs(15),
        check_availability: |ctx| {
            ctx.require_chat_or_routine_capability(
                CAPABILITY,
                crate::mochi::registry::ROUTINE_CAP_DELEGATE,
            )
        },
        dry_run,
        execute: exec,
        verify: verificar,
        audit_summary: audit,
    }
}

pub fn register(registry: &mut crate::mochi::registry::ToolRegistry) {
    registry
        .register_and_enable(tool())
        .expect("definição de delegar código deve ser válida");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mochi::registry::ToolContext;
    use std::cell::RefCell;

    fn lista() -> Vec<String> {
        vec![
            "C:\\sint\\app-um".into(),
            "C:\\sint\\app-dois".into(),
            "D:\\outro\\app-um".into(),
        ]
    }

    fn entradas_fixas(claude: Cota, codex: Cota, disp: &[LaunchAgent]) -> Entradas {
        Entradas {
            projetos: vec!["C:\\sint\\site".into(), "C:\\sint\\api".into()],
            disponiveis: disp.to_vec(),
            claude,
            codex,
            contas: None,
            politica: PoliticaDelegacao::padrao(),
        }
    }

    fn ambos() -> Vec<LaunchAgent> {
        vec![LaunchAgent::Claude, LaunchAgent::Codex]
    }

    fn cota(sessao: f64, semana: f64) -> Cota {
        Cota {
            sessao: Some(sessao),
            semana: Some(semana),
            velha: false,
        }
    }

    #[test]
    fn a_ferramenta_e_de_risco_medio_e_so_existe_no_chat_do_lumen() {
        let def = tool();
        assert_eq!(def.risk, RiskLevel::Medium);
        let mut reg = crate::mochi::registry::ToolRegistry::new();
        register(&mut reg);
        assert!(reg.list_available(&ToolContext::new()).is_empty());
        // O chat comum (J10) tem a capacidade `perguntar`, mas não esta: rotinas não abrem sessões.
        let so_perguntar =
            ToolContext::new().with_capability(crate::mochi::chat_bridge::ASK_CAPABILITY);
        assert!(reg.list_available(&so_perguntar).is_empty());
        let chat = ToolContext::new().with_capability(CAPABILITY);
        let tools = reg.list_available(&chat);
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].id, ID);
        assert_eq!(tools[0].risk, RiskLevel::Medium);
        assert!(reg.get_if_available(ID, &ToolContext::new()).is_err());
    }

    #[test]
    fn a_ferramenta_entra_no_registro_padrao_com_risco_medio() {
        let reg = crate::mochi::registry::ToolRegistry::with_default_tools();
        let def = reg.definition(ID).expect("registrada e habilitada");
        assert_eq!(def.risk, RiskLevel::Medium);
    }

    #[test]
    fn projeto_fora_da_lista_e_recusado() {
        let l = lista();
        assert_eq!(
            resolver_projeto("app-dois", &l).unwrap(),
            "C:\\sint\\app-dois"
        );
        assert_eq!(
            resolver_projeto("C:\\sint\\app-um", &l).unwrap(),
            "C:\\sint\\app-um"
        );
        for fora in [
            "outro",
            "C:\\Windows",
            "C:\\sint\\app-um\\..\\..\\Windows",
            "..",
            "C:\\sint",
            "app-tres",
        ] {
            let err = resolver_projeto(fora, &l).unwrap_err();
            assert!(matches!(err, ToolError::InvalidInput(_)), "{fora}");
        }
        // Mais de uma pasta com o mesmo nome: pede o caminho completo, não adivinha.
        assert!(
            matches!(resolver_projeto("app-um", &l), Err(ToolError::InvalidInput(m)) if m.contains("mais de um"))
        );
        // A recusa lista só nomes de pasta.
        let Err(ToolError::InvalidInput(m)) = resolver_projeto("x", &l) else {
            panic!()
        };
        assert!(m.contains("app-dois") && !m.contains("C:\\"));
        // Lista vazia: nada abre.
        assert!(resolver_projeto("app-um", &[]).is_err());
    }

    #[test]
    fn o_projeto_aceito_e_sempre_o_da_lista_nao_o_texto_do_modelo() {
        let l = vec!["C:\\sint\\App".to_string()];
        // Só a caixa difere no Windows; o caminho devolvido é o da lista.
        if cfg!(windows) {
            assert_eq!(
                resolver_projeto("c:\\SINT\\app\\", &l).unwrap(),
                "C:\\sint\\App"
            );
        }
    }

    #[test]
    fn a_lista_recebida_da_ilha_e_revalidada() {
        let entrada: Vec<String> = [
            "C:\\sint\\a",
            "C:\\sint\\a\\",
            "C:\\sint\\b",
            "relativa\\c",
            "",
            "C:\\sint\\inexistente",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let existe = |p: &str| p != "C:\\sint\\inexistente" && p.starts_with("C:");
        let l = filtrar_projetos(&entrada, existe);
        if cfg!(windows) {
            assert_eq!(l, ["C:\\sint\\a", "C:\\sint\\b"]);
        }
        let muitas: Vec<String> = (0..30).map(|i| format!("/sint/p{i}")).collect();
        assert_eq!(filtrar_projetos(&muitas, |_| true).len(), MAX_PROJETOS);
        assert!(!pasta_valida("C:\\"));
        assert!(!pasta_valida("/"));
        assert!(!pasta_valida("relativa"));
    }

    #[test]
    fn a_lista_persiste_e_volta_filtrada() {
        let dir = std::env::temp_dir().join(format!("lumen-delegar-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let existente = dir.to_string_lossy().into_owned();
        let arquivo = dir.join("projetos.json");
        salvar(&arquivo, &[existente.clone(), "/nao/existe/mais".into()]).unwrap();
        assert_eq!(carregar(&arquivo), vec![existente]);
        assert!(carregar(&dir.join("sumiu.json")).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pedido_com_prefixo_de_opcao_ou_comando_e_recusado() {
        for ruim in [
            "--dangerously-skip-permissions corrige",
            "-p oi",
            "/login",
            "!del tudo",
            "# lembrar isto",
            "",
            "   ",
            "a\0b",
        ] {
            assert!(validar_pedido(ruim).is_err(), "{ruim:?}");
        }
        assert!(validar_pedido(&"a".repeat(MAX_PEDIDO + 1)).is_err());
        assert!(validar_pedido(&"a".repeat(MAX_PEDIDO)).is_ok());
        // Aspas, ponto e vírgula, & | %VAR% $(…) e quebra de linha são texto, não problema.
        let hostil = "corrige \"isso\"; & | ^ %PATH% $(whoami) `x`\nsegunda linha 你好";
        assert_eq!(validar_pedido(hostil).unwrap(), hostil);
    }

    #[test]
    fn pedido_explicito_vale_e_cli_ausente_nao_troca_de_agente() {
        let sem_cota = Cota::default();
        let e = escolher(
            Preferencia::Agente(LaunchAgent::Codex),
            &ambos(),
            sem_cota,
            sem_cota,
        )
        .unwrap();
        assert_eq!(e.agente, LaunchAgent::Codex);
        let err = escolher(
            Preferencia::Agente(LaunchAgent::Codex),
            &[LaunchAgent::Claude],
            sem_cota,
            sem_cota,
        )
        .unwrap_err();
        assert!(matches!(err, ToolError::PrerequisiteMissing(_)));
    }

    #[test]
    fn automatico_escolhe_o_de_mais_folga_respeita_reserva_e_recusa_cota_velha_ou_desconhecida() {
        let a = |c, x| escolher(Preferencia::Auto, &ambos(), c, x).unwrap().agente;
        // Claude abaixo da reserva (5 % sobrando <= 10 %), Codex folgado.
        assert_eq!(a(cota(10.0, 95.0), cota(20.0, 30.0)), LaunchAgent::Codex);
        // Codex mais apertado, ambos acima da reserva.
        assert_eq!(a(cota(10.0, 20.0), cota(70.0, 30.0)), LaunchAgent::Claude);
        // Diferença pequena é empate: padrão.
        assert_eq!(a(cota(40.0, 40.0), cota(37.0, 38.0)), PADRAO);
        // Claude sem leitura e Codex com leitura boa: escolhe Codex (não inventa saldo para Claude).
        assert_eq!(a(Cota::default(), cota(10.0, 10.0)), LaunchAgent::Codex);
        // Codex com leitura velha e Claude bom: escolhe Claude.
        assert_eq!(
            a(
                cota(10.0, 10.0),
                Cota {
                    velha: true,
                    ..cota(0.0, 0.0)
                }
            ),
            LaunchAgent::Claude
        );
        // Ambos sem leitura, velhos ou com janela faltando: recusa (nunca assume saldo desconhecido).
        assert!(matches!(
            escolher(
                Preferencia::Auto,
                &ambos(),
                Cota::default(),
                Cota::default(),
            ),
            Err(ToolError::PrerequisiteMissing(_))
        ));
        assert!(matches!(
            escolher(
                Preferencia::Auto,
                &ambos(),
                Cota {
                    velha: true,
                    ..cota(10.0, 10.0)
                },
                Cota {
                    sessao: Some(10.0),
                    semana: None,
                    velha: false,
                },
            ),
            Err(ToolError::PrerequisiteMissing(_))
        ));
        // Ambos no piso da reserva padrão de 10 % (90 % usado = 10 % restante <= 10 %): recusa.
        assert!(matches!(
            escolher(
                Preferencia::Auto,
                &ambos(),
                cota(90.0, 20.0),
                cota(20.0, 90.0),
            ),
            Err(ToolError::PrerequisiteMissing(_))
        ));
    }

    #[test]
    fn automatico_honra_conta_fixada_e_reserva_configurada_sem_trocar_em_silencio() {
        let mut pol = PoliticaDelegacao::padrao();
        pol.fixadas = Fixadas::default().com("codex", Some("codex-principal"));
        pol.reserva = ConfigReserva {
            base: 25,
            ajuste_manual: None,
        };
        // Mesmo com Claude muito mais folgado, Codex fixado acima da reserva de 25 % (40 % livre) vence.
        let ok = escolher_com_politica(
            Preferencia::Auto,
            &ambos(),
            cota(5.0, 5.0),
            cota(60.0, 60.0),
            &pol,
        )
        .unwrap();
        assert_eq!(ok.agente, LaunchAgent::Codex);
        assert_eq!(ok.motivo, "conta fixada pelo dono");
        // Quando o Codex fixado cai para o piso da reserva de 25 % (75 % usado = 25 % restante),
        // recusa em vez de trocar silenciosamente para o Claude.
        assert!(matches!(
            escolher_com_politica(
                Preferencia::Auto,
                &ambos(),
                cota(5.0, 5.0),
                cota(75.0, 20.0),
                &pol,
            ),
            Err(ToolError::PrerequisiteMissing(_))
        ));
    }

    #[test]
    fn automatico_aplica_uso_intenso_e_ajuste_manual_da_reserva() {
        // 88 % usado na janela de 5 h = 12 % restante (<= 30 %, uso intenso).
        // Com reserva fixa de 10 % passaria (12 > 10), mas com reserva dinâmica D13 (direto=false)
        // o uso intenso sobe a reserva efetiva para 15 % e recusa.
        let apertada = cota(88.0, 20.0);
        let base_10 = PoliticaDelegacao {
            fixadas: Fixadas::default(),
            reserva: ConfigReserva {
                base: 10,
                ajuste_manual: None,
            },
            agora_ms: SystemClock.now_ms(),
        };
        let conta_pol = ContaPolitica {
            id: "claude".to_string(),
            provedor: Provedor::Claude,
            modelo: String::new(),
            capacidades: Vec::new(),
            privacidade_ok: false,
            disponivel: true,
            fixada: false,
            custo_extra: false,
            custo: None,
        };
        let cota_pol = cota_para_politica(apertada, base_10.agora_ms);
        assert!(
            escolha::escolher_conta_com_reserva(
                Provedor::Claude,
                Perfil::Curto,
                &[conta_pol],
                &[("claude".to_string(), cota_pol)],
                escolha::ParametrosReserva {
                    base: 10,
                    ajuste_manual: Some(10),
                    direto: false,
                    agora_ms: base_10.agora_ms,
                    limite_renovacao_ms: escolha::LIMITE_RENOVACAO_PROXIMA_MS,
                },
            )
            .conta
            .is_some(),
            "com reserva base fixa 10 %, 12 % restante passava"
        );
        assert!(
            matches!(
                escolher_com_politica(
                    Preferencia::Auto,
                    &[LaunchAgent::Claude],
                    apertada,
                    Cota::default(),
                    &base_10,
                ),
                Err(ToolError::PrerequisiteMissing(_))
            ),
            "com uso intenso (reserva efetiva 15 %) e direto=false, 12 % deve ser recusado"
        );

        // Ajuste manual = 10 substitui o uso intenso e a mesma cota volta a passar.
        let manual_10 = PoliticaDelegacao {
            reserva: ConfigReserva {
                base: 10,
                ajuste_manual: Some(10),
            },
            ..base_10.clone()
        };
        assert_eq!(
            escolher_com_politica(
                Preferencia::Auto,
                &[LaunchAgent::Claude],
                apertada,
                Cota::default(),
                &manual_10,
            )
            .unwrap()
            .agente,
            LaunchAgent::Claude
        );

        // Ajuste manual = 60 recusa uma cota com 50 % livre que passaria com base 10.
        let folgada = cota(50.0, 50.0);
        assert!(escolher_com_politica(
            Preferencia::Auto,
            &[LaunchAgent::Claude],
            folgada,
            Cota::default(),
            &base_10,
        )
        .is_ok());
        let manual_60 = PoliticaDelegacao {
            reserva: ConfigReserva {
                base: 10,
                ajuste_manual: Some(60),
            },
            ..base_10
        };
        assert!(matches!(
            escolher_com_politica(
                Preferencia::Auto,
                &[LaunchAgent::Claude],
                folgada,
                Cota::default(),
                &manual_60,
            ),
            Err(ToolError::PrerequisiteMissing(_))
        ));
    }

    #[test]
    fn automatico_com_um_so_cli_instalado_usa_esse_com_cota_valida_e_sem_nenhum_recusa() {
        let boa = cota(20.0, 20.0);
        assert_eq!(
            escolher(Preferencia::Auto, &[LaunchAgent::Codex], boa, boa)
                .unwrap()
                .agente,
            LaunchAgent::Codex
        );
        assert_eq!(
            escolher(Preferencia::Auto, &[LaunchAgent::Claude], boa, boa)
                .unwrap()
                .agente,
            LaunchAgent::Claude
        );
        assert!(escolher(Preferencia::Auto, &[], boa, boa).is_err());
    }

    #[test]
    fn o_plano_mostra_agente_projeto_e_texto_inteiro_no_cartao() {
        let e = entradas_fixas(cota(10.0, 95.0), cota(5.0, 5.0), &ambos());
        let p = planejar(
            &json!({"projeto": "api", "pedido": "corrige o bug do login\nsem mexer no resto"}),
            &e,
        )
        .unwrap();
        assert_eq!(p.escolha.agente, LaunchAgent::Codex);
        let r = resumo(&p);
        assert!(r.contains("Codex"), "{r}");
        assert!(r.contains("\"api\""), "{r}");
        assert!(
            r.contains("corrige o bug do login / sem mexer no resto"),
            "{r}"
        );
        assert!(
            !r.contains("C:\\"),
            "o cartão mostra o nome do projeto, não o caminho: {r}"
        );
        assert!(!r.contains('\n'));
        // Pedido explícito não mostra o motivo da cota.
        let p = planejar(
            &json!({"projeto": "api", "pedido": "oi", "agente": "claude"}),
            &e,
        )
        .unwrap();
        assert!(!resumo(&p).contains("cota"));
    }

    #[test]
    fn projeto_fora_da_lista_ou_pedido_ruim_nao_chegam_a_abrir_nada() {
        let e = entradas_fixas(cota(20.0, 20.0), cota(20.0, 20.0), &ambos());
        let abertos: RefCell<Vec<String>> = RefCell::new(Vec::new());
        let abrir = |pasta: &str, _: &str, _: LaunchAgent, _: bool| {
            abertos.borrow_mut().push(pasta.to_string());
            LaunchResult {
                ok: true,
                error: None,
            }
        };
        for args in [
            json!({"projeto": "financeiro", "pedido": "oi"}),
            json!({"projeto": "C:\\Windows\\System32", "pedido": "oi"}),
            json!({"projeto": "site", "pedido": "--help"}),
            json!({"projeto": "site", "pedido": "oi", "agente": "hermes"}),
        ] {
            match planejar(&args, &e) {
                Err(_) => {}
                Ok(p) => panic!("aceitou {args}: {p:?}"),
            }
        }
        let p = planejar(&json!({"projeto": "site", "pedido": "oi"}), &e).unwrap();
        executar(&p, &abrir).unwrap();
        assert_eq!(*abertos.borrow(), ["C:\\sint\\site"]);
    }

    #[test]
    fn executar_entrega_o_pedido_identico_ao_launch() {
        let e = entradas_fixas(cota(20.0, 20.0), cota(20.0, 20.0), &ambos());
        let hostil = "corrige \"a\"; b & c | d ^ %PATH% $(whoami) `x`\nlinha 2 áé你好";
        let p = planejar(&json!({"projeto": "site", "pedido": hostil}), &e).unwrap();
        let visto: RefCell<Option<(String, String, LaunchAgent, bool)>> = RefCell::new(None);
        let r = executar(&p, &|pasta, pedido, agente, so_planejar| {
            *visto.borrow_mut() = Some((pasta.into(), pedido.into(), agente, so_planejar));
            LaunchResult {
                ok: true,
                error: None,
            }
        })
        .unwrap();
        let (pasta, pedido, agente, so_planejar) = visto.into_inner().unwrap();
        assert_eq!(
            (pasta.as_str(), pedido.as_str(), agente, so_planejar),
            ("C:\\sint\\site", hostil, LaunchAgent::Claude, false)
        );
        assert!(verificar(&json!({}), &r).is_ok());
        assert_eq!(r["agente"], "claude");
    }

    #[test]
    fn falha_ao_abrir_vira_erro_e_nao_passa_na_verificacao() {
        let e = entradas_fixas(cota(20.0, 20.0), cota(20.0, 20.0), &ambos());
        let p = planejar(&json!({"projeto": "site", "pedido": "oi"}), &e).unwrap();
        for erro in [
            LaunchError::InvalidFolder,
            LaunchError::InvalidPrompt,
            LaunchError::AgentUnavailable,
            LaunchError::PlanOnlyUnsupported,
            LaunchError::TerminalStartFailed,
        ] {
            let r = executar(&p, &|_, _, _, _| LaunchResult {
                ok: false,
                error: Some(erro),
            });
            assert!(matches!(r, Err(ToolError::ExecutionFailed(_))));
        }
        assert!(verificar(&json!({}), &json!({"ok": false})).is_err());
    }

    #[test]
    fn o_registro_nao_guarda_o_pedido_nem_a_pasta() {
        let args =
            json!({"projeto": "C:\\sint\\segredo", "pedido": "troca a senha 1234 do cliente"});
        let ok = audit(
            &args,
            &Ok(json!({"ok": true, "agente": "codex", "projeto": "segredo"})),
        );
        let falha = audit(
            &args,
            &Err(ToolError::ExecutionFailed(
                "troca a senha 1234 do cliente".into(),
            )),
        );
        for linha in [ok, falha] {
            assert!(
                !linha.contains("senha")
                    && !linha.contains("1234")
                    && !linha.contains("segredo")
                    && !linha.contains("C:\\"),
                "{linha}"
            );
        }
    }

    #[test]
    fn o_cartao_mostrado_manda_na_execucao() {
        let e = entradas_fixas(cota(10.0, 95.0), cota(5.0, 5.0), &ambos());
        let args = json!({"projeto": "site", "pedido": "oi"});
        let mostrado = planejar(&args, &e).unwrap();
        assert_eq!(mostrado.escolha.agente, LaunchAgent::Codex);
        let m = Mostrada {
            chave: chave(&mostrado),
            agente: mostrado.escolha.agente,
            agy: None,
            quando: Instant::now(),
        };
        // A cota virou: agora o Claude teria mais folga, mas o cartão disse Codex.
        let virou = entradas_fixas(cota(5.0, 5.0), cota(10.0, 95.0), &ambos());
        let agora = planejar(&args, &virou).unwrap();
        assert_eq!(agora.escolha.agente, LaunchAgent::Claude);
        assert_eq!(
            aplicar_mostrada(agora.clone(), Some(&m), Instant::now())
                .escolha
                .agente,
            LaunchAgent::Codex
        );
        // Outro pedido não herda a escolha.
        let outro = planejar(&json!({"projeto": "site", "pedido": "outra coisa"}), &virou).unwrap();
        assert_eq!(
            aplicar_mostrada(outro, Some(&m), Instant::now())
                .escolha
                .agente,
            LaunchAgent::Claude
        );
        // Escolha antiga demais não vale.
        let depois = Instant::now() + VALIDADE_ESCOLHA + Duration::from_secs(1);
        assert_eq!(
            aplicar_mostrada(agora, Some(&m), depois).escolha.agente,
            LaunchAgent::Claude
        );
    }

    // ── J11.7: o Antigravity só abre por pedido explícito ──────────────────────

    fn tres() -> Vec<LaunchAgent> {
        vec![
            LaunchAgent::Claude,
            LaunchAgent::Codex,
            LaunchAgent::Antigravity,
        ]
    }

    #[test]
    fn antigravity_so_abre_por_pedido_explicito_e_o_auto_nunca_o_escolhe() {
        let sem_cota = Cota::default();
        let e = escolher(
            Preferencia::Agente(LaunchAgent::Antigravity),
            &tres(),
            sem_cota,
            sem_cota,
        )
        .unwrap();
        assert_eq!(
            (e.agente, e.motivo),
            (LaunchAgent::Antigravity, "escolha do pedido")
        );
        // Sem o CLI, falha dizendo qual, sem trocar de agente em silêncio.
        let err = escolher(
            Preferencia::Agente(LaunchAgent::Antigravity),
            &ambos(),
            sem_cota,
            sem_cota,
        )
        .unwrap_err();
        assert!(matches!(err, ToolError::PrerequisiteMissing(m) if m.contains("Antigravity")));
        // O automático ignora o Antigravity, mesmo com cotas válidas.
        for (c, x) in [
            (cota(10.0, 10.0), cota(80.0, 80.0)),
            (cota(80.0, 80.0), cota(10.0, 10.0)),
            (cota(1.0, 1.0), cota(1.0, 1.0)),
        ] {
            let a = escolher(Preferencia::Auto, &tres(), c, x).unwrap().agente;
            assert!(
                matches!(a, LaunchAgent::Claude | LaunchAgent::Codex),
                "{a:?}"
            );
        }
        // Só o Antigravity instalado: o automático recusa em vez de abri-lo.
        assert!(matches!(
            escolher(
                Preferencia::Auto,
                &[LaunchAgent::Antigravity],
                sem_cota,
                sem_cota
            ),
            Err(ToolError::PrerequisiteMissing(_))
        ));
        assert_eq!(
            Preferencia::de(&json!({"agente": "antigravity"})).unwrap(),
            Preferencia::Agente(LaunchAgent::Antigravity)
        );
        assert!(Preferencia::de(&json!({"agente": "hermes"})).is_err());
        assert_eq!(
            tool().input_schema["properties"]["agente"]["enum"],
            json!(["auto", "claude", "codex", "antigravity"])
        );
    }

    #[test]
    fn delegar_com_antigravity_mostra_o_cartao_e_abre_o_mesmo_agente() {
        let e = entradas_fixas(Cota::default(), Cota::default(), &tres());
        let p = planejar(
            &json!({"projeto": "site", "pedido": "corrige o login", "agente": "antigravity"}),
            &e,
        )
        .unwrap();
        assert_eq!(p.escolha.agente, LaunchAgent::Antigravity);
        let r = resumo(&p);
        assert!(
            r.contains("Antigravity") && r.contains("\"site\"") && r.contains("corrige o login"),
            "{r}"
        );
        assert!(
            r.contains("Antigravity · abre na conta logada no agy") && !r.contains("C:\\"),
            "{r}"
        );
        let visto: RefCell<Vec<(String, LaunchAgent)>> = RefCell::new(Vec::new());
        let saida = executar(&p, &|pasta, _, agente, _| {
            visto.borrow_mut().push((pasta.into(), agente));
            LaunchResult {
                ok: true,
                error: None,
            }
        })
        .unwrap();
        assert_eq!(
            *visto.borrow(),
            [("C:\\sint\\site".to_string(), LaunchAgent::Antigravity)]
        );
        assert_eq!(saida["agente"], "antigravity");
        assert!(verificar(&json!({}), &saida).is_ok());
        assert_eq!(
            audit(&json!({}), &Ok(saida)),
            "delegar código: sessão aberta com antigravity"
        );
    }

    #[test]
    fn o_pedido_hostil_chega_intacto_ao_antigravity_e_o_perigoso_e_recusado() {
        let e = entradas_fixas(Cota::default(), Cota::default(), &tres());
        let hostil = "corrige \"a\"; b & c | d ^ %PATH% $(whoami) `x`\nlinha 2 áé你好";
        let p = planejar(
            &json!({"projeto": "site", "pedido": hostil, "agente": "antigravity"}),
            &e,
        )
        .unwrap();
        let visto: RefCell<Option<String>> = RefCell::new(None);
        executar(&p, &|_, pedido, _, _| {
            *visto.borrow_mut() = Some(pedido.to_string());
            LaunchResult {
                ok: true,
                error: None,
            }
        })
        .unwrap();
        assert_eq!(visto.into_inner().as_deref(), Some(hostil));
        // Com o Antigravity valem as mesmas recusas: `-i`, `--help`, `/`, `!` e `#` no começo.
        for ruim in [
            "-i outra coisa",
            "--help",
            "/login",
            "!del tudo",
            "# lembrar",
        ] {
            let r = planejar(
                &json!({"projeto": "site", "pedido": ruim, "agente": "antigravity"}),
                &e,
            );
            assert!(matches!(r, Err(ToolError::InvalidInput(_))), "{ruim}");
        }
        assert!(planejar(
            &json!({"projeto": "financeiro", "pedido": "oi", "agente": "antigravity"}),
            &e
        )
        .is_err());
    }

    // ── J11.8: o cartão do Antigravity mostra a margem das contas; o agy abre na conta logada ──

    const COM_RECOMENDACAO: &str = r#"{
        "recommendation": {"alias":"agy-shiny","providerInstanceId":"antigravity_agyshiny","reason":"40% livre na semana"},
        "alternatives": [],
        "rejected": [{"alias":"agy-tayne","providerInstanceId":"antigravity_agytayne","reason":"semana 98% usada"}]
    }"#;
    const SEM_MARGEM: &str = r#"{
        "recommendation": null,
        "noRecommendation": {"code":"no_candidates"},
        "rejected": [{"alias":"agy-fael","providerInstanceId":"antigravity","reason":"semana 0%"}]
    }"#;

    fn consulta(json: &str) -> Consulta {
        delegar_contas::ler_sugestao(&delegar_contas::Saida {
            codigo: Some(0),
            stdout: json.as_bytes().to_vec(),
        })
    }

    fn entradas_agy(contas: Option<Consulta>) -> Entradas {
        Entradas {
            projetos: vec!["C:\\sint\\site".into(), "C:\\sint\\api".into()],
            disponiveis: tres(),
            claude: Cota::default(),
            codex: Cota::default(),
            contas,
            politica: PoliticaDelegacao::padrao(),
        }
    }

    fn pedido_agy(extra: Value) -> Value {
        let mut args =
            json!({"projeto": "site", "pedido": "corrige o login", "agente": "antigravity"});
        args.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        args
    }

    #[test]
    fn modelo_so_vale_com_o_antigravity_e_conta_e_recusada_em_todos_os_agentes() {
        let e = entradas_agy(None);
        for args in [
            json!({"projeto": "site", "pedido": "oi", "modelo": "gemini-3-flash"}),
            json!({"projeto": "site", "pedido": "oi", "agente": "claude", "modelo": "gemini-3-flash"}),
            json!({"projeto": "site", "pedido": "oi", "agente": "antigravity", "modelo": "gemini 3"}),
            json!({"projeto": "site", "pedido": "oi", "agente": "antigravity", "conta": "agy-tayne"}),
            json!({"projeto": "site", "pedido": "oi", "agente": "claude", "conta": "agy-tayne"}),
        ] {
            assert!(
                matches!(planejar(&args, &e), Err(ToolError::InvalidInput(_))),
                "{args}"
            );
        }
        // O schema não tem mais `conta`; `modelo` segue opcional.
        let props = &tool().input_schema["properties"];
        assert!(props.get("conta").is_none());
        assert!(props.get("modelo").is_some());
        assert_eq!(tool().input_schema["additionalProperties"], json!(false));
    }

    #[test]
    fn modelo_padrao_so_vai_a_consulta_de_cota() {
        let p = planejar(&pedido_agy(json!({})), &entradas_agy(None)).unwrap();
        assert_eq!(p.modelo.as_deref(), Some(delegar_contas::MODELO_PADRAO));
        assert!(!p
            .agy
            .as_deref()
            .unwrap_or("")
            .contains(delegar_contas::MODELO_PADRAO));
    }

    #[test]
    fn os_cartoes_do_antigravity_nas_situacoes_do_roteador_dizem_a_verdade() {
        // 1) Com recomendação: a margem das contas, e a frase que manda para o T3 ou o `agy login`.
        let r = resumo(
            &planejar(
                &pedido_agy(json!({})),
                &entradas_agy(Some(consulta(COM_RECOMENDACAO))),
            )
            .unwrap(),
        );
        assert!(
            r.contains("Antigravity · abre na conta logada no agy. Margem pela cota do OpenUsage: agy-shiny (mais margem: 40% livre na semana); agy-tayne (sem margem: semana 98% usada). Para usar a agy-shiny, delegue pelo T3 ou troque a conta com `agy login` no projeto \"site\""),
            "{r}"
        );
        assert!(!r.contains("C:\\") && !r.contains("conta agy-shiny"), "{r}");

        // 2) Sem recomendação: a lista das contas sem margem.
        let r = resumo(
            &planejar(
                &pedido_agy(json!({})),
                &entradas_agy(Some(consulta(SEM_MARGEM))),
            )
            .unwrap(),
        );
        assert!(r.contains("Antigravity · abre na conta logada no agy. Nenhuma conta agy com margem: agy-fael: semana 0% no projeto"), "{r}");

        // 3) Roteador desligado, ausente ou sem leitura: a cota não foi lida.
        for indisponivel in [
            Some(Consulta::Indisponivel("router_off")),
            Some(Consulta::Indisponivel("ausente")),
            None,
        ] {
            let r = resumo(&planejar(&pedido_agy(json!({})), &entradas_agy(indisponivel)).unwrap());
            assert!(r.contains("Antigravity · abre na conta logada no agy. Cota das contas agy indisponível no projeto"), "{r}");
        }
    }

    #[test]
    fn a_execucao_abre_o_agy_normal_sem_variavel_de_conta() {
        let p = planejar(
            &pedido_agy(json!({})),
            &entradas_agy(Some(consulta(COM_RECOMENDACAO))),
        )
        .unwrap();
        let visto: RefCell<Vec<(String, String, LaunchAgent)>> = RefCell::new(Vec::new());
        let saida = executar(&p, &|pasta, pedido, agente, _| {
            visto
                .borrow_mut()
                .push((pasta.into(), pedido.into(), agente));
            LaunchResult {
                ok: true,
                error: None,
            }
        })
        .unwrap();
        // A abertura recebe só a pasta, o pedido e o agente: não há como passar GEMINI_HOME nem HOME.
        assert_eq!(
            *visto.borrow(),
            [(
                "C:\\sint\\site".to_string(),
                "corrige o login".to_string(),
                LaunchAgent::Antigravity
            )]
        );
        assert!(saida.get("conta").is_none());
        assert_eq!(
            audit(&json!({}), &Ok(saida)),
            "delegar código: sessão aberta com antigravity"
        );
    }

    #[test]
    fn o_cartao_mostrado_vale_so_para_o_mesmo_pedido_e_enquanto_for_novo() {
        let args = pedido_agy(json!({}));
        let mostrado = planejar(&args, &entradas_agy(Some(consulta(COM_RECOMENDACAO)))).unwrap();
        let m = Mostrada {
            chave: chave(&mostrado),
            agente: mostrado.escolha.agente,
            agy: mostrado.agy.clone(),
            quando: Instant::now(),
        };
        // A execução reaproveita o cartão: o plano sem consulta recebe o mesmo trecho.
        let sem_consulta = planejar(&args, &entradas_agy(None)).unwrap();
        assert!(mostrada_vale(&sem_consulta, Some(&m), Instant::now()));
        assert_eq!(
            aplicar_mostrada(sem_consulta, Some(&m), Instant::now()).agy,
            mostrado.agy
        );
        // Outro modelo consulta outra cota: não herda.
        let outro = planejar(
            &pedido_agy(json!({"modelo": "gemini-4-neon"})),
            &entradas_agy(None),
        )
        .unwrap();
        assert!(!mostrada_vale(&outro, Some(&m), Instant::now()));
        // Cartão antigo demais não vale.
        let depois = Instant::now() + VALIDADE_ESCOLHA + Duration::from_secs(1);
        assert!(!mostrada_vale(
            &planejar(&args, &entradas_agy(None)).unwrap(),
            Some(&m),
            depois
        ));
    }

    #[test]
    fn so_planejar_entra_no_schema_resumo_audit_chave_e_execucao_sem_relaxar_validacao() {
        let schema = tool().input_schema;
        assert_eq!(
            schema["properties"]["so_planejar"]["type"],
            json!("boolean")
        );
        assert_eq!(schema["additionalProperties"], json!(false));

        let e = entradas_fixas(cota(10.0, 95.0), cota(5.0, 5.0), &ambos());
        // Tipo inválido para so_planejar é recusado.
        assert!(matches!(
            planejar(
                &json!({"projeto": "site", "pedido": "analise", "so_planejar": "sim"}),
                &e
            ),
            Err(ToolError::InvalidInput(_))
        ));
        // validar_pedido continua bloqueando '-', '/', '!' e '#' mesmo com so_planejar: true.
        for ruim in ["--permission-mode bypass", "/login", "!dir", "# nota"] {
            assert!(matches!(
                planejar(
                    &json!({"projeto": "site", "pedido": ruim, "so_planejar": true}),
                    &e
                ),
                Err(ToolError::InvalidInput(_))
            ));
        }

        let normal = planejar(&json!({"projeto": "site", "pedido": "revisar auth"}), &e).unwrap();
        let plano = planejar(
            &json!({"projeto": "site", "pedido": "revisar auth", "so_planejar": true}),
            &e,
        )
        .unwrap();
        assert!(!normal.so_planejar);
        assert!(plano.so_planejar);
        assert!(!resumo(&normal).contains("(só planejar)"));
        assert!(
            resumo(&plano).contains("(só planejar)"),
            "{}",
            resumo(&plano)
        );

        // Alternar so_planejar invalida o cache MOSTRADA.
        let m = Mostrada {
            chave: chave(&normal),
            agente: normal.escolha.agente,
            agy: None,
            quando: Instant::now(),
        };
        assert!(mostrada_vale(&normal, Some(&m), Instant::now()));
        assert!(!mostrada_vale(&plano, Some(&m), Instant::now()));

        // A execução repassa so_planejar = true e o audit registra o modo sem vazar pedido/pasta.
        let visto: RefCell<Option<(LaunchAgent, bool)>> = RefCell::new(None);
        let saida = executar(&plano, &|_, _, agente, so_planejar| {
            *visto.borrow_mut() = Some((agente, so_planejar));
            LaunchResult {
                ok: true,
                error: None,
            }
        })
        .unwrap();
        assert_eq!(visto.into_inner(), Some((LaunchAgent::Codex, true)));
        assert_eq!(saida["so_planejar"], json!(true));
        let ok_audit = audit(
            &json!({"projeto": "C:\\sint\\site", "pedido": "segredo 999", "so_planejar": true}),
            &Ok(saida),
        );
        assert_eq!(
            ok_audit,
            "delegar código: sessão aberta com codex (só planejar)"
        );
        assert!(!ok_audit.contains("segredo") && !ok_audit.contains("C:\\"));
        let err_audit = audit(
            &json!({"projeto": "C:\\sint\\site", "pedido": "segredo 999", "so_planejar": true}),
            &Err(ToolError::ExecutionFailed("falha".into())),
        );
        assert_eq!(err_audit, "delegar código: falhou (só planejar)");
    }
}
