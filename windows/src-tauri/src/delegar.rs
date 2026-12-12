//! J11: a ferramenta `delegar_codigo`. Um pedido do chat do Lumen abre uma sessão do Claude Code, do
//! Codex ou do Antigravity na pasta de um projeto, pelo mesmo `launch_session` da Nova sessão da ilha.
//! O Antigravity só abre por pedido explícito (`agente: "antigravity"`), na conta com mais margem pelo
//! OpenUsage (J11.8, `delegar_contas.rs`); o `auto` escolhe só entre Claude Code e Codex.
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

use crate::delegar_contas::{self, Consulta, Decisao};
use crate::launch::{self, LaunchAgent, LaunchError, LaunchResult};
use crate::mochi::registry::{
    Availability, ExecutionContext, RiskLevel, ToolContext, ToolDefinition, ToolError, ToolFuture,
};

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
    if cfg!(windows) { a.eq_ignore_ascii_case(b) } else { a == b }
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
    let nomes = || lista.iter().map(|p| nome_da_pasta(p)).collect::<Vec<_>>().join(", ");
    if alvo.is_empty() {
        return Err(ToolError::InvalidInput("projeto vazio".into()));
    }
    if let Some(p) = lista.iter().find(|p| mesma_pasta(p, &alvo)) {
        return Ok(p.clone());
    }
    let por_nome: Vec<&String> = lista.iter().filter(|p| mesma_pasta(nome_da_pasta(p), &alvo)).collect();
    match por_nome.as_slice() {
        [um] => Ok((*um).clone()),
        [] if lista.is_empty() => Err(ToolError::InvalidInput(
            "ainda não há projetos nas sessões; abra uma sessão no projeto primeiro".into(),
        )),
        [] => Err(ToolError::InvalidInput(format!(
            "projeto fora da lista das sessões; projetos disponíveis: {}",
            nomes()
        ))),
        _ => Err(ToolError::InvalidInput("há mais de um projeto com esse nome; use o caminho completo".into())),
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
    guard.get_or_insert_with(|| carregar(&arquivo_projetos())).clone()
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
        return Err(ToolError::InvalidInput(format!("pedido acima de {MAX_PEDIDO} caracteres")));
    }
    if pedido.contains('\0') {
        return Err(ToolError::InvalidInput("pedido com caractere inválido".into()));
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
            _ => Err(ToolError::InvalidInput("agente deve ser auto, claude, codex ou antigravity".into())),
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

/// O padrão documentado: sem leitura de cota utilizável, o Claude Code.
pub const PADRAO: LaunchAgent = LaunchAgent::Claude;

/// Escolhe o agente. Pedido explícito vale (e falha se o CLI não está instalado, sem trocar de agente
/// em silêncio). No automático: um só instalado, esse; com as duas cotas lidas, a de mais folga (a
/// diferença abaixo de 5 pontos é empate e vale o padrão); faltando leitura de uma delas, o padrão.
/// O Antigravity nunca entra no automático (a cota dele não é lida): só pelo pedido explícito.
pub fn escolher(
    pref: Preferencia,
    disponiveis: &[LaunchAgent],
    claude: Cota,
    codex: Cota,
) -> Result<Escolha, ToolError> {
    let tem = |a: LaunchAgent| disponiveis.contains(&a);
    match pref {
        Preferencia::Agente(a) if tem(a) => Ok(Escolha { agente: a, motivo: "escolha do pedido" }),
        Preferencia::Agente(a) => Err(ToolError::PrerequisiteMissing(format!(
            "o {} não está instalado neste computador",
            rotulo(a)
        ))),
        Preferencia::Auto => match (tem(LaunchAgent::Claude), tem(LaunchAgent::Codex)) {
            (false, false) => Err(ToolError::PrerequisiteMissing("nem o Claude Code nem o Codex estão instalados".into())),
            (true, false) => Ok(Escolha { agente: LaunchAgent::Claude, motivo: "só o Claude Code está instalado" }),
            (false, true) => Ok(Escolha { agente: LaunchAgent::Codex, motivo: "só o Codex está instalado" }),
            (true, true) => Ok(match (claude.folga(), codex.folga()) {
                (Some(c), Some(x)) if (c - x).abs() < EMPATE => Escolha { agente: PADRAO, motivo: "cotas parecidas, padrão Claude Code" },
                (Some(c), Some(x)) if x > c => Escolha { agente: LaunchAgent::Codex, motivo: "o Codex tem mais cota sobrando" },
                (Some(_), Some(_)) => Escolha { agente: LaunchAgent::Claude, motivo: "o Claude Code tem mais cota sobrando" },
                _ => Escolha { agente: PADRAO, motivo: "sem leitura de cota, padrão Claude Code" },
            }),
        },
    }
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
    /// J11.8: a pasta de cada conta no T3 (em produção, `delegar_contas::pasta_da_conta`).
    pub pasta_de: fn(&str) -> PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plano {
    pub pasta: String,
    pub projeto: String,
    pub pedido: String,
    pub pref: Preferencia,
    pub escolha: Escolha,
    /// J11.8: só com o Antigravity: a conta que o cartão mostra (a padrão quando não há conta com margem).
    pub agy: Option<Decisao>,
    /// O que o dono nomeou (`conta`) e o modelo da sugestão: entram na chave do cartão.
    pub conta_pedida: Option<String>,
    pub modelo: Option<String>,
}

fn texto<'a>(args: &'a Value, campo: &str) -> &'a str {
    args.get(campo).and_then(Value::as_str).unwrap_or("")
}

fn opcional(args: &Value, campo: &str) -> Option<String> {
    let t = texto(args, campo).trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// `conta` e `modelo` só valem com o Antigravity (J11.8). Sem eles, o modelo é o da sugestão padrão.
fn campos_agy(args: &Value, pref: Preferencia) -> Result<(Option<String>, Option<String>), ToolError> {
    let conta = opcional(args, "conta");
    let modelo = opcional(args, "modelo");
    if pref != Preferencia::Agente(LaunchAgent::Antigravity) {
        if conta.is_some() || modelo.is_some() {
            return Err(ToolError::InvalidInput("conta e modelo só valem com agente antigravity".into()));
        }
        return Ok((None, None));
    }
    if conta.as_deref().is_some_and(|c| !delegar_contas::alias_valido(c)) {
        return Err(ToolError::InvalidInput("conta inválida; use o nome da conta agy, como agy-tayne".into()));
    }
    if modelo.as_deref().is_some_and(|m| !delegar_contas::modelo_valido(m)) {
        return Err(ToolError::InvalidInput("modelo inválido".into()));
    }
    let modelo = modelo.unwrap_or_else(|| delegar_contas::MODELO_PADRAO.to_string());
    Ok((conta, Some(modelo)))
}

pub fn planejar(args: &Value, e: &Entradas) -> Result<Plano, ToolError> {
    let pasta = resolver_projeto(texto(args, "projeto"), &e.projetos)?;
    let pedido = validar_pedido(texto(args, "pedido"))?;
    let pref = Preferencia::de(args)?;
    let escolha = escolher(pref, &e.disponiveis, e.claude, e.codex)?;
    let (conta_pedida, modelo) = campos_agy(args, pref)?;
    let agy = (escolha.agente == LaunchAgent::Antigravity).then(|| {
        let consulta = e.contas.clone().unwrap_or(Consulta::Indisponivel("nao_consultada"));
        delegar_contas::decidir(&consulta, conta_pedida.as_deref(), &e.pasta_de)
    });
    Ok(Plano {
        projeto: nome_da_pasta(&pasta).to_string(),
        pasta,
        pedido,
        pref,
        escolha,
        agy,
        conta_pedida,
        modelo,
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
    let quem = if let Some(d) = p.agy.as_ref().filter(|_| p.escolha.agente == LaunchAgent::Antigravity) {
        format!("Antigravity · {}", d.texto)
    } else if p.pref == Preferencia::Auto {
        format!("{} ({})", rotulo(p.escolha.agente), p.escolha.motivo)
    } else {
        rotulo(p.escolha.agente).to_string()
    };
    format!("Abrir {quem} no projeto \"{}\" com o pedido: \"{pedido}\"", p.projeto)
}

fn mensagem_de_erro(e: LaunchError) -> &'static str {
    match e {
        LaunchError::InvalidFolder => "a pasta do projeto não existe mais",
        LaunchError::InvalidPrompt => "o pedido tem um caractere que o terminal não aceita",
        LaunchError::AgentUnavailable => "o CLI não está instalado",
        LaunchError::TerminalStartFailed => "não consegui abrir o terminal",
    }
}

/// Abre a sessão. `abrir` é o `launch_session` de verdade em produção e um registro nos testes.
pub fn executar(
    p: &Plano,
    abrir: &dyn Fn(&str, &str, LaunchAgent, &[(String, String)]) -> LaunchResult,
) -> Result<Value, ToolError> {
    // J11.8: a conta escolhida leva o ambiente dela (GEMINI_HOME); a conta padrão não leva nada.
    let env: &[(String, String)] = p.agy.as_ref().map(|d| d.env.as_slice()).unwrap_or(&[]);
    let r = abrir(&p.pasta, &p.pedido, p.escolha.agente, env);
    if !r.ok {
        let motivo = r.error.map(mensagem_de_erro).unwrap_or("falha desconhecida");
        return Err(ToolError::ExecutionFailed(motivo.into()));
    }
    let mut saida = json!({
        "ok": true,
        "agente": nome(p.escolha.agente),
        "projeto": p.projeto,
        "motivo": p.escolha.motivo,
        "aviso": "A sessão abriu num terminal. O que o CLI pedir continua pedindo ali, na ilha ou no celular.",
    });
    if let Some(conta) = p.agy.as_ref().and_then(|d| d.alias.clone()) {
        saida["conta"] = json!(conta);
    }
    Ok(saida)
}

fn verificar(_args: &Value, out: &Value) -> Result<(), ToolError> {
    if out.get("ok") == Some(&json!(true)) && out.get("agente").is_some() {
        Ok(())
    } else {
        Err(ToolError::VerificationFailed("a sessão não abriu".into()))
    }
}

/// J11.6 do registro: só a ferramenta, o agente, a conta (alias, J11.8) e o resultado; nunca o pedido
/// nem a pasta.
fn audit(_args: &Value, res: &Result<Value, ToolError>) -> String {
    match res {
        Ok(v) => {
            let agente = v.get("agente").and_then(Value::as_str).unwrap_or("?");
            match v.get("conta").and_then(Value::as_str) {
                Some(conta) => format!("delegar código: sessão aberta com {agente}, conta {conta}"),
                None => format!("delegar código: sessão aberta com {agente}"),
            }
        }
        Err(_) => "delegar código: falhou".into(),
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
    let Some(app) = APP.get() else { return (Cota::default(), Cota::default()) };
    let Some(s) = crate::uso_agentes::live_tokens(app) else {
        return (Cota::default(), Cota::default());
    };
    (
        Cota { sessao: s.claude_session_pct, semana: s.claude_week_pct, velha: s.claude_stale },
        Cota { sessao: s.codex_session_pct, semana: s.codex_week_pct, velha: s.codex_stale },
    )
}

/// As mesmas cotas que a delegação usa, para os ajudantes escolherem o agente do mesmo jeito (J12.2).
pub fn cotas_atuais() -> (Cota, Cota) {
    cotas()
}

/// As entradas do planejamento. Só um pedido do Antigravity consulta o OpenUsage (J11.8); os outros
/// agentes seguem sem leitura nova.
fn entradas_para(args: &Value) -> Entradas {
    let (claude, codex) = cotas();
    let disponiveis = launch::launch_agents()
        .into_iter()
        .filter(|s| s.available && matches!(s.agent, LaunchAgent::Claude | LaunchAgent::Codex | LaunchAgent::Antigravity))
        .map(|s| s.agent)
        .collect();
    let contas = (texto(args, "agente") == "antigravity").then(|| {
        // Um modelo inválido é recusado em `planejar`; aqui só não se usa para consultar.
        let modelo = opcional(args, "modelo")
            .filter(|m| delegar_contas::modelo_valido(m))
            .unwrap_or_else(|| delegar_contas::MODELO_PADRAO.to_string());
        delegar_contas::consultar(&modelo)
    });
    Entradas { projetos: projetos(), disponiveis, claude, codex, contas, pasta_de: delegar_contas::pasta_da_conta }
}

/// A escolha que o cartão mostrou, para a execução abrir o mesmo agente mesmo que a cota mude no
/// meio do caminho.
struct Mostrada {
    chave: String,
    agente: LaunchAgent,
    agy: Option<Decisao>,
    quando: Instant,
}

static MOSTRADA: Mutex<Option<Mostrada>> = Mutex::new(None);

fn chave(p: &Plano) -> String {
    // A conta pedida e o modelo entram na chave: outra conta nunca herda a escolha mostrada (J11.8).
    format!(
        "{}\u{0}{}\u{0}{}\u{0}{}\u{0}{}",
        p.pasta,
        p.pedido,
        p.pref.chave(),
        p.conta_pedida.as_deref().unwrap_or(""),
        p.modelo.as_deref().unwrap_or(""),
    )
}

/// Troca o agente do plano pelo que o cartão mostrou, se a chave bate e ainda vale.
fn aplicar_mostrada(mut p: Plano, mostrada: Option<&Mostrada>, agora: Instant) -> Plano {
    if let Some(m) = mostrada {
        if m.chave == chave(&p) && agora.duration_since(m.quando) < VALIDADE_ESCOLHA {
            p.escolha.agente = m.agente;
            if let Some(d) = &m.agy {
                p.agy = Some(d.clone());
            }
        }
    }
    p
}

fn dry_run(args: &Value) -> Result<String, ToolError> {
    let plano = planejar(args, &entradas_para(args))?;
    *MOSTRADA.lock().unwrap_or_else(PoisonError::into_inner) = Some(Mostrada {
        chave: chave(&plano),
        agente: plano.escolha.agente,
        agy: plano.agy.clone(),
        quando: Instant::now(),
    });
    Ok(resumo(&plano))
}

/// A pasta da conta escolhida ainda existe na execução: o cartão pode ter sido mostrado antes, e uma
/// pasta sumida não vira um `agy` numa conta nova em silêncio.
fn conta_ainda_pronta(p: &Plano) -> bool {
    match p.agy.as_ref().filter(|d| d.alias.is_some()) {
        None => true,
        Some(d) => d
            .env
            .iter()
            .find(|(k, _)| k == "GEMINI_HOME")
            .is_some_and(|(_, v)| delegar_contas::pasta_pronta(Path::new(v))),
    }
}

fn exec(args: Value, _ctx: ExecutionContext) -> ToolFuture {
    Box::pin(async move {
        tokio::task::spawn_blocking(move || {
            let plano = planejar(&args, &entradas_para(&args))?;
            let plano = {
                let m = MOSTRADA.lock().unwrap_or_else(PoisonError::into_inner);
                aplicar_mostrada(plano, m.as_ref(), Instant::now())
            };
            if !conta_ainda_pronta(&plano) {
                return Err(ToolError::ExecutionFailed("a pasta da conta agy não existe mais; peça de novo".into()));
            }
            let saida = executar(&plano, &|pasta, pedido, agente, env| {
                launch::launch_session_com_ambiente(pasta.to_string(), pedido.to_string(), agente, env)
            })?;
            // J11.4: a sessão aberta vira um cartão "Em andamento" no kanban (agente e projeto, nunca o pedido).
            crate::delegar_quadro::abrir(nome(plano.escolha.agente), &plano.projeto, &plano.pasta);
            Ok(saida)
        })
        .await
        .map_err(|_| ToolError::ExecutionFailed("a abertura da sessão foi interrompida".into()))?
    })
}

fn disponivel(ctx: &ToolContext) -> Availability {
    if ctx.has_capability(CAPABILITY) {
        Availability::Available
    } else {
        Availability::Unavailable { reason: "só no chat do Lumen".into() }
    }
}

pub fn tool() -> ToolDefinition {
    ToolDefinition {
        id: ID,
        description: "Abre uma sessão do Claude Code, do Codex ou do Antigravity num projeto do dono, com o pedido de código escrito por ele. O projeto é o nome (ou o caminho) de uma pasta das sessões do dono; fora dessa lista a ferramenta recusa. 'agente': auto (padrão, pela cota, só entre Claude Code e Codex), claude, codex ou antigravity (só quando o dono pede). Com antigravity, 'conta' (agy-fael, agy-shiny ou agy-tayne) abre essa conta; sem ela, abre a de mais margem pelo OpenUsage, sempre com o clique do dono. O pedido não pode começar com '-', '/', '!' ou '#'. O dono vê o projeto e o texto e clica antes de abrir. Você não aprova nada que o CLI pedir depois.",
        input_schema: json!({
            "type": "object",
            "properties": {
                "projeto": {"type": "string", "minLength": 1, "maxLength": 260},
                "pedido": {"type": "string", "minLength": 1, "maxLength": MAX_PEDIDO},
                "agente": {"type": "string", "enum": ["auto", "claude", "codex", "antigravity"]},
                "conta": {"type": "string", "minLength": 1, "maxLength": 32},
                "modelo": {"type": "string", "minLength": 1, "maxLength": 64}
            },
            "required": ["projeto", "pedido"],
            "additionalProperties": false
        }),
        risk: RiskLevel::Medium,
        timeout: Duration::from_secs(15),
        check_availability: disponivel,
        dry_run,
        execute: exec,
        verify: verificar,
        audit_summary: audit,
    }
}

pub fn register(registry: &mut crate::mochi::registry::ToolRegistry) {
    registry.register_and_enable(tool()).expect("definição de delegar código deve ser válida");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn lista() -> Vec<String> {
        vec!["C:\\sint\\app-um".into(), "C:\\sint\\app-dois".into(), "D:\\outro\\app-um".into()]
    }

    fn entradas_fixas(claude: Cota, codex: Cota, disp: &[LaunchAgent]) -> Entradas {
        Entradas {
            projetos: vec!["C:\\sint\\site".into(), "C:\\sint\\api".into()],
            disponiveis: disp.to_vec(),
            claude,
            codex,
            contas: None,
            pasta_de: pasta_sem_conta,
        }
    }

    fn ambos() -> Vec<LaunchAgent> {
        vec![LaunchAgent::Claude, LaunchAgent::Codex]
    }

    fn cota(sessao: f64, semana: f64) -> Cota {
        Cota { sessao: Some(sessao), semana: Some(semana), velha: false }
    }

    #[test]
    fn a_ferramenta_e_de_risco_medio_e_so_existe_no_chat_do_lumen() {
        let def = tool();
        assert_eq!(def.risk, RiskLevel::Medium);
        let mut reg = crate::mochi::registry::ToolRegistry::new();
        register(&mut reg);
        assert!(reg.list_available(&ToolContext::new()).is_empty());
        // O chat comum (J10) tem a capacidade `perguntar`, mas não esta: rotinas não abrem sessões.
        let so_perguntar = ToolContext::new().with_capability(crate::mochi::chat_bridge::ASK_CAPABILITY);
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
        assert_eq!(resolver_projeto("app-dois", &l).unwrap(), "C:\\sint\\app-dois");
        assert_eq!(resolver_projeto("C:\\sint\\app-um", &l).unwrap(), "C:\\sint\\app-um");
        for fora in ["outro", "C:\\Windows", "C:\\sint\\app-um\\..\\..\\Windows", "..", "C:\\sint", "app-tres"] {
            let err = resolver_projeto(fora, &l).unwrap_err();
            assert!(matches!(err, ToolError::InvalidInput(_)), "{fora}");
        }
        // Mais de uma pasta com o mesmo nome: pede o caminho completo, não adivinha.
        assert!(matches!(resolver_projeto("app-um", &l), Err(ToolError::InvalidInput(m)) if m.contains("mais de um")));
        // A recusa lista só nomes de pasta.
        let Err(ToolError::InvalidInput(m)) = resolver_projeto("x", &l) else { panic!() };
        assert!(m.contains("app-dois") && !m.contains("C:\\"));
        // Lista vazia: nada abre.
        assert!(resolver_projeto("app-um", &[]).is_err());
    }

    #[test]
    fn o_projeto_aceito_e_sempre_o_da_lista_nao_o_texto_do_modelo() {
        let l = vec!["C:\\sint\\App".to_string()];
        // Só a caixa difere no Windows; o caminho devolvido é o da lista.
        if cfg!(windows) {
            assert_eq!(resolver_projeto("c:\\SINT\\app\\", &l).unwrap(), "C:\\sint\\App");
        }
    }

    #[test]
    fn a_lista_recebida_da_ilha_e_revalidada() {
        let entrada: Vec<String> = ["C:\\sint\\a", "C:\\sint\\a\\", "C:\\sint\\b", "relativa\\c", "", "C:\\sint\\inexistente"]
            .iter().map(|s| s.to_string()).collect();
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
        for ruim in ["--dangerously-skip-permissions corrige", "-p oi", "/login", "!del tudo", "# lembrar isto", "", "   ", "a\0b"] {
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
        let e = escolher(Preferencia::Agente(LaunchAgent::Codex), &ambos(), sem_cota, sem_cota).unwrap();
        assert_eq!(e.agente, LaunchAgent::Codex);
        let err = escolher(Preferencia::Agente(LaunchAgent::Codex), &[LaunchAgent::Claude], sem_cota, sem_cota).unwrap_err();
        assert!(matches!(err, ToolError::PrerequisiteMissing(_)));
    }

    #[test]
    fn automatico_escolhe_o_de_mais_folga_e_cai_no_padrao_sem_leitura() {
        let a = |c, x| escolher(Preferencia::Auto, &ambos(), c, x).unwrap().agente;
        // Claude no limite (95 % na semana), Codex folgado.
        assert_eq!(a(cota(10.0, 95.0), cota(20.0, 30.0)), LaunchAgent::Codex);
        // Codex mais apertado.
        assert_eq!(a(cota(10.0, 20.0), cota(70.0, 30.0)), LaunchAgent::Claude);
        // Diferença pequena é empate: padrão.
        assert_eq!(a(cota(40.0, 40.0), cota(37.0, 38.0)), PADRAO);
        // Sem leitura de um lado, leitura velha ou janela faltando: padrão, nunca "0 %".
        assert_eq!(a(Cota::default(), cota(1.0, 1.0)), PADRAO);
        assert_eq!(a(cota(1.0, 1.0), Cota { velha: true, ..cota(0.0, 0.0) }), PADRAO);
        assert_eq!(a(cota(99.0, 99.0), Cota { sessao: Some(0.0), semana: None, velha: false }), PADRAO);
        let e = escolher(Preferencia::Auto, &ambos(), Cota::default(), Cota::default()).unwrap();
        assert_eq!(e.motivo, "sem leitura de cota, padrão Claude Code");
    }

    #[test]
    fn automatico_com_um_so_cli_instalado_usa_esse_e_sem_nenhum_recusa() {
        let c = Cota::default();
        assert_eq!(escolher(Preferencia::Auto, &[LaunchAgent::Codex], c, c).unwrap().agente, LaunchAgent::Codex);
        assert_eq!(escolher(Preferencia::Auto, &[LaunchAgent::Claude], c, c).unwrap().agente, LaunchAgent::Claude);
        assert!(escolher(Preferencia::Auto, &[], c, c).is_err());
    }

    #[test]
    fn o_plano_mostra_agente_projeto_e_texto_inteiro_no_cartao() {
        let e = entradas_fixas(cota(10.0, 95.0), cota(5.0, 5.0), &ambos());
        let p = planejar(&json!({"projeto": "api", "pedido": "corrige o bug do login\nsem mexer no resto"}), &e).unwrap();
        assert_eq!(p.escolha.agente, LaunchAgent::Codex);
        let r = resumo(&p);
        assert!(r.contains("Codex"), "{r}");
        assert!(r.contains("\"api\""), "{r}");
        assert!(r.contains("corrige o bug do login / sem mexer no resto"), "{r}");
        assert!(!r.contains("C:\\"), "o cartão mostra o nome do projeto, não o caminho: {r}");
        assert!(!r.contains('\n'));
        // Pedido explícito não mostra o motivo da cota.
        let p = planejar(&json!({"projeto": "api", "pedido": "oi", "agente": "claude"}), &e).unwrap();
        assert!(!resumo(&p).contains("cota"));
    }

    #[test]
    fn projeto_fora_da_lista_ou_pedido_ruim_nao_chegam_a_abrir_nada() {
        let e = entradas_fixas(Cota::default(), Cota::default(), &ambos());
        let abertos: RefCell<Vec<String>> = RefCell::new(Vec::new());
        let abrir = |pasta: &str, _: &str, _: LaunchAgent, _: &[(String, String)]| {
            abertos.borrow_mut().push(pasta.to_string());
            LaunchResult { ok: true, error: None }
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
        let e = entradas_fixas(Cota::default(), Cota::default(), &ambos());
        let hostil = "corrige \"a\"; b & c | d ^ %PATH% $(whoami) `x`\nlinha 2 áé你好";
        let p = planejar(&json!({"projeto": "site", "pedido": hostil}), &e).unwrap();
        let visto: RefCell<Option<(String, String, LaunchAgent)>> = RefCell::new(None);
        let r = executar(&p, &|pasta, pedido, agente, _| {
            *visto.borrow_mut() = Some((pasta.into(), pedido.into(), agente));
            LaunchResult { ok: true, error: None }
        })
        .unwrap();
        let (pasta, pedido, agente) = visto.into_inner().unwrap();
        assert_eq!((pasta.as_str(), pedido.as_str(), agente), ("C:\\sint\\site", hostil, LaunchAgent::Claude));
        assert!(verificar(&json!({}), &r).is_ok());
        assert_eq!(r["agente"], "claude");
    }

    #[test]
    fn falha_ao_abrir_vira_erro_e_nao_passa_na_verificacao() {
        let e = entradas_fixas(Cota::default(), Cota::default(), &ambos());
        let p = planejar(&json!({"projeto": "site", "pedido": "oi"}), &e).unwrap();
        for erro in [LaunchError::InvalidFolder, LaunchError::InvalidPrompt, LaunchError::AgentUnavailable, LaunchError::TerminalStartFailed] {
            let r = executar(&p, &|_, _, _, _| LaunchResult { ok: false, error: Some(erro) });
            assert!(matches!(r, Err(ToolError::ExecutionFailed(_))));
        }
        assert!(verificar(&json!({}), &json!({"ok": false})).is_err());
    }

    #[test]
    fn o_registro_nao_guarda_o_pedido_nem_a_pasta() {
        let args = json!({"projeto": "C:\\sint\\segredo", "pedido": "troca a senha 1234 do cliente"});
        let ok = audit(&args, &Ok(json!({"ok": true, "agente": "codex", "projeto": "segredo"})));
        let falha = audit(&args, &Err(ToolError::ExecutionFailed("troca a senha 1234 do cliente".into())));
        for linha in [ok, falha] {
            assert!(!linha.contains("senha") && !linha.contains("1234") && !linha.contains("segredo") && !linha.contains("C:\\"), "{linha}");
        }
    }

    #[test]
    fn o_cartao_mostrado_manda_na_execucao() {
        let e = entradas_fixas(cota(10.0, 95.0), cota(5.0, 5.0), &ambos());
        let args = json!({"projeto": "site", "pedido": "oi"});
        let mostrado = planejar(&args, &e).unwrap();
        assert_eq!(mostrado.escolha.agente, LaunchAgent::Codex);
        let m = Mostrada { chave: chave(&mostrado), agente: mostrado.escolha.agente, agy: None, quando: Instant::now() };
        // A cota virou: agora o Claude teria mais folga, mas o cartão disse Codex.
        let virou = entradas_fixas(cota(5.0, 5.0), cota(10.0, 95.0), &ambos());
        let agora = planejar(&args, &virou).unwrap();
        assert_eq!(agora.escolha.agente, LaunchAgent::Claude);
        assert_eq!(aplicar_mostrada(agora.clone(), Some(&m), Instant::now()).escolha.agente, LaunchAgent::Codex);
        // Outro pedido não herda a escolha.
        let outro = planejar(&json!({"projeto": "site", "pedido": "outra coisa"}), &virou).unwrap();
        assert_eq!(aplicar_mostrada(outro, Some(&m), Instant::now()).escolha.agente, LaunchAgent::Claude);
        // Escolha antiga demais não vale.
        let depois = Instant::now() + VALIDADE_ESCOLHA + Duration::from_secs(1);
        assert_eq!(aplicar_mostrada(agora, Some(&m), depois).escolha.agente, LaunchAgent::Claude);
    }

    // ── J11.7: o Antigravity só abre por pedido explícito ──────────────────────

    fn tres() -> Vec<LaunchAgent> {
        vec![LaunchAgent::Claude, LaunchAgent::Codex, LaunchAgent::Antigravity]
    }

    #[test]
    fn antigravity_so_abre_por_pedido_explicito_e_o_auto_nunca_o_escolhe() {
        let sem_cota = Cota::default();
        let e = escolher(Preferencia::Agente(LaunchAgent::Antigravity), &tres(), sem_cota, sem_cota).unwrap();
        assert_eq!((e.agente, e.motivo), (LaunchAgent::Antigravity, "escolha do pedido"));
        // Sem o CLI, falha dizendo qual, sem trocar de agente em silêncio.
        let err = escolher(Preferencia::Agente(LaunchAgent::Antigravity), &ambos(), sem_cota, sem_cota).unwrap_err();
        assert!(matches!(err, ToolError::PrerequisiteMissing(m) if m.contains("Antigravity")));
        // O automático ignora o Antigravity, com ou sem cota lida.
        for (c, x) in [(Cota::default(), Cota::default()), (cota(99.0, 99.0), cota(98.0, 98.0)), (cota(1.0, 1.0), cota(1.0, 1.0))] {
            let a = escolher(Preferencia::Auto, &tres(), c, x).unwrap().agente;
            assert!(matches!(a, LaunchAgent::Claude | LaunchAgent::Codex), "{a:?}");
        }
        // Só o Antigravity instalado: o automático recusa em vez de abri-lo.
        assert!(matches!(
            escolher(Preferencia::Auto, &[LaunchAgent::Antigravity], sem_cota, sem_cota),
            Err(ToolError::PrerequisiteMissing(_))
        ));
        assert_eq!(Preferencia::de(&json!({"agente": "antigravity"})).unwrap(), Preferencia::Agente(LaunchAgent::Antigravity));
        assert!(Preferencia::de(&json!({"agente": "hermes"})).is_err());
        assert_eq!(tool().input_schema["properties"]["agente"]["enum"], json!(["auto", "claude", "codex", "antigravity"]));
    }

    #[test]
    fn delegar_com_antigravity_mostra_o_cartao_e_abre_o_mesmo_agente() {
        let e = entradas_fixas(Cota::default(), Cota::default(), &tres());
        let p = planejar(&json!({"projeto": "site", "pedido": "corrige o login", "agente": "antigravity"}), &e).unwrap();
        assert_eq!(p.escolha.agente, LaunchAgent::Antigravity);
        let r = resumo(&p);
        assert!(r.contains("Antigravity") && r.contains("\"site\"") && r.contains("corrige o login"), "{r}");
        assert!(r.contains("Antigravity · conta padrão") && !r.contains("C:\\"), "{r}");
        let visto: RefCell<Vec<(String, LaunchAgent)>> = RefCell::new(Vec::new());
        let saida = executar(&p, &|pasta, _, agente, _| {
            visto.borrow_mut().push((pasta.into(), agente));
            LaunchResult { ok: true, error: None }
        })
        .unwrap();
        assert_eq!(*visto.borrow(), [("C:\\sint\\site".to_string(), LaunchAgent::Antigravity)]);
        assert_eq!(saida["agente"], "antigravity");
        assert!(verificar(&json!({}), &saida).is_ok());
        assert_eq!(audit(&json!({}), &Ok(saida)), "delegar código: sessão aberta com antigravity");
    }

    #[test]
    fn o_pedido_hostil_chega_intacto_ao_antigravity_e_o_perigoso_e_recusado() {
        let e = entradas_fixas(Cota::default(), Cota::default(), &tres());
        let hostil = "corrige \"a\"; b & c | d ^ %PATH% $(whoami) `x`\nlinha 2 áé你好";
        let p = planejar(&json!({"projeto": "site", "pedido": hostil, "agente": "antigravity"}), &e).unwrap();
        let visto: RefCell<Option<String>> = RefCell::new(None);
        executar(&p, &|_, pedido, _, _| {
            *visto.borrow_mut() = Some(pedido.to_string());
            LaunchResult { ok: true, error: None }
        })
        .unwrap();
        assert_eq!(visto.into_inner().as_deref(), Some(hostil));
        // Com o Antigravity valem as mesmas recusas: `-i`, `--help`, `/`, `!` e `#` no começo.
        for ruim in ["-i outra coisa", "--help", "/login", "!del tudo", "# lembrar"] {
            let r = planejar(&json!({"projeto": "site", "pedido": ruim, "agente": "antigravity"}), &e);
            assert!(matches!(r, Err(ToolError::InvalidInput(_))), "{ruim}");
        }
        assert!(planejar(&json!({"projeto": "financeiro", "pedido": "oi", "agente": "antigravity"}), &e).is_err());
    }

    // ── J11.8: a conta do Antigravity pela cota do OpenUsage ──

    const SHINY: &str = "antigravity_agyshiny";
    const TAYNE: &str = "antigravity_agytayne";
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
        delegar_contas::ler_sugestao(&delegar_contas::Saida { codigo: Some(0), stdout: json.as_bytes().to_vec() })
    }

    /// Nenhuma conta com a pasta do T3 pronta (a conta cai na padrão, com o aviso).
    fn pasta_sem_conta(_id: &str) -> PathBuf {
        PathBuf::from("lumen-sem-conta-agy-nao-existe")
    }

    fn raiz_contas() -> PathBuf {
        std::env::temp_dir().join(format!("lumen-delegar-tests-{}", std::process::id()))
    }

    /// As pastas das contas de faz de conta, com o `antigravity-cli` que as deixa prontas.
    fn pasta_com_cli(id: &str) -> PathBuf {
        raiz_contas().join(delegar_contas::sha256_hex(id))
    }

    /// Uma raiz só deste teste (os outros não a tocam, então rodam em paralelo sem se atrapalhar).
    fn pasta_com_cli_do_teste_de_escolha(id: &str) -> PathBuf {
        std::env::temp_dir()
            .join(format!("lumen-delegar-tests-escolha-{}", std::process::id()))
            .join(delegar_contas::sha256_hex(id))
    }

    fn entradas_agy(contas: Option<Consulta>, pasta_de: fn(&str) -> PathBuf) -> Entradas {
        Entradas {
            projetos: vec!["C:\\sint\\site".into(), "C:\\sint\\api".into()],
            disponiveis: tres(),
            claude: Cota::default(),
            codex: Cota::default(),
            contas,
            pasta_de,
        }
    }

    #[test]
    fn conta_e_modelo_so_valem_com_o_antigravity_e_seguem_o_formato() {
        let e = entradas_agy(None, pasta_sem_conta);
        for args in [
            json!({"projeto": "site", "pedido": "oi", "conta": "agy-shiny"}),
            json!({"projeto": "site", "pedido": "oi", "modelo": "gemini-3-flash"}),
            json!({"projeto": "site", "pedido": "oi", "agente": "claude", "conta": "agy-shiny"}),
        ] {
            assert!(matches!(planejar(&args, &e), Err(ToolError::InvalidInput(_))), "{args}");
        }
        for args in [
            json!({"projeto": "site", "pedido": "oi", "agente": "antigravity", "conta": "agy shiny"}),
            json!({"projeto": "site", "pedido": "oi", "agente": "antigravity", "conta": "../agy"}),
            json!({"projeto": "site", "pedido": "oi", "agente": "antigravity", "modelo": "gemini 3"}),
        ] {
            assert!(matches!(planejar(&args, &e), Err(ToolError::InvalidInput(_))), "{args}");
        }
        // O schema aceita os dois campos novos, opcionais, e nada além deles.
        let props = &tool().input_schema["properties"];
        assert!(props.get("conta").is_some() && props.get("modelo").is_some());
        assert_eq!(tool().input_schema["additionalProperties"], json!(false));
    }

    #[test]
    fn os_cartoes_do_antigravity_nas_situacoes_do_roteador_e_a_abertura_com_a_conta() {
        let raiz = raiz_contas();
        let _ = std::fs::remove_dir_all(&raiz);
        for id in [SHINY, TAYNE] {
            std::fs::create_dir_all(pasta_com_cli(id).join("antigravity-cli")).unwrap();
        }
        let pedido = |extra: Value| {
            let mut args = json!({"projeto": "site", "pedido": "corrige o login", "agente": "antigravity"});
            args.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            args
        };

        // 1) Com recomendação e pasta pronta: o cartão mostra a conta e a margem.
        let e = entradas_agy(Some(consulta(COM_RECOMENDACAO)), pasta_com_cli);
        let p = planejar(&pedido(json!({})), &e).unwrap();
        let r = resumo(&p);
        assert!(r.contains("Antigravity · conta agy-shiny (mais margem: 40% livre na semana)"), "{r}");
        assert!(!r.contains("C:\\"), "{r}");

        // 2) Conta nomeada vence a cota, mesmo sem margem: abre agy-tayne e o registro guarda o alias.
        let p = planejar(&pedido(json!({"conta": "agy-tayne"})), &e).unwrap();
        assert!(resumo(&p).contains("conta agy-tayne (pedida; sem margem: semana 98% usada)"));
        let visto: RefCell<Vec<Vec<(String, String)>>> = RefCell::new(Vec::new());
        let saida = executar(&p, &|_, _, _, env| {
            visto.borrow_mut().push(env.to_vec());
            LaunchResult { ok: true, error: None }
        })
        .unwrap();
        assert_eq!(saida["conta"], "agy-tayne");
        assert!(verificar(&json!({}), &saida).is_ok());
        assert_eq!(
            audit(&json!({}), &Ok(saida.clone())),
            "delegar código: sessão aberta com antigravity, conta agy-tayne"
        );
        let env = visto.borrow()[0].clone();
        assert!(env.contains(&("GEMINI_HOME".into(), pasta_com_cli(TAYNE).to_string_lossy().into_owned())), "{env:?}");
        assert!(env.contains(&("AGY_ACP_FORCE_FILE_STORAGE".into(), "1".into())));

        // 3) Sem recomendação: o cartão lista as contas e a conta padrão abre, sem ambiente extra.
        let e = entradas_agy(Some(consulta(SEM_MARGEM)), pasta_com_cli);
        let p = planejar(&pedido(json!({})), &e).unwrap();
        assert!(resumo(&p).contains("Antigravity · conta padrão (nenhuma conta agy com margem: agy-fael: semana 0%)"));
        let visto: RefCell<Vec<Vec<(String, String)>>> = RefCell::new(Vec::new());
        let saida = executar(&p, &|_, _, _, env| {
            visto.borrow_mut().push(env.to_vec());
            LaunchResult { ok: true, error: None }
        })
        .unwrap();
        assert!(visto.borrow()[0].is_empty());
        assert!(saida.get("conta").is_none());
        assert_eq!(audit(&json!({}), &Ok(saida)), "delegar código: sessão aberta com antigravity");

        // 4) Roteador desligado ou ausente: a conta padrão, com o aviso no cartão.
        for indisponivel in [Consulta::Indisponivel("router_off"), Consulta::Indisponivel("ausente")] {
            let e = entradas_agy(Some(indisponivel), pasta_com_cli);
            let r = resumo(&planejar(&pedido(json!({})), &e).unwrap());
            assert!(r.contains("Antigravity · conta padrão (cota das contas agy indisponível)"), "{r}");
        }
        // Sem leitura nenhuma (a consulta nem foi feita) também cai na padrão.
        let e = entradas_agy(None, pasta_com_cli);
        assert!(resumo(&planejar(&pedido(json!({})), &e).unwrap()).contains("cota das contas agy indisponível"));

        let _ = std::fs::remove_dir_all(&raiz);
    }

    #[test]
    fn a_escolha_mostrada_leva_a_conta_mas_outra_conta_pedida_nao_herda() {
        let raiz = std::env::temp_dir().join(format!("lumen-delegar-tests-escolha-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&raiz);
        std::fs::create_dir_all(pasta_com_cli_do_teste_de_escolha(SHINY).join("antigravity-cli")).unwrap();
        let args = json!({"projeto": "site", "pedido": "corrige", "agente": "antigravity"});
        // O cartão mostrou a conta padrão (a pasta do T3 não estava pronta).
        let mostrado = planejar(&args, &entradas_agy(Some(consulta(COM_RECOMENDACAO)), pasta_sem_conta)).unwrap();
        assert_eq!(mostrado.agy.as_ref().unwrap().alias, None);
        let m = Mostrada { chave: chave(&mostrado), agente: mostrado.escolha.agente, agy: mostrado.agy.clone(), quando: Instant::now() };
        // Agora a conta está pronta e a recomendação mudou: a execução segue o cartão.
        let agora = planejar(&args, &entradas_agy(Some(consulta(COM_RECOMENDACAO)), pasta_com_cli_do_teste_de_escolha)).unwrap();
        assert_eq!(agora.agy.as_ref().unwrap().alias.as_deref(), Some("agy-shiny"));
        assert_eq!(aplicar_mostrada(agora.clone(), Some(&m), Instant::now()).agy.unwrap().alias, None);
        // Com outra conta pedida, a chave muda e a escolha mostrada não vale.
        let outra_args = json!({"projeto": "site", "pedido": "corrige", "agente": "antigravity", "conta": "agy-tayne"});
        let outra = planejar(&outra_args, &entradas_agy(Some(consulta(COM_RECOMENDACAO)), pasta_sem_conta)).unwrap();
        assert_ne!(chave(&outra), chave(&mostrado));
        assert_eq!(aplicar_mostrada(outra.clone(), Some(&m), Instant::now()).agy, outra.agy);
        let _ = std::fs::remove_dir_all(&raiz);
    }

    /// Raiz exclusiva deste teste (a pasta some no meio dele, então não pode ser compartilhada).
    fn pasta_do_teste_de_pasta_sumida(id: &str) -> PathBuf {
        std::env::temp_dir()
            .join(format!("lumen-delegar-tests-sumida-{}", std::process::id()))
            .join(delegar_contas::sha256_hex(id))
    }

    #[test]
    fn a_conta_escolhida_precisa_ter_a_pasta_na_hora_de_abrir() {
        let raiz = std::env::temp_dir().join(format!("lumen-delegar-tests-sumida-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&raiz);
        let args = json!({"projeto": "site", "pedido": "oi", "agente": "antigravity"});
        // Conta com pasta pronta: abre.
        std::fs::create_dir_all(pasta_do_teste_de_pasta_sumida(SHINY).join("antigravity-cli")).unwrap();
        let com = planejar(&args, &entradas_agy(Some(consulta(COM_RECOMENDACAO)), pasta_do_teste_de_pasta_sumida)).unwrap();
        assert_eq!(com.agy.as_ref().unwrap().alias.as_deref(), Some("agy-shiny"));
        assert!(conta_ainda_pronta(&com));
        // A pasta some depois do cartão: não abre (não vira um agy numa conta nova).
        std::fs::remove_dir_all(&raiz).unwrap();
        assert!(!conta_ainda_pronta(&com));
        // Conta padrão não depende de pasta nenhuma.
        let padrao = planejar(&args, &entradas_agy(Some(consulta(SEM_MARGEM)), pasta_sem_conta)).unwrap();
        assert!(conta_ainda_pronta(&padrao));
    }
}
