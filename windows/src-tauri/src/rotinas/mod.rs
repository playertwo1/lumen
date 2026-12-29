// Rotinas do Lumen (J9.5 a J9.8, D10, D23): listas ordenadas de chamadas de ferramentas do registro
// que o dono aprova inteiras e que rodam por pedido, por horário com data de fim ou por um vigia.
// **O modelo propõe; só o clique do dono no Hub salva e aprova.** Spec:
// `docs/superpowers/specs/2026-12-05-j9b-rotinas-guardas.md`.
//
// Mapa:
// - `modelo`     a rotina, a validação pelo schema, a impressão aprovada e o arquivo;
// - `executor`   roda os passos pelo mesmo caminho de qualquer ferramenta, para no primeiro que falha;
// - `agendador`  a conta do horário com data de fim (relógio de fora);
// - `gatilho`    a frase "rodar NOME" e o ligação com o vigia;
// - este arquivo a ligação com o app: comandos do Hub, a ferramenta `propor_rotina`, a tarefa de espera.
//
// CPU (D10): a tarefa de espera só existe enquanto há rotina aprovada com horário a cumprir
// (`agendador::precisa_tarefa`); sem isso não há timer nenhum. Log: só frases fixas, sem nome de
// rotina, argumento ou resultado.

pub mod agendador;
pub mod executor;
pub mod frase;
pub mod gatilho;
pub mod modelo;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard, OnceLock, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use self::executor::Relato;
use self::modelo::{CheckpointPendente, Entrada, Horario, Loja, Passo, UltimaExecucao};
use crate::mochi::approval_bridge::TauriApprovalRequester;
use crate::mochi::chat_bridge::ASK_CAPABILITY;
use crate::mochi::guardas::PRAZO_TURNO;
use crate::mochi::registry::{RiskLevel, ToolContext, ToolDefinition, ToolError, ToolRegistry};
use crate::mochi::MochiRuntime;
use crate::whatsapp::gateway::now_ms;

/// O evento que avisa o Hub de que a lista mudou.
pub const CHANGED_EVENT: &str = "rotinas-changed";
/// No máximo tantas propostas do modelo esperam o dono (fila limitada persistida em `propostas.json`).
pub const MAX_PROPOSTAS: usize = 10;
/// Arquivo persistido só com propostas pendentes de revisão (nunca aprova nem grava em `rotinas.json`).
pub const ARQUIVO_PROPOSTAS: &str = "propostas.json";
/// Prazo de validade de uma proposta pendente sem revisão do dono: 14 dias.
pub const PROPOSTA_TTL_MS: i64 = 14 * 24 * 3_600_000;
/// Limite de execuções manuais guardadas para detectar ritmo semanal (D10).
pub const MAX_EXECUCOES_MANUAIS: usize = 200;
/// Arquivo persistido só com metadados mínimos (id, semana, dia da semana e hora cheia — zero PII).
pub const ARQUIVO_EXECUCOES_MANUAIS: &str = "execucoes_manuais.json";
/// Janela de retenção (em semanas) para execuções manuais usadas na sugestão de agendamento.
pub const JANELA_SEMANAS_EXECUCOES: i64 = 8;

/// Registro mínimo de uma execução manual de rotina aprovada sem horário (só rotina_id, semana,
/// dia da semana 0..=6 e hora cheia 0..=23 — nunca texto, nome nem argumentos).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ExecucaoManual {
    pub rotina_id: String,
    pub semana: i64,
    pub dia_semana: u8,
    pub hora: u8,
}

static APP: OnceLock<AppHandle> = OnceLock::new();
static GERACAO: AtomicU64 = AtomicU64::new(0);
static LOJA: LazyLock<Mutex<Loja>> =
    LazyLock::new(|| Mutex::new(modelo::carregar(&modelo::pasta())));
static PROPOSTAS: LazyLock<Mutex<Vec<Proposta>>> =
    LazyLock::new(|| Mutex::new(carregar_propostas(&modelo::pasta(), now_ms())));
static EXECUCOES_MANUAIS: LazyLock<Mutex<Vec<ExecucaoManual>>> =
    LazyLock::new(|| Mutex::new(carregar_execucoes_manuais(&modelo::pasta(), now_ms())));

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Proposta {
    id: String,
    entrada: Entrada,
    #[serde(default)]
    criada_em_ms: i64,
}

fn loja() -> MutexGuard<'static, Loja> {
    LOJA.lock().unwrap_or_else(PoisonError::into_inner)
}

fn propostas() -> MutexGuard<'static, Vec<Proposta>> {
    PROPOSTAS.lock().unwrap_or_else(PoisonError::into_inner)
}

fn podar_propostas(lista: &mut Vec<Proposta>, now: i64) -> bool {
    let antes = lista.len();
    lista.retain(|p| p.criada_em_ms > 0 && now.saturating_sub(p.criada_em_ms) < PROPOSTA_TTL_MS);
    if lista.len() > MAX_PROPOSTAS {
        let excesso = lista.len() - MAX_PROPOSTAS;
        lista.drain(0..excesso);
    }
    lista.len() != antes
}

fn carregar_propostas(dir: &std::path::Path, now: i64) -> Vec<Proposta> {
    let Ok(bytes) = std::fs::read(dir.join(ARQUIVO_PROPOSTAS)) else {
        return Vec::new();
    };
    let mut lista: Vec<Proposta> = serde_json::from_slice(&bytes).unwrap_or_default();
    podar_propostas(&mut lista, now);
    lista
}

fn salvar_propostas(dir: &std::path::Path, lista: &[Proposta]) -> bool {
    serde_json::to_vec(lista)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join(ARQUIVO_PROPOSTAS), &bytes))
        .is_ok()
}

fn persistir_propostas(lista: &[Proposta]) {
    if !salvar_propostas(&modelo::pasta(), lista) {
        crate::log::line("rotinas: não foi possível gravar propostas");
    }
}

fn propor_em_lista(lista: &mut Vec<Proposta>, entrada: Entrada, now: i64) -> String {
    podar_propostas(lista, now);
    if let Some(existente) = lista
        .iter_mut()
        .find(|p| p.entrada.nome.trim().eq_ignore_ascii_case(&entrada.nome))
    {
        existente.entrada = entrada;
        existente.criada_em_ms = now;
        existente.id.clone()
    } else {
        if lista.len() >= MAX_PROPOSTAS {
            let excesso = lista.len() + 1 - MAX_PROPOSTAS;
            lista.drain(0..excesso);
        }
        let seq = GERACAO.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        let id =
            crate::proativo::estado::hash_id("prop", &format!("{}:{}:{}", entrada.nome, now, seq));
        lista.push(Proposta {
            id: id.clone(),
            entrada,
            criada_em_ms: now,
        });
        id
    }
}

fn descartar_proposta_em_lista(lista: &mut Vec<Proposta>, id: &str, now: i64) -> bool {
    podar_propostas(lista, now);
    let antes = lista.len();
    lista.retain(|p| p.id != id);
    lista.len() < antes
}

fn registrar_descarte_proposta_na_politica(
    policy: &mut crate::proativo::politica::PolicyState,
    now_ms: i64,
) {
    let target = crate::proativo::politica::target_suggestion_rotina();
    policy.record(
        crate::proativo::politica::AlertType::Suggestion,
        Some(&target),
        crate::proativo::politica::Outcome::Dispensou,
        now_ms,
    );
}

fn registrar_aprovacao_proposta_na_politica(
    policy: &mut crate::proativo::politica::PolicyState,
    now_ms: i64,
) {
    let target = crate::proativo::politica::target_suggestion_rotina();
    policy.record(
        crate::proativo::politica::AlertType::Suggestion,
        Some(&target),
        crate::proativo::politica::Outcome::Clicou,
        now_ms,
    );
}

fn execucoes_manuais() -> MutexGuard<'static, Vec<ExecucaoManual>> {
    EXECUCOES_MANUAIS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

fn rotina_elegivel_para_agendar(rotina: &modelo::Rotina, registro: &ToolRegistry) -> bool {
    rotina.aprovada()
        && rotina.horario.is_none()
        && rotina.vigia.is_none()
        && !rotina.passos.is_empty()
        && rotina.passos.iter().all(|p| {
            registro
                .definition(&p.ferramenta)
                .is_some_and(|d| d.risk != RiskLevel::High)
        })
}

fn podar_execucoes_manuais(
    lista: &mut Vec<ExecucaoManual>,
    now: i64,
    elegiveis: Option<&std::collections::HashSet<String>>,
) {
    let semana_min = crate::proativo::sugestao::week_of(now) - JANELA_SEMANAS_EXECUCOES;
    lista.retain(|e| {
        e.semana >= semana_min && elegiveis.is_none_or(|set| set.contains(&e.rotina_id))
    });
    if lista.len() > MAX_EXECUCOES_MANUAIS {
        let excesso = lista.len() - MAX_EXECUCOES_MANUAIS;
        lista.drain(0..excesso);
    }
}

fn carregar_execucoes_manuais(dir: &std::path::Path, now: i64) -> Vec<ExecucaoManual> {
    let Ok(bytes) = std::fs::read(dir.join(ARQUIVO_EXECUCOES_MANUAIS)) else {
        return Vec::new();
    };
    let mut lista: Vec<ExecucaoManual> = serde_json::from_slice(&bytes).unwrap_or_default();
    podar_execucoes_manuais(&mut lista, now, None);
    lista
}

fn salvar_execucoes_manuais(dir: &std::path::Path, lista: &[ExecucaoManual]) -> bool {
    serde_json::to_vec(lista)
        .map_err(|e| e.to_string())
        .and_then(|bytes| {
            crate::tasks::store::write_atomic(&dir.join(ARQUIVO_EXECUCOES_MANUAIS), &bytes)
        })
        .is_ok()
}

fn registrar_execucao_manual_em(
    lista: &mut Vec<ExecucaoManual>,
    rotina: &modelo::Rotina,
    registro: &ToolRegistry,
    now: i64,
) -> bool {
    if !rotina_elegivel_para_agendar(rotina, registro) {
        return false;
    }
    let (_, _, _, hour, _) = crate::tasks::model::local_parts_at(now, modelo::ZONA);
    let Some(dia_semana) = modelo::dia_da_semana(&modelo::dia_de(now)) else {
        return false;
    };
    let Ok(hora) = u8::try_from(hour) else {
        return false;
    };
    lista.push(ExecucaoManual {
        rotina_id: rotina.id.clone(),
        semana: crate::proativo::sugestao::week_of(now),
        dia_semana,
        hora,
    });
    podar_execucoes_manuais(lista, now, None);
    true
}

fn registrar_execucao_manual(rotina: &modelo::Rotina, registro: &ToolRegistry) {
    let now = now_ms();
    let mut hist = execucoes_manuais();
    if registrar_execucao_manual_em(&mut hist, rotina, registro, now)
        && !salvar_execucoes_manuais(&modelo::pasta(), &hist)
    {
        crate::log::line("rotinas: não foi possível gravar execuções manuais");
    }
}

/// Snapshot somente leitura das execuções manuais para detecção de ritmo semanal.
/// Filtra apenas rotinas que continuam aprovadas e sem horário/vigia, dentro da janela de 8 semanas.
pub(crate) fn execucoes_manuais_em_memoria() -> Vec<ExecucaoManual> {
    let elegiveis: std::collections::HashSet<String> = {
        let l = loja();
        l.rotinas
            .iter()
            .filter(|r| r.aprovada() && r.horario.is_none() && r.vigia.is_none())
            .map(|r| r.id.clone())
            .collect()
    };
    if elegiveis.is_empty() {
        return Vec::new();
    }
    let now = now_ms();
    let mut hist = execucoes_manuais();
    podar_execucoes_manuais(&mut hist, now, None);
    hist.iter()
        .filter(|e| elegiveis.contains(&e.rotina_id))
        .cloned()
        .collect()
}

/// Cópia somente leitura das rotinas atuais em memória (para prévia e propostas no Hub).
pub(crate) fn rotinas_em_memoria() -> Vec<modelo::Rotina> {
    loja().rotinas.clone()
}

fn persistir(loja: &Loja) {
    if !modelo::gravar(&modelo::pasta(), loja) {
        crate::log::line("rotinas: não foi possível gravar");
    }
}

fn avisar_hub() {
    if let Some(app) = APP.get() {
        let _ = app.emit_to(crate::HUB_LABEL, CHANGED_EVENT, ());
    }
}

/// O Lumen abre: guarda o `AppHandle` e arma o agendador, se houver rotina com horário.
pub fn start(app: &AppHandle) {
    let _ = APP.set(app.clone());
    rearmar(app);
}

// ── A ferramenta com que o modelo propõe (J9.5) ───────────────────────────────

/// `propor_rotina`: risco baixo porque **não grava nada em disco**. A proposta fica só na memória e
/// vira um cartão no Hub; o dono vê todos os passos e é o clique dele que salva e aprova.
pub fn propor_tool() -> ToolDefinition {
    fn exec(
        args: Value,
        _ctx: crate::mochi::registry::ExecutionContext,
    ) -> crate::mochi::registry::ToolFuture {
        Box::pin(async move { guardar_proposta(args) })
    }
    ToolDefinition {
        id: modelo::PROPOR_TOOL_ID,
        description: "Propõe ao dono uma rotina: uma lista ordenada de chamadas de ferramentas (cada passo com a ferramenta e seus argumentos) que ele revisa e aprova no Hub. Você NÃO salva nem executa nada: a proposta só vira rotina se ele aprovar. Use só quando ele pedir para guardar uma sequência.",
        input_schema: json!({
            "type": "object",
            "properties": {
                "nome": {"type": "string", "minLength": 1, "maxLength": 40},
                "passos": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 20,
                    "items": {
                        "type": "object",
                        "properties": {
                            "ferramenta": {"type": "string", "minLength": 1, "maxLength": 64},
                            "argumentos": {"type": "object", "additionalProperties": true}
                        },
                        "required": ["ferramenta"],
                        "additionalProperties": false
                    }
                },
                "horario": {
                    "type": "object",
                    "properties": {
                        "hora": {"type": "integer", "minimum": 0, "maximum": 23},
                        "minuto": {"type": "integer", "minimum": 0, "maximum": 59},
                        "ate": {"type": "string", "minLength": 10, "maxLength": 10}
                    },
                    "required": ["hora", "minuto"],
                    "additionalProperties": false
                }
            },
            "required": ["nome", "passos"],
            "additionalProperties": false
        }),
        risk: RiskLevel::Low,
        timeout: std::time::Duration::from_secs(5),
        check_availability: |ctx| ctx.require_lumen_chat_capability(ASK_CAPABILITY),
        dry_run: |_| Ok("Propor uma rotina ao dono (nada é salvo sem a aprovação dele).".to_string()),
        execute: exec,
        verify: |_, out| {
            if out.get("ok") == Some(&json!(true)) {
                Ok(())
            } else {
                Err(ToolError::VerificationFailed("proposta não guardada".into()))
            }
        },
        audit_summary: |_, _| "proposta de rotina".to_string(),
    }
}

/// Guarda uma proposta de rotina pendente em `PROPOSTAS` e persiste em `propostas.json`
/// (nunca grava em `rotinas.json` nem aprova), preservando todos os passos, argumentos e horários
/// validados até o clique explícito no Hub ou expiração em 14 dias.
pub(crate) fn propor_em_memoria(mut entrada: Entrada) -> Result<String, String> {
    entrada.id = None;
    entrada.vigia = None;
    let agora = now_ms();
    let registro = ToolRegistry::with_default_tools();
    let passos = modelo::validar(
        &entrada.nome,
        &entrada.passos,
        &entrada.horario,
        &entrada.vigia,
        &registro,
        Some(&modelo::dia_de(agora)),
    )?;
    entrada.passos = passos;
    entrada.nome = entrada.nome.trim().to_string();
    let id = {
        let mut lista = propostas();
        let id = propor_em_lista(&mut lista, entrada, agora);
        persistir_propostas(&lista);
        id
    };
    avisar_hub();
    Ok(id)
}

fn guardar_proposta(args: Value) -> Result<Value, ToolError> {
    let entrada: Entrada = serde_json::from_value(args)
        .map_err(|_| ToolError::InvalidInput("proposta mal formada".into()))?;
    propor_em_memoria(entrada).map_err(ToolError::InvalidInput)?;
    Ok(
        json!({ "ok": true, "aviso": "A proposta espera o dono no Hub. Nada foi salvo nem executado." }),
    )
}

// ── As telas do Hub ───────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PassoView {
    pub ferramenta: String,
    pub descricao: String,
    pub risco: Option<RiskLevel>,
    pub argumentos: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previa: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RotinaView {
    pub id: String,
    pub nome: String,
    pub passos: Vec<PassoView>,
    pub horario: Option<Horario>,
    pub vigia: Option<String>,
    pub aprovada: bool,
    pub impressao: String,
    pub erro: Option<String>,
    pub ultima: Option<UltimaExecucao>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PropostaView {
    pub id: String,
    pub nome: String,
    pub passos: Vec<PassoView>,
    pub horario: Option<Horario>,
    pub erro: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FerramentaView {
    pub id: String,
    pub descricao: String,
    pub risco: RiskLevel,
    pub esquema: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub rotinas: Vec<RotinaView>,
    pub propostas: Vec<PropostaView>,
    pub ferramentas: Vec<FerramentaView>,
    pub max_passos: usize,
    pub max_nome: usize,
    pub vigias: Vec<crate::vigia::Opcao>,
    pub cerebro_disponivel: bool,
}

fn preview_for_passo(
    passo: &Passo,
    store: Option<&crate::whatsapp::store::Store>,
) -> Option<String> {
    if passo.ferramenta == crate::whatsapp::rascunho_tool::TOOL_ID {
        let chat_id = passo
            .argumentos
            .get("chat_id")
            .and_then(Value::as_str)
            .unwrap_or("");
        let msg_id = passo
            .argumentos
            .get("msg_id")
            .and_then(Value::as_str)
            .unwrap_or("");
        return Some(crate::whatsapp::rascunho_tool::preview_for_reference(
            store, chat_id, msg_id,
        ));
    }
    if passo.ferramenta == crate::mail::rascunho_tool::TOOL_ID {
        let thread_id = passo
            .argumentos
            .get("thread_id")
            .and_then(Value::as_str)
            .unwrap_or("");
        let msg_id = passo
            .argumentos
            .get("msg_id")
            .and_then(Value::as_str)
            .unwrap_or("");
        let assunto = passo.argumentos.get("assunto").and_then(Value::as_str);
        let mail = crate::mail::nativo::followup::cached_snapshot();
        return Some(crate::mail::rascunho_tool::preview_for_reference(
            mail.as_ref(),
            thread_id,
            msg_id,
            assunto,
        ));
    }
    None
}

fn passos_view_with_store(
    passos: &[Passo],
    registro: &ToolRegistry,
    store: Option<&crate::whatsapp::store::Store>,
) -> Vec<PassoView> {
    passos
        .iter()
        .map(|p| {
            let def = registro.definition(&p.ferramenta);
            PassoView {
                ferramenta: p.ferramenta.clone(),
                descricao: def.as_ref().map_or_else(
                    || "Ferramenta desconhecida ou desligada.".to_string(),
                    |d| d.description.to_string(),
                ),
                risco: def.as_ref().map(|d| d.risk),
                argumentos: p.argumentos.clone(),
                previa: preview_for_passo(p, store),
            }
        })
        .collect()
}

fn passos_view(passos: &[Passo], registro: &ToolRegistry) -> Vec<PassoView> {
    crate::whatsapp::pessoal::with_store(|store| {
        passos_view_with_store(passos, registro, Some(store))
    })
    .unwrap_or_else(|| passos_view_with_store(passos, registro, None))
}

fn settings_de(window: &WebviewWindow) -> Option<crate::settings::Settings> {
    window
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock().unwrap().clone())
}

fn ferramentas_da_view(registro: &ToolRegistry, contexto: &ToolContext) -> Vec<FerramentaView> {
    registro
        .list_available(contexto)
        .into_iter()
        .filter(|d| modelo::pode_ser_passo_de_rotina(&d.id))
        .map(|d| FerramentaView {
            id: d.id,
            descricao: d.description,
            risco: d.risk,
            esquema: d.input_schema,
        })
        .collect()
}

async fn ferramentas_do_runtime(runtime: &MochiRuntime) -> Vec<FerramentaView> {
    let registro = runtime.registry.as_ref();
    let contexto = crate::mochi::host::context(false)
        .await
        .with_routine_capabilities();
    ferramentas_da_view(registro, &contexto)
}

async fn montar_view(runtime: &MochiRuntime, settings: Option<&crate::settings::Settings>) -> View {
    let registro = runtime.registry.as_ref();
    let ferramentas = ferramentas_do_runtime(runtime).await;
    let rotinas = loja()
        .rotinas
        .iter()
        .map(|r| RotinaView {
            id: r.id.clone(),
            nome: r.nome.clone(),
            passos: passos_view(&r.passos, registro),
            horario: r.horario.clone(),
            vigia: r.vigia.clone(),
            aprovada: r.aprovada(),
            impressao: r.impressao(),
            erro: modelo::validar(&r.nome, &r.passos, &r.horario, &r.vigia, registro, None).err(),
            ultima: r.ultima.clone(),
        })
        .collect();
    let propostas = {
        let mut lista = propostas();
        if podar_propostas(&mut lista, now_ms()) {
            persistir_propostas(&lista);
        }
        lista
            .iter()
            .map(|p| PropostaView {
                id: p.id.clone(),
                nome: p.entrada.nome.clone(),
                passos: passos_view(&p.entrada.passos, registro),
                horario: p.entrada.horario.clone(),
                erro: modelo::validar(
                    &p.entrada.nome,
                    &p.entrada.passos,
                    &p.entrada.horario,
                    &None,
                    registro,
                    None,
                )
                .err(),
            })
            .collect()
    };
    View {
        rotinas,
        propostas,
        ferramentas,
        max_passos: modelo::MAX_PASSOS,
        max_nome: modelo::MAX_NOME,
        vigias: crate::vigia::opcoes(),
        cerebro_disponivel: settings.is_some_and(frase::cerebro_disponivel),
    }
}

#[tauri::command]
pub async fn rotinas_view(
    window: WebviewWindow,
    app: AppHandle,
    runtime: tauri::State<'_, MochiRuntime>,
) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    registrar_rotinas_perdidas(&app, now_ms());
    // Os avisos retidos só saem se o silêncio já terminou: abrir a página não fura o silêncio.
    let _ = crate::proativo::broker::flush_held_routine_notices(&app).await;
    let settings = settings_de(&window);
    Ok(montar_view(&runtime, settings.as_ref()).await)
}

/// Leitura somente leitura de uma frase em português para abrir o construtor já preenchido.
/// Nunca grava na `Loja`, nunca aprova e nunca executa ferramentas.
#[tauri::command]
pub async fn rotinas_ler_frase(
    window: WebviewWindow,
    runtime: tauri::State<'_, MochiRuntime>,
    frase: String,
) -> Result<frase::ResultadoFrase, String> {
    crate::window_guard::only_hub(&window)?;
    let settings = settings_de(&window)
        .ok_or_else(|| "Configurações indisponíveis para ler a frase.".to_string())?;
    let ferramentas: Vec<frase::FerramentaPrompt> = ferramentas_do_runtime(&runtime)
        .await
        .into_iter()
        .map(|f| frase::FerramentaPrompt {
            id: f.id,
            descricao: f.descricao,
            esquema: f.esquema,
        })
        .collect();
    let vigias = crate::vigia::opcoes();
    frase::ler_frase(
        &settings,
        &frase,
        runtime.registry.as_ref(),
        &ferramentas,
        &vigias,
        now_ms(),
    )
    .await
}

/// Salva uma rotina nova ou a mudança de uma existente. **Não aprova**: o dono revisa e clica em Aprovar.
#[tauri::command]
pub async fn rotinas_salvar(
    window: WebviewWindow,
    app: AppHandle,
    runtime: tauri::State<'_, MochiRuntime>,
    entrada: Entrada,
) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    // Só invalida os cartões quando a impressão mudou: salvar sem mudar nada mantém o ponto de retomada.
    let impressao_mudou = {
        let mut l = loja();
        let antes = entrada
            .id
            .as_deref()
            .and_then(|id| l.achar(id))
            .map(|r| r.impressao());
        let id = l.salvar(entrada, &runtime.registry, now_ms())?;
        persistir(&l);
        let depois = l.achar(&id).map(|r| r.impressao());
        impressao_mudou(antes.as_deref(), depois.as_deref()).then_some(id)
    };
    if let Some(id) = impressao_mudou {
        if crate::prepared_actions::invalidate_routine_cards(&id) > 0 {
            crate::prepared_actions::emit_changed(&app);
        }
    }
    rearmar(&app);
    let settings = settings_de(&window);
    Ok(montar_view(&runtime, settings.as_ref()).await)
}

/// O clique "Aprovar": vale só para a impressão que o dono viu.
#[tauri::command]
pub async fn rotinas_aprovar(
    window: WebviewWindow,
    app: AppHandle,
    runtime: tauri::State<'_, MochiRuntime>,
    id: String,
    impressao: String,
) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    {
        let mut l = loja();
        l.aprovar(&id, &impressao, &runtime.registry, now_ms())?;
        persistir(&l);
    }
    rearmar(&app);
    let settings = settings_de(&window);
    Ok(montar_view(&runtime, settings.as_ref()).await)
}

#[tauri::command]
pub async fn rotinas_apagar(
    window: WebviewWindow,
    app: AppHandle,
    runtime: tauri::State<'_, MochiRuntime>,
    id: String,
) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    {
        let mut l = loja();
        l.apagar(&id);
        persistir(&l);
    }
    if crate::prepared_actions::invalidate_routine_cards(&id) > 0 {
        crate::prepared_actions::emit_changed(&app);
    }
    rearmar(&app);
    let settings = settings_de(&window);
    Ok(montar_view(&runtime, settings.as_ref()).await)
}

/// "Aprovar e salvar" no cartão de uma proposta do modelo: o cartão mostrou todos os passos.
#[tauri::command]
pub async fn rotinas_proposta_aprovar(
    window: WebviewWindow,
    app: AppHandle,
    runtime: tauri::State<'_, MochiRuntime>,
    id: String,
) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    let agora = now_ms();
    let proposta = {
        let mut lista = propostas();
        if podar_propostas(&mut lista, agora) {
            persistir_propostas(&lista);
        }
        lista
            .iter()
            .find(|p| p.id == id)
            .cloned()
            .ok_or_else(|| "A proposta não existe mais.".to_string())?
    };
    {
        let mut l = loja();
        let salvo = l.salvar(proposta.entrada.clone(), &runtime.registry, agora)?;
        let impressao = l.achar(&salvo).map(|r| r.impressao()).unwrap_or_default();
        if let Err(erro) = l.aprovar(&salvo, &impressao, &runtime.registry, agora) {
            l.apagar(&salvo);
            return Err(erro);
        }
        persistir(&l);
    }
    {
        let mut lista = propostas();
        lista.retain(|p| p.id != id);
        persistir_propostas(&lista);
    }
    crate::proativo::politica::with_policy_mut(|p| {
        registrar_aprovacao_proposta_na_politica(p, agora);
    });
    rearmar(&app);
    let settings = settings_de(&window);
    Ok(montar_view(&runtime, settings.as_ref()).await)
}

#[tauri::command]
pub async fn rotinas_proposta_descartar(
    window: WebviewWindow,
    runtime: tauri::State<'_, MochiRuntime>,
    id: String,
) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    let agora = now_ms();
    let removida = {
        let mut lista = propostas();
        let removida = descartar_proposta_em_lista(&mut lista, &id, agora);
        persistir_propostas(&lista);
        removida
    };
    if removida {
        crate::proativo::politica::with_policy_mut(|p| {
            registrar_descarte_proposta_na_politica(p, agora);
        });
    }
    let settings = settings_de(&window);
    Ok(montar_view(&runtime, settings.as_ref()).await)
}

/// O botão "Rodar": o texto do relato (o que foi feito e o que faltou).
#[tauri::command]
pub async fn rotinas_rodar(
    window: WebviewWindow,
    app: AppHandle,
    runtime: tauri::State<'_, MochiRuntime>,
    id: String,
) -> Result<String, String> {
    crate::window_guard::only_hub(&window)?;
    let rotina = loja().achar(&id).cloned();
    if let Some(rotina) = rotina {
        registrar_execucao_manual(&rotina, &runtime.registry);
    }
    let (nome, relato) = rodar_rotina(&app, &runtime, &id).await;
    Ok(relato.texto(&nome))
}

// ── Rodar ─────────────────────────────────────────────────────────────────────

fn frase_de_log(codigo: &str) -> &'static str {
    match codigo {
        "concluida" => "rotinas: rotina concluída",
        "aguardando_aprovacao" => "rotinas: passo aguardando confirmação",
        "falhou" => "rotinas: passo falhou",
        "perdida" => "rotinas: horário perdido",
        "pausada" => "rotinas: parou na pausa",
        "cancelada" => "rotinas: cancelada",
        "prazo" => "rotinas: prazo do turno acabou",
        "iguais" => "rotinas: parou por resultados iguais",
        "teto" => "rotinas: teto de rodadas",
        _ => "rotinas: não rodou",
    }
}

/// Classifica falhas transitórias de disponibilidade ou execução (que merecem um cartão opcional
/// de nova tentativa no dia) separando-as de bloqueios permanentes (permissão negada, argumentos
/// inválidos, verificação falhou, rotina não aprovada/inválida ou teto/loop).
pub(crate) fn e_falha_transitoria(relato: &Relato) -> bool {
    match relato.fim {
        executor::Fim::Prazo => true,
        executor::Fim::Falhou(_) => matches!(
            relato.erro_categoria(),
            Some(
                "tempo_esgotado"
                    | "pre_requisito_ausente"
                    | "ferramenta_indisponivel"
                    | "erro_execucao"
            )
        ),
        executor::Fim::Concluida
        | executor::Fim::AguardandoAprovacao(_)
        | executor::Fim::Pausada
        | executor::Fim::Cancelada
        | executor::Fim::Iguais
        | executor::Fim::Teto
        | executor::Fim::NaoRodou => false,
    }
}

/// Salvar só invalida os cartões de rotina quando a impressão mudou: salvar sem mudar nada mantém
/// o ponto de retomada que ainda vale.
fn impressao_mudou(antes: Option<&str>, depois: Option<&str>) -> bool {
    antes.is_some() && antes != depois
}

/// Monta a especificação de cartão em "Esperando você" para recuperar uma rotina perdida ou tentar
/// novamente após falha transitória. Requer clique explícito e revalidação da impressão aprovada.
/// `ja_rodados` são os passos que já rodaram: "Tentar novamente" começa do primeiro passo, então
/// eles rodam de novo; o texto avisa isso antes do clique.
fn construir_acao_recuperacao_rotina(
    rotina: &modelo::Rotina,
    motivo: crate::prepared_actions::RoutineRecoveryReason,
    dia: &str,
    erro_categoria: Option<&str>,
    ja_rodados: usize,
) -> crate::prepared_actions::PreparedActionSpec {
    use crate::mochi::sanitize::sanitize_external_text;
    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
        RoutineRecoveryReason, DRAFT_TTL_MS,
    };

    let nome_limpo = sanitize_external_text(&rotina.nome, 80);
    let (chave_motivo, titulo, contexto, rotulo_acao, label) = match motivo {
        RoutineRecoveryReason::Missed => (
            "missed",
            format!("Rotina \"{nome_limpo}\" perdeu o horário"),
            "O horário agendado passou antes de o Lumen conseguir executar. Nada rodou sozinho."
                .to_string(),
            "Executar agora".to_string(),
            "Horário perdido hoje — executar sob demanda".to_string(),
        ),
        RoutineRecoveryReason::TransientFailure => {
            let detalhe = match erro_categoria {
                Some("tempo_esgotado") => "tempo limite esgotado",
                Some("pre_requisito_ausente") => "pré-requisito temporariamente indisponível",
                Some("ferramenta_indisponivel") => "ferramenta temporariamente indisponível",
                _ => "falha temporária na execução",
            };
            let repeticao = match ja_rodados {
                0 => "Nenhum passo tinha rodado.".to_string(),
                1 => "1 passo já rodou e roda de novo, podendo criar tarefa ou rascunho outra vez."
                    .to_string(),
                n => format!(
                    "{n} passos já rodaram e rodam de novo, podendo criar tarefa ou rascunho outra vez."
                ),
            };
            (
                "transient_failure",
                format!("Tentar rotina \"{nome_limpo}\" novamente"),
                format!(
                    "A execução agendada falhou ({detalhe}). Retentativa automática pausada hoje. \
                     Tentar novamente recomeça do primeiro passo. {repeticao}"
                ),
                "Tentar novamente".to_string(),
                format!("Falha temporária ({detalhe})"),
            )
        }
    };

    PreparedActionSpec {
        idempotency_key: format!("routine_recovery:{}:{dia}:{chave_motivo}", rotina.id),
        source: ActionSource::ScheduledCheck,
        kind: PreparedActionKind::RoutineRecovery,
        title: titulo,
        context: contexto,
        action_label: rotulo_acao,
        quota_state: DraftQuotaState::Deterministic,
        ttl_ms: Some(DRAFT_TTL_MS),
        payload: PreparedPayload::RoutineRecovery {
            routine_id: rotina.id.clone(),
            routine_name: nome_limpo,
            approved_fingerprint: rotina.impressao(),
            reason: motivo,
            label,
            error_category: erro_categoria.map(String::from),
        },
        policy_target: None,
    }
}

/// Valida pausa rápida, existência da rotina, aprovação vigente e impressão antes de executar
/// uma recuperação/retentativa de rotina confirmada em "Esperando você".
fn validar_recuperacao_rotina(
    pausado: bool,
    rotina: Option<&modelo::Rotina>,
    approved_fingerprint: &str,
    motivo: crate::prepared_actions::RoutineRecoveryReason,
    hoje: &str,
) -> Result<(), String> {
    if pausado {
        return Err("O Lumen está em pausa. Nada foi executado.".to_string());
    }
    let Some(rotina) = rotina else {
        return Err("A rotina não existe mais. Nada foi executado.".to_string());
    };
    if !rotina.aprovada() || rotina.impressao() != approved_fingerprint {
        return Err(
            "A rotina foi alterada desde que este cartão foi preparado. Nada foi executado."
                .to_string(),
        );
    }
    // Horário perdido com a rotina já concluída hoje: rodar de novo duplicaria a execução.
    if matches!(
        motivo,
        crate::prepared_actions::RoutineRecoveryReason::Missed
    ) && rotina.ultimo_dia.as_deref() == Some(hoje)
    {
        return Err("A rotina já concluiu hoje. Nada foi executado.".to_string());
    }
    Ok(())
}

/// Detecta rotinas aprovadas cuja janela de 5 min passou hoje sem rodar, registra `fim = "perdida"`
/// em `UltimaExecucao` e devolve os cartões de recuperação para "Esperando você".
pub(crate) fn sync_missed_routines_for_queue(
    agora_ms: i64,
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    let hoje = modelo::dia_de(agora_ms);
    let mut specs = Vec::new();
    let mut mudou = false;
    {
        let mut l = loja();
        let perdidas = agendador::perdidas_sem_em_execucao(&l, agora_ms);
        for id in perdidas {
            if let Some(r) = l.achar_mut(&id) {
                r.ultima = Some(UltimaExecucao {
                    em_ms: agora_ms,
                    fim: "perdida".to_string(),
                    passo: None,
                    erro_categoria: None,
                });
                specs.push(construir_acao_recuperacao_rotina(
                    r,
                    crate::prepared_actions::RoutineRecoveryReason::Missed,
                    &hoje,
                    None,
                    0,
                ));
                mudou = true;
            }
        }
        if mudou {
            persistir(&l);
        }
    }
    if mudou {
        crate::log::line(frase_de_log("perdida"));
        avisar_hub();
    }
    specs
}

fn registrar_rotinas_perdidas(app: &AppHandle, agora_ms: i64) {
    let specs = sync_missed_routines_for_queue(agora_ms);
    let mut staged = false;
    for spec in specs {
        if crate::prepared_actions::register(spec).is_some() {
            staged = true;
        }
    }
    if staged {
        crate::prepared_actions::emit_changed(app);
    }
}

/// Executa uma rotina após confirmação explícita do cartão `RoutineRecovery` em "Esperando você".
pub(crate) async fn executar_recuperacao_rotina(
    app: &AppHandle,
    routine_id: String,
    routine_name: String,
    approved_fingerprint: String,
    reason: crate::prepared_actions::RoutineRecoveryReason,
) -> (
    crate::action_cards::CardState,
    String,
    Option<String>,
    Option<String>,
) {
    use crate::action_cards::CardState;

    let pausado = crate::proativo::pausa_global_ativa();
    let hoje = modelo::dia_de(now_ms());
    let validacao = {
        let l = loja();
        validar_recuperacao_rotina(
            pausado,
            l.achar(&routine_id),
            &approved_fingerprint,
            reason,
            &hoje,
        )
    };
    if let Err(msg) = validacao {
        return (CardState::Failed, msg, Some(routine_id), None);
    }
    let Some(runtime) = app.try_state::<MochiRuntime>() else {
        return (
            CardState::Failed,
            "O assistente não está pronto para executar esta rotina agora.".to_string(),
            Some(routine_id),
            None,
        );
    };
    let escopo = match reason {
        crate::prepared_actions::RoutineRecoveryReason::Missed => format!("recovery:{hoje}:missed"),
        crate::prepared_actions::RoutineRecoveryReason::TransientFailure => {
            format!("recovery:{hoje}:retry")
        }
    };
    let (nome, relato) = rodar_rotina_desacompanhada(
        app,
        &runtime,
        &routine_id,
        crate::prepared_actions::ActionSource::ScheduledCheck,
        &escopo,
    )
    .await;
    let nome_final = if nome.is_empty() { routine_name } else { nome };
    if deve_marcar_ultimo_dia(&relato.fim) {
        {
            let mut l = loja();
            if let Some(r) = l.achar_mut(&routine_id) {
                r.ultimo_dia = Some(hoje);
            }
            persistir(&l);
        }
        entregar_segundo_plano(app, entrega_segundo_plano(&nome_final, &relato)).await;
        return (
            CardState::Confirmed,
            relato.texto(&nome_final),
            Some(routine_id),
            None,
        );
    }
    if matches!(relato.fim, executor::Fim::AguardandoAprovacao(_)) {
        return (
            CardState::Confirmed,
            relato.texto(&nome_final),
            Some(routine_id),
            None,
        );
    }
    (
        CardState::Failed,
        relato.texto(&nome_final),
        Some(routine_id),
        None,
    )
}

fn sanitizar_resumos(resumos: &[String]) -> Vec<String> {
    resumos
        .iter()
        .map(|r| crate::mochi::sanitize::sanitize_external_text(r, 200))
        .filter(|r| !r.is_empty())
        .collect()
}

/// Constrói o checkpoint persistível em `rotinas.json` para um passo desacompanhado que
/// aguarda confirmação explícita do dono (apenas resumos higienizados e argumentos validados).
fn construir_checkpoint(
    rotina: &modelo::Rotina,
    pendente: &executor::PassoPendente,
    resumos: &[String],
    origem: crate::prepared_actions::ActionSource,
    escopo_gatilho: &str,
    dia: String,
    agora_ms: i64,
) -> CheckpointPendente {
    CheckpointPendente {
        origem,
        escopo_gatilho: escopo_gatilho.to_string(),
        dia,
        impressao_aprovada: rotina.impressao(),
        indice: pendente.indice,
        ferramenta: pendente.ferramenta.clone(),
        argumentos: pendente.argumentos.clone(),
        risco: pendente.risco,
        resumo_simulacao: crate::mochi::sanitize::sanitize_external_text(
            &pendente.resumo_simulacao,
            200,
        ),
        resumos_anteriores: sanitizar_resumos(resumos),
        criado_em_ms: agora_ms,
        expira_em_ms: agora_ms.saturating_add(crate::prepared_actions::DRAFT_TTL_MS),
    }
}

/// Monta a especificação de cartão em "Esperando você" a partir de um `CheckpointPendente`
/// (usada tanto ao pausar uma execução quanto na re-hidratação sob demanda após reinício).
fn construir_acao_passo_de_checkpoint(
    rotina: &modelo::Rotina,
    cp: &CheckpointPendente,
    agora_ms: i64,
) -> crate::prepared_actions::PreparedActionSpec {
    use crate::mochi::sanitize::sanitize_external_text;
    use crate::prepared_actions::{
        DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
    };

    let passo_num = cp.indice.saturating_add(1);
    let nome_limpo = sanitize_external_text(&rotina.nome, 80);
    let resumo_limpo = sanitize_external_text(&cp.resumo_simulacao, 200);
    let contexto = if resumo_limpo.is_empty() {
        format!("Ferramenta: {}", cp.ferramenta)
    } else {
        format!("{}: {resumo_limpo}", cp.ferramenta)
    };
    let resumos_limpos = sanitizar_resumos(&cp.resumos_anteriores);
    let passos_restantes: Vec<String> = rotina
        .passos
        .get(cp.indice.saturating_add(1)..)
        .unwrap_or(&[])
        .iter()
        .map(|p| p.ferramenta.clone())
        .collect();
    let ttl_restante = (cp.expira_em_ms - agora_ms).max(1);

    PreparedActionSpec {
        idempotency_key: format!(
            "routine_step:{}:{}:{}",
            rotina.id, cp.escopo_gatilho, cp.indice
        ),
        source: cp.origem,
        kind: PreparedActionKind::RoutineStep,
        title: format!("{nome_limpo} — passo {passo_num}"),
        context: contexto,
        action_label: "Confirmar passo".to_string(),
        quota_state: DraftQuotaState::Deterministic,
        ttl_ms: Some(ttl_restante),
        payload: PreparedPayload::RoutineStep {
            routine_id: rotina.id.clone(),
            routine_name: nome_limpo,
            approved_fingerprint: cp.impressao_aprovada.clone(),
            step_index: cp.indice,
            escopo_gatilho: cp.escopo_gatilho.clone(),
            tool_id: cp.ferramenta.clone(),
            arguments: cp.argumentos.clone(),
            risk: cp.risco,
            summary: resumo_limpo,
            resumos: resumos_limpos,
            remaining_steps: passos_restantes,
        },
        policy_target: None,
    }
}

fn prepared_routine_step_specs_de(
    loja: &Loja,
    agora_ms: i64,
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    loja.rotinas
        .iter()
        .filter_map(|r| {
            let cp = r.checkpoint_ativo(agora_ms)?;
            Some(construir_acao_passo_de_checkpoint(r, cp, agora_ms))
        })
        .collect()
}

/// Deriva especificações de cartões `RoutineStep` a partir dos checkpoints persistidos em
/// `rotinas.json` ainda válidos e dentro do TTL de 24 h (sob demanda, sem timers).
pub fn prepared_routine_step_specs(
    agora_ms: i64,
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    let l = loja();
    prepared_routine_step_specs_de(&l, agora_ms)
}

fn dispensar_passo_pendente_na_loja(
    loja: &mut Loja,
    routine_id: &str,
    step_index: usize,
    escopo_gatilho: Option<&str>,
    agora_ms: i64,
) -> bool {
    let Some(r) = loja.achar_mut(routine_id) else {
        return false;
    };
    let corresponde = r.pendente.as_ref().is_some_and(|cp| {
        cp.indice == step_index
            && match escopo_gatilho.filter(|s| !s.is_empty()) {
                Some(escopo) => cp.escopo_gatilho == escopo,
                None => true,
            }
    });
    if !corresponde {
        return false;
    }
    r.pendente = None;
    r.ultima = Some(UltimaExecucao {
        em_ms: agora_ms,
        fim: "cancelada".to_string(),
        passo: None,
        erro_categoria: None,
    });
    true
}

/// Limpa o checkpoint pendente de uma rotina quando o dono dispensa o cartão `RoutineStep`,
/// marca a última execução como `cancelada` e avisa o Hub.
pub(crate) fn dispensar_passo_pendente(
    routine_id: &str,
    step_index: usize,
    escopo_gatilho: Option<&str>,
    agora_ms: i64,
) {
    let alterou = {
        let mut l = loja();
        let alterou = dispensar_passo_pendente_na_loja(
            &mut l,
            routine_id,
            step_index,
            escopo_gatilho,
            agora_ms,
        );
        if alterou {
            persistir(&l);
        }
        alterou
    };
    if alterou {
        crate::log::line(frase_de_log("cancelada"));
        avisar_hub();
    }
}

/// Valida pausa rápida, existência da rotina, aprovação vigente e impressão antes de executar
/// um passo preparado em "Esperando você".
fn validar_passo_preparado(
    pausado: bool,
    rotina: Option<&modelo::Rotina>,
    approved_fingerprint: &str,
    step_index: usize,
    tool_id: &str,
) -> Result<(), String> {
    if pausado {
        return Err("O Lumen está em pausa. Nada foi executado.".to_string());
    }
    let Some(rotina) = rotina else {
        return Err("A rotina não existe mais. Nada foi executado.".to_string());
    };
    if !rotina.aprovada() || rotina.impressao() != approved_fingerprint {
        return Err(
            "A rotina foi alterada desde que este passo foi preparado. Nada foi executado."
                .to_string(),
        );
    }
    let passo_ok = rotina
        .passos
        .get(step_index)
        .is_some_and(|p| p.ferramenta == tool_id);
    if !passo_ok {
        return Err("O passo preparado não corresponde mais à rotina. Nada foi executado.".into());
    }
    Ok(())
}

/// Mesma versão aprovada que começou a execução: só ela pode criar ponto, cartão ou `ultimo_dia`.
fn mesma_versao_aprovada(rotina: &modelo::Rotina, impressao_inicial: &str) -> bool {
    rotina.aprovada() && rotina.impressao() == impressao_inicial
}

fn validar_e_extrair_checkpoint(
    pausado: bool,
    rotina: Option<&modelo::Rotina>,
    approved_fingerprint: &str,
    step_index: usize,
    tool_id: &str,
    escopo_gatilho: &str,
    agora_ms: i64,
) -> Result<(modelo::Rotina, CheckpointPendente), String> {
    validar_passo_preparado(pausado, rotina, approved_fingerprint, step_index, tool_id)?;
    let rotina = rotina.expect("validado acima");
    let Some(cp) = rotina.checkpoint_ativo(agora_ms) else {
        return Err(
            "O ponto de retomada desta rotina não está mais ativo. Nada foi executado.".to_string(),
        );
    };
    if cp.indice != step_index
        || cp.impressao_aprovada != approved_fingerprint
        || cp.ferramenta != tool_id
        || cp.escopo_gatilho != escopo_gatilho
    {
        return Err("O passo preparado não corresponde mais ao ponto de retomada atual. Nada foi executado.".to_string());
    }
    Ok((rotina.clone(), cp.clone()))
}

fn relato_falha_passo(
    rotina: &modelo::Rotina,
    step_index: usize,
    erro: &ToolError,
    resumos_anteriores: Vec<String>,
) -> Relato {
    let mut passos: Vec<(String, executor::Estado)> = rotina
        .passos
        .iter()
        .enumerate()
        .map(|(idx, p)| {
            let estado = if idx < step_index {
                executor::Estado::Feito
            } else {
                executor::Estado::NaoRodou
            };
            (p.ferramenta.clone(), estado)
        })
        .collect();
    let fim = match erro {
        ToolError::Paused => executor::Fim::Pausada,
        ToolError::Cancelled => executor::Fim::Cancelada,
        _ => {
            if let Some((_, estado)) = passos.get_mut(step_index) {
                *estado = executor::Estado::Falhou(erro.to_string());
            }
            executor::Fim::Falhou(step_index.saturating_add(1))
        }
    };
    Relato {
        fim,
        motivo: None,
        passos,
        resumos: resumos_anteriores,
        pendente: None,
    }
}

struct ResultadoRetomada {
    card_state: crate::action_cards::CardState,
    mensagem: String,
    novo_cartao: Option<crate::prepared_actions::PreparedActionSpec>,
    entrega: EntregaSegundoPlano,
    log_codigo: &'static str,
}

enum ExecucaoPassoRetomada {
    Retomada(Relato),
    FalhaPasso { erro: ToolError, relato: Relato },
}

#[allow(clippy::too_many_arguments)]
async fn executar_passo_e_retomar_com_runtime(
    runtime: &MochiRuntime,
    tool_ctx: &ToolContext,
    sink: &dyn crate::mochi::chat_bridge::RunStateSink,
    rotina: &modelo::Rotina,
    cp: &CheckpointPendente,
    arguments: Value,
    registro: &ToolRegistry,
    prazo_total: std::time::Duration,
) -> ExecucaoPassoRetomada {
    let expected_tool = cp.ferramenta.clone();
    let risk = cp.risco;
    let res = executor::executar_passo_unico(
        runtime,
        tool_ctx,
        move |_| {
            Box::new(executor::ConfirmedCardApprovalRequester::new(
                expected_tool,
                risk,
            ))
        },
        sink,
        &cp.ferramenta,
        arguments,
        registro,
        prazo_total,
    )
    .await;
    if let Err(erro) = res {
        let relato = relato_falha_passo(rotina, cp.indice, &erro, cp.resumos_anteriores.clone());
        return ExecucaoPassoRetomada::FalhaPasso { erro, relato };
    }
    let relato = executor::retomar_desacompanhada(
        runtime,
        tool_ctx,
        sink,
        rotina,
        registro,
        prazo_total,
        cp.indice.saturating_add(1),
        cp.resumos_anteriores.clone(),
    )
    .await;
    ExecucaoPassoRetomada::Retomada(relato)
}

fn aplicar_pos_retomada(
    loja: &mut Loja,
    routine_id: &str,
    routine_name: &str,
    cp: &CheckpointPendente,
    execucao: ExecucaoPassoRetomada,
    agora_ms: i64,
) -> ResultadoRetomada {
    use crate::action_cards::CardState;
    use crate::mochi::sanitize::sanitize_external_text;

    let nome_limpo = sanitize_external_text(routine_name, 80);
    let passo_num = cp.indice.saturating_add(1);

    match execucao {
        ExecucaoPassoRetomada::FalhaPasso { erro, relato } => {
            let novo_cartao = if e_falha_transitoria(&relato) {
                loja.achar(routine_id).map(|r| {
                    construir_acao_recuperacao_rotina(
                        r,
                        crate::prepared_actions::RoutineRecoveryReason::TransientFailure,
                        &cp.dia,
                        relato.erro_categoria(),
                        cp.indice,
                    )
                })
            } else {
                None
            };
            if let Some(r) = loja.achar_mut(routine_id) {
                r.pendente = None;
                r.ultima = Some(UltimaExecucao {
                    em_ms: agora_ms,
                    fim: relato.codigo().to_string(),
                    passo: relato.passo_que_parou(),
                    erro_categoria: relato.erro_categoria().map(String::from),
                });
            }
            ResultadoRetomada {
                card_state: CardState::Failed,
                mensagem: format!("Não foi possível executar o passo {passo_num}: {erro}"),
                novo_cartao,
                entrega: entrega_segundo_plano(routine_name, &relato),
                log_codigo: relato.codigo(),
            }
        }
        ExecucaoPassoRetomada::Retomada(relato) => match relato.fim {
            executor::Fim::Concluida => {
                if let Some(r) = loja.achar_mut(routine_id) {
                    let mesma = mesma_versao_aprovada(r, &cp.impressao_aprovada);
                    r.pendente = None;
                    r.ultima = Some(UltimaExecucao {
                        em_ms: agora_ms,
                        fim: relato.codigo().to_string(),
                        passo: None,
                        erro_categoria: None,
                    });
                    if cp.origem == crate::prepared_actions::ActionSource::ScheduledCheck && mesma {
                        r.ultimo_dia = Some(cp.dia.clone());
                    }
                }
                let total = relato.passos.len();
                let mensagem = if cp.indice.saturating_add(1) < total {
                    format!(
                        "Passo {passo_num} da rotina \"{nome_limpo}\" confirmado e rotina concluída ({total} passo(s))."
                    )
                } else {
                    format!("Passo {passo_num} da rotina \"{nome_limpo}\" executado após sua confirmação.")
                };
                ResultadoRetomada {
                    card_state: CardState::Confirmed,
                    mensagem,
                    novo_cartao: None,
                    entrega: entrega_segundo_plano(routine_name, &relato),
                    log_codigo: relato.codigo(),
                }
            }
            executor::Fim::AguardandoAprovacao(proximo_passo) => {
                let mut novo_cartao = None;
                if let Some(r) = loja.achar_mut(routine_id) {
                    let mesma = mesma_versao_aprovada(r, &cp.impressao_aprovada);
                    if let Some(novo_pendente) = relato.pendente.as_ref().filter(|_| mesma) {
                        let novo_cp = construir_checkpoint(
                            r,
                            novo_pendente,
                            &relato.resumos,
                            cp.origem,
                            &cp.escopo_gatilho,
                            cp.dia.clone(),
                            agora_ms,
                        );
                        novo_cartao =
                            Some(construir_acao_passo_de_checkpoint(r, &novo_cp, agora_ms));
                        r.pendente = Some(novo_cp);
                    } else {
                        r.pendente = None;
                    }
                    r.ultima = Some(UltimaExecucao {
                        em_ms: agora_ms,
                        fim: relato.codigo().to_string(),
                        passo: relato.passo_que_parou(),
                        erro_categoria: None,
                    });
                }
                ResultadoRetomada {
                    card_state: CardState::Confirmed,
                    mensagem: format!(
                        "Passo {passo_num} da rotina \"{nome_limpo}\" executado. Passo {proximo_passo} aguarda sua confirmação em Esperando você."
                    ),
                    novo_cartao,
                    entrega: EntregaSegundoPlano::Nenhuma,
                    log_codigo: relato.codigo(),
                }
            }
            _ => {
                if let Some(r) = loja.achar_mut(routine_id) {
                    r.pendente = None;
                    r.ultima = Some(UltimaExecucao {
                        em_ms: agora_ms,
                        fim: relato.codigo().to_string(),
                        passo: relato.passo_que_parou(),
                        erro_categoria: relato.erro_categoria().map(String::from),
                    });
                }
                ResultadoRetomada {
                    card_state: CardState::Failed,
                    mensagem: relato.texto(routine_name),
                    novo_cartao: None,
                    entrega: entrega_segundo_plano(routine_name, &relato),
                    log_codigo: relato.codigo(),
                }
            }
        },
    }
}

/// Executa um passo de rotina confirmado pelo dono em "Esperando você" usando
/// `executor::executar_passo_unico` e retoma os passos seguintes (`i+1..N`) em modo desacompanhado.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn executar_passo_preparado(
    app: &AppHandle,
    routine_id: String,
    routine_name: String,
    approved_fingerprint: String,
    step_index: usize,
    escopo_gatilho: String,
    tool_id: String,
    arguments: Value,
) -> (
    crate::action_cards::CardState,
    String,
    Option<String>,
    Option<String>,
) {
    use crate::action_cards::CardState;

    let _em_execucao = agendador::marcar_em_execucao(&routine_id);
    let pausado = crate::proativo::pausa_global_ativa();
    let agora_inicio = now_ms();
    let validacao = {
        let l = loja();
        validar_e_extrair_checkpoint(
            pausado,
            l.achar(&routine_id),
            &approved_fingerprint,
            step_index,
            &tool_id,
            &escopo_gatilho,
            agora_inicio,
        )
    };
    let (rotina, cp) = match validacao {
        Ok(par) => par,
        Err(msg) => return (CardState::Failed, msg, Some(routine_id), None),
    };
    let Some(runtime) = app.try_state::<MochiRuntime>() else {
        return (
            CardState::Failed,
            "O assistente não está pronto para executar este passo agora.".to_string(),
            Some(routine_id),
            None,
        );
    };
    let tool_ctx = crate::mochi::host::context(crate::proativo::pausa_global_ativa())
        .await
        .with_routine_capabilities();
    let execucao = executar_passo_e_retomar_com_runtime(
        &runtime,
        &tool_ctx,
        app,
        &rotina,
        &cp,
        arguments,
        &runtime.registry,
        PRAZO_TURNO,
    )
    .await;
    let nome_real = if rotina.nome.is_empty() {
        routine_name
    } else {
        rotina.nome.clone()
    };
    let resultado = {
        let mut l = loja();
        let res = aplicar_pos_retomada(&mut l, &routine_id, &nome_real, &cp, execucao, now_ms());
        persistir(&l);
        res
    };
    if let Some(spec) = resultado.novo_cartao {
        if crate::prepared_actions::register(spec).is_some() {
            crate::prepared_actions::emit_changed(app);
        }
    }
    crate::log::line(frase_de_log(resultado.log_codigo));
    avisar_hub();
    entregar_segundo_plano(app, resultado.entrega).await;
    (
        resultado.card_state,
        resultado.mensagem,
        Some(routine_id),
        None,
    )
}

fn aplicar_resultado_desacompanhada(
    loja: &mut Loja,
    id: &str,
    relato: &Relato,
    origem: crate::prepared_actions::ActionSource,
    escopo_gatilho: &str,
    impressao_inicial: &str,
    agora_ms: i64,
) -> Option<crate::prepared_actions::PreparedActionSpec> {
    let r = loja.achar_mut(id)?;
    r.ultima = Some(UltimaExecucao {
        em_ms: agora_ms,
        fim: relato.codigo().to_string(),
        passo: relato.passo_que_parou(),
        erro_categoria: relato.erro_categoria().map(String::from),
    });
    if matches!(relato.fim, executor::Fim::AguardandoAprovacao(_)) {
        let mesma = mesma_versao_aprovada(r, impressao_inicial);
        if let Some(pendente) = relato.pendente.as_ref().filter(|_| mesma) {
            let cp = construir_checkpoint(
                r,
                pendente,
                &relato.resumos,
                origem,
                escopo_gatilho,
                modelo::dia_de(agora_ms),
                agora_ms,
            );
            let spec = construir_acao_passo_de_checkpoint(r, &cp, agora_ms);
            r.pendente = Some(cp);
            return Some(spec);
        }
    }
    r.pendente = None;
    None
}

fn aplicar_resultado_manual(loja: &mut Loja, id: &str, relato: &Relato, agora_ms: i64) {
    if let Some(r) = loja.achar_mut(id) {
        r.pendente = None;
        r.ultima = Some(UltimaExecucao {
            em_ms: agora_ms,
            fim: relato.codigo().to_string(),
            passo: relato.passo_que_parou(),
            erro_categoria: relato.erro_categoria().map(String::from),
        });
    }
}

/// Remove cartões `RoutineStep` pendentes anteriores da rotina e registra o novo checkpoint (se
/// houver). Devolve `true` quando a fila mudou e precisa notificar o Hub e a ilha.
fn sincronizar_cartao_passo_apos_execucao(
    store: &crate::prepared_actions::PreparedActionStore,
    routine_id: &str,
    novo_cartao: Option<crate::prepared_actions::PreparedActionSpec>,
    agora_ms: i64,
) -> bool {
    let invalidated = store.invalidate_routine_step_cards(routine_id);
    let registered = novo_cartao
        .and_then(|spec| store.propose(spec, agora_ms).ok())
        .is_some();
    invalidated > 0 || registered
}

/// Roda uma rotina em modo desacompanhado (horário ou vigia): executa passos seguros e prepara
/// o primeiro passo que exige confirmação em "Esperando você", sem bloquear no pipe ao vivo.
pub async fn rodar_rotina_desacompanhada(
    app: &AppHandle,
    runtime: &MochiRuntime,
    id: &str,
    origem: crate::prepared_actions::ActionSource,
    escopo_gatilho: &str,
) -> (String, Relato) {
    let rotina = loja().achar(id).cloned();
    let Some(rotina) = rotina else {
        return (
            String::new(),
            Relato::nao_rodou("a rotina não existe mais.".into()),
        );
    };
    let _em_execucao = agendador::marcar_em_execucao(id);
    let impressao_inicial = rotina.impressao();
    let tool_ctx = crate::mochi::host::context(crate::proativo::pausa_global_ativa())
        .await
        .with_routine_capabilities();
    let relato = executor::executar_desacompanhada(
        runtime,
        &tool_ctx,
        app,
        &rotina,
        &runtime.registry,
        PRAZO_TURNO,
    )
    .await;
    let spec = {
        let mut l = loja();
        let spec = aplicar_resultado_desacompanhada(
            &mut l,
            id,
            &relato,
            origem,
            escopo_gatilho,
            &impressao_inicial,
            now_ms(),
        );
        persistir(&l);
        spec
    };
    if sincronizar_cartao_passo_apos_execucao(
        crate::prepared_actions::global_store(),
        id,
        spec,
        now_ms(),
    ) {
        crate::prepared_actions::emit_changed(app);
    }
    crate::proativo::politica::with_policy_mut(|p| {
        executor::registrar_resultado_na_politica(p, id, &relato.fim, now_ms());
    });
    crate::log::line(frase_de_log(relato.codigo()));
    avisar_hub();
    (rotina.nome, relato)
}

/// Roda uma rotina pelo mesmo caminho das ferramentas do chat e grava só o código do resultado.
pub async fn rodar_rotina(app: &AppHandle, runtime: &MochiRuntime, id: &str) -> (String, Relato) {
    let rotina = loja().achar(id).cloned();
    let Some(rotina) = rotina else {
        return (
            String::new(),
            Relato::nao_rodou("a rotina não existe mais.".into()),
        );
    };
    let tool_ctx = crate::mochi::host::context(crate::proativo::pausa_global_ativa())
        .await
        .with_routine_capabilities();
    let app_for_requester = app.clone();
    let runtime_for_requester = runtime.clone();
    let relato = executor::executar(
        runtime,
        &tool_ctx,
        move |run_id| {
            Box::new(TauriApprovalRequester::for_run(
                app_for_requester,
                runtime_for_requester,
                run_id,
            ))
        },
        app,
        &rotina,
        &runtime.registry,
        PRAZO_TURNO,
    )
    .await;
    crate::log::line(frase_de_log(relato.codigo()));
    {
        let mut l = loja();
        aplicar_resultado_manual(&mut l, id, &relato, now_ms());
        persistir(&l);
    }
    if sincronizar_cartao_passo_apos_execucao(
        crate::prepared_actions::global_store(),
        id,
        None,
        now_ms(),
    ) {
        crate::prepared_actions::emit_changed(app);
    }
    avisar_hub();
    (rotina.nome, relato)
}

// ── Gatilho: pedido ───────────────────────────────────────────────────────────

/// "rodar NOME" no chat do Lumen (e na voz, que entra pelo mesmo caminho). Só responde quando existe
/// uma rotina com esse nome; senão devolve `None` e o texto segue como conversa normal.
pub async fn pedido_no_chat(
    app: &AppHandle,
    runtime: &MochiRuntime,
    texto: &str,
) -> Option<String> {
    let nome = gatilho::parse_pedido(texto)?;
    let rotina = loja().achar_por_nome(&nome)?.clone();
    registrar_execucao_manual(&rotina, &runtime.registry);
    let (nome, relato) = rodar_rotina(app, runtime, &rotina.id).await;
    Some(relato.texto(&nome))
}

/// "rodar NOME" no chat próprio da J7: sempre responde, achando ou não a rotina.
pub async fn pedido_no_chat_proprio(app: &AppHandle, nome: &str) -> String {
    let Some(runtime) = app.try_state::<MochiRuntime>() else {
        return "Não consegui rodar agora. Abra o Lumen no computador.".into();
    };
    let achada = loja().achar_por_nome(nome).cloned();
    match achada {
        Some(rotina) => {
            registrar_execucao_manual(&rotina, &runtime.registry);
            let (nome, relato) = rodar_rotina(app, &runtime, &rotina.id).await;
            relato.texto(&nome)
        }
        None => "Não achei uma rotina com esse nome.".into(),
    }
}

// ── Gatilho: vigia (chamado pelo vigia) ──────────────────────────────

/// Entrega decidida para o resultado de uma rotina executada em segundo plano (horário ou vigia).
#[derive(Clone, Debug, PartialEq, Eq)]
enum EntregaSegundoPlano {
    Nenhuma,
    Resumo { nome: String, texto: String },
    Falha { nome: String, texto: String },
}

/// Decide se o resultado de uma rotina em segundo plano deve ser entregue ao broker:
/// - `Concluida` com `resumos` não vazios -> entrega efêmera de resumo;
/// - falhas reais (tudo exceto `Concluida` e `Pausada`) -> entrega de falha;
/// - `Pausada` ou `Concluida` sem resumos -> nada a entregar.
fn entrega_segundo_plano(nome: &str, relato: &Relato) -> EntregaSegundoPlano {
    if matches!(relato.fim, executor::Fim::Concluida) {
        if relato.resumos.iter().any(|s| !s.trim().is_empty()) {
            return EntregaSegundoPlano::Resumo {
                nome: nome.to_string(),
                texto: relato.texto(nome),
            };
        }
        return EntregaSegundoPlano::Nenhuma;
    }
    if deve_notificar_falha(&relato.fim) {
        return EntregaSegundoPlano::Falha {
            nome: nome.to_string(),
            texto: relato.texto(nome),
        };
    }
    EntregaSegundoPlano::Nenhuma
}

fn planejar_entregas_vigia(
    snapshot: &Loja,
    relatos: &[(String, Relato)],
) -> Vec<EntregaSegundoPlano> {
    relatos
        .iter()
        .map(|(id, relato)| {
            let nome = snapshot.achar(id).map(|r| r.nome.as_str()).unwrap_or("");
            entrega_segundo_plano(nome, relato)
        })
        .collect()
}

async fn entregar_segundo_plano(app: &AppHandle, entrega: EntregaSegundoPlano) {
    match entrega {
        EntregaSegundoPlano::Nenhuma => {}
        EntregaSegundoPlano::Resumo { nome, texto } => {
            let _ = crate::proativo::broker::deliver_routine_summary(app, &nome, &texto).await;
        }
        EntregaSegundoPlano::Falha { nome, texto } => {
            let _ = crate::proativo::broker::deliver_routine_failure(app, &nome, &texto).await;
        }
    }
}

/// Chamada pelo vigia quando um vigia dispara: roda, em ordem, as rotinas **aprovadas** ligadas a
/// ele. Não roda se já há uma execução em andamento ou se o Lumen está em pausa. Devolve quantas rodaram.
pub async fn disparar_por_vigia(app: &AppHandle, vigia_id: &str) -> usize {
    let Some(runtime) = app.try_state::<MochiRuntime>() else {
        return 0;
    };
    let livre = !runtime.has_active_run() && !crate::proativo::pausa_global_ativa();
    let snapshot = loja().clone();
    let escopo = format!("vigia:{vigia_id}:{}", modelo::dia_de(now_ms()));
    let relatos = gatilho::disparar(livre, vigia_id, &snapshot, |id| {
        let app = app.clone();
        let runtime = runtime.inner().clone();
        let escopo = escopo.clone();
        async move {
            rodar_rotina_desacompanhada(
                &app,
                &runtime,
                &id,
                crate::prepared_actions::ActionSource::Watcher,
                &escopo,
            )
            .await
            .1
        }
    })
    .await;
    for entrega in planejar_entregas_vigia(&snapshot, &relatos) {
        entregar_segundo_plano(app, entrega).await;
    }
    relatos.len()
}

/// O vigia disparou: só cria a tarefa se há rotina aprovada ligada a ele, e não espera por ela
/// (uma rotina pode esperar o clique do dono; o ciclo do vigia não).
pub fn disparar_por_vigia_em_segundo_plano(app: &AppHandle, vigia_id: &str) {
    if gatilho::rotinas_do_vigia(&loja(), vigia_id).is_empty() {
        return;
    }
    let (app, id) = (app.clone(), vigia_id.to_string());
    tauri::async_runtime::spawn(async move {
        disparar_por_vigia(&app, &id).await;
    });
}

// ── Gatilho: horário ──────────────────────────────────────────────────────────

/// Recria (ou encerra) a tarefa de espera. Sem rotina aprovada com horário a cumprir, não cria nada.
pub fn rearmar(app: &AppHandle) {
    let minha = GERACAO.fetch_add(1, Ordering::SeqCst) + 1;
    let agora = now_ms();
    registrar_rotinas_perdidas(app, agora);
    if !agendador::precisa_tarefa(&loja(), agora) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move { laco(app, minha).await });
}

/// Só grava `ultimo_dia` quando a rotina agendada realmente concluiu com sucesso.
fn deve_marcar_ultimo_dia(fim: &executor::Fim) -> bool {
    matches!(fim, executor::Fim::Concluida)
}

/// Falhas reais de rotina agendada (exceto pausa ou passo aguardando confirmação) devem ser notificadas ao dono.
fn deve_notificar_falha(fim: &executor::Fim) -> bool {
    !matches!(
        fim,
        executor::Fim::Concluida | executor::Fim::Pausada | executor::Fim::AguardandoAprovacao(_)
    )
}

async fn laco(app: AppHandle, minha: u64) {
    let mut falhas_hoje: std::collections::HashSet<(String, String)> =
        std::collections::HashSet::new();
    let mut aguardando_hoje: std::collections::HashSet<(String, String)> =
        std::collections::HashSet::new();
    let mut dia_falhas = String::new();
    loop {
        if GERACAO.load(Ordering::SeqCst) != minha {
            return;
        }
        let agora = now_ms();
        let hoje = modelo::dia_de(agora);
        if dia_falhas != hoje {
            falhas_hoje.clear();
            aguardando_hoje.clear();
            dia_falhas = hoje.clone();
        }
        registrar_rotinas_perdidas(&app, agora);
        let _ = crate::proativo::broker::flush_held_routine_notices(&app).await;
        let devidas = agendador::devidas(&loja(), agora);
        let mut rodou_ou_pendente = false;
        for id in &devidas {
            if GERACAO.load(Ordering::SeqCst) != minha {
                return;
            }
            let chave = (id.clone(), hoje.clone());
            if falhas_hoje.contains(&chave) || aguardando_hoje.contains(&chave) {
                continue;
            }
            rodou_ou_pendente = true;
            match rodar_agendada(&app, id, &hoje).await {
                ResultadoAgendada::Falhou => {
                    falhas_hoje.insert(chave);
                }
                ResultadoAgendada::AguardandoAprovacao => {
                    aguardando_hoje.insert(chave);
                }
                ResultadoAgendada::Concluida | ResultadoAgendada::Adiada => {}
            }
        }
        let espera = agendador::dormir(&loja(), now_ms());
        match espera {
            Some(duracao) => {
                // Se só restam rotinas que já falharam ou aguardam confirmação hoje dentro da janela de 5 min, não gira a cada 1 s.
                let dormir = if !devidas.is_empty() && !rodou_ou_pendente {
                    duracao.max(agendador::FATIA_MAX)
                } else {
                    duracao
                };
                tokio::time::sleep(dormir).await;
            }
            None => return,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ResultadoAgendada {
    Concluida,
    AguardandoAprovacao,
    Adiada,
    Falhou,
}

async fn rodar_agendada(app: &AppHandle, id: &str, hoje: &str) -> ResultadoAgendada {
    let Some(runtime) = app.try_state::<MochiRuntime>() else {
        return ResultadoAgendada::Adiada;
    };
    // Outra execução em andamento ou pausa global: não atropela; a janela de 5 minutos segue valendo.
    if runtime.has_active_run() || crate::proativo::pausa_global_ativa() {
        return ResultadoAgendada::Adiada;
    }
    let (nome, relato) = rodar_rotina_desacompanhada(
        app,
        &runtime,
        id,
        crate::prepared_actions::ActionSource::ScheduledCheck,
        hoje,
    )
    .await;
    if deve_marcar_ultimo_dia(&relato.fim) {
        {
            let mut l = loja();
            if let Some(r) = l.achar_mut(id) {
                r.ultimo_dia = Some(hoje.to_string());
            }
            persistir(&l);
        }
        entregar_segundo_plano(app, entrega_segundo_plano(&nome, &relato)).await;
        return ResultadoAgendada::Concluida;
    }
    if matches!(relato.fim, executor::Fim::AguardandoAprovacao(_)) {
        return ResultadoAgendada::AguardandoAprovacao;
    }
    if deve_notificar_falha(&relato.fim) {
        if e_falha_transitoria(&relato) {
            // Guarda separada: o lock de `loja()` não pode ficar preso enquanto se registra o cartão.
            let rotina = loja().achar(id).cloned();
            if let Some(rotina) = rotina {
                let categoria = if matches!(relato.fim, executor::Fim::Prazo) {
                    Some("tempo_esgotado")
                } else {
                    relato.erro_categoria()
                };
                let ja_rodados = relato
                    .passos
                    .iter()
                    .filter(|(_, estado)| matches!(estado, executor::Estado::Feito))
                    .count();
                let spec = construir_acao_recuperacao_rotina(
                    &rotina,
                    crate::prepared_actions::RoutineRecoveryReason::TransientFailure,
                    hoje,
                    categoria,
                    ja_rodados,
                );
                if crate::prepared_actions::register(spec).is_some() {
                    crate::prepared_actions::emit_changed(app);
                }
            }
        }
        entregar_segundo_plano(app, entrega_segundo_plano(&nome, &relato)).await;
        return ResultadoAgendada::Falhou;
    }
    ResultadoAgendada::Adiada
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mochi::registry::Availability;

    /// Monta o recibo final de um passo de rotina confirmado em "Esperando você", informando
    /// quais passos seguintes rodam em seguida, até o próximo que peça confirmação.
    fn recibo_passo_confirmado(
        routine_name: &str,
        step_index: usize,
        remaining_steps: &[String],
    ) -> String {
        let nome = crate::mochi::sanitize::sanitize_external_text(routine_name, 80);
        let passo_num = step_index.saturating_add(1);
        if remaining_steps.is_empty() {
            format!("Passo {passo_num} da rotina \"{nome}\" executado após sua confirmação.")
        } else {
            let restantes = remaining_steps.join(", ");
            format!(
                "Passo {passo_num} da rotina \"{nome}\" executado após sua confirmação. Passos seguintes rodam em seguida, até o próximo que peça confirmação: {restantes}."
            )
        }
    }

    #[test]
    fn the_proposal_tool_is_hidden_outside_the_lumen_chat_and_never_saves() {
        let def = propor_tool();
        assert_eq!(def.risk, RiskLevel::Low);
        let sem = crate::mochi::registry::ToolContext::new();
        assert!(matches!(
            (def.check_availability)(&sem),
            Availability::Unavailable { .. }
        ));
        let chat = crate::mochi::registry::ToolContext::new().with_capability(ASK_CAPABILITY);
        assert_eq!((def.check_availability)(&chat), Availability::Available);
    }

    #[test]
    fn a_proposal_is_kept_in_memory_only_and_validated() {
        // Passo inválido: recusado, nada fica.
        let ruim = json!({ "nome": "x-teste-ruim", "passos": [{ "ferramenta": "nao_existe", "argumentos": {} }] });
        assert!(guardar_proposta(ruim).is_err());
        assert!(propostas().iter().all(|p| p.entrada.nome != "x-teste-ruim"));
        // Passo válido do registro padrão: vira proposta em memória em rotinas::PROPOSTAS, sem tocar o arquivo das rotinas.
        let boa = json!({ "nome": "x-teste-boa", "passos": [{ "ferramenta": "ping", "argumentos": {} }] });
        let saida = guardar_proposta(boa).unwrap();
        assert_eq!(saida["ok"], json!(true));
        assert!(propostas().iter().any(|p| p.entrada.nome == "x-teste-boa"));
        // Passo proibido: ferramentas exclusivas do chat interativo ou de clique em cartão.
        for proibida in [
            "propor_rotina",
            "perguntar_ao_dono",
            crate::mochi::previa::ID,
            crate::whatsapp::aprovar::TOOL_ID,
        ] {
            let r = json!({ "nome": "x-teste-proibida", "passos": [{ "ferramenta": proibida, "argumentos": {} }] });
            assert!(guardar_proposta(r).is_err(), "{proibida}");
        }
        // Passo de assistente elegível: aceito em proposta de rotina.
        let assistente = json!({
            "nome": "x-teste-tarefas",
            "passos": [{ "ferramenta": crate::tasks::ferramentas::BUSCAR_ID, "argumentos": { "quando": "atrasadas" } }]
        });
        assert_eq!(guardar_proposta(assistente).unwrap()["ok"], json!(true));
        {
            let mut lista = propostas();
            lista.retain(|p| !p.entrada.nome.starts_with("x-teste"));
            persistir_propostas(&lista);
        }
        crate::proativo::proposta_hub::limpar_por_prefixo("x-teste");
    }

    #[test]
    fn routine_view_exposes_eligible_assistant_tools_with_fixed_risks_and_excludes_chat_only() {
        let reg = ToolRegistry::with_default_tools();
        // Sem capacidades de rotina, nenhuma ferramenta de assistente aparece (negação por padrão).
        let vazio = ferramentas_da_view(&reg, &ToolContext::new());
        assert!(
            !vazio
                .iter()
                .any(|f| f.id == crate::tasks::ferramentas::BUSCAR_ID
                    || f.id == crate::orbit::TOOL_COMPLETE
                    || f.id == crate::web::leitura::ID
                    || f.id == crate::computer_use::leitura::ID
                    || f.id == crate::delegar::ID),
            "sem capacidades de rotina, ferramentas de assistente devem ficar ocultas"
        );

        let ctx = ToolContext::new().with_routine_capabilities();
        let lista = ferramentas_da_view(&reg, &ctx);
        let por_id: std::collections::BTreeMap<&str, &FerramentaView> =
            lista.iter().map(|f| (f.id.as_str(), f)).collect();

        for (id, risco) in [
            (crate::tasks::ferramentas::BUSCAR_ID, RiskLevel::Low),
            (crate::tasks::ferramentas::PROPOR_ID, RiskLevel::Low),
            (crate::tasks::ferramentas::CONCLUIR_ID, RiskLevel::Medium),
            (crate::orbit::TOOL_CREATE, RiskLevel::Medium),
            (crate::orbit::TOOL_COMPLETE, RiskLevel::Medium),
            (crate::orbit::TOOL_RESCHEDULE, RiskLevel::Medium),
            (crate::web::leitura::ID, RiskLevel::Low),
            (crate::web::acao::ID, RiskLevel::Medium),
            (crate::web::acao::ID_ENVIO, RiskLevel::High),
            (crate::web::download::ID, RiskLevel::High),
            (crate::computer_use::leitura::ID, RiskLevel::Low),
            (crate::computer_use::acao::ID, RiskLevel::Medium),
            (crate::delegar::ID, RiskLevel::Medium),
        ] {
            let item = por_id
                .get(id)
                .unwrap_or_else(|| panic!("{id} deveria aparecer em rotinas_view"));
            assert_eq!(item.risco, risco, "risco fixo divergente para {id}");
            assert!(item.esquema.is_object(), "esquema ausente para {id}");
        }

        for bloqueada in [
            crate::mochi::chat_bridge::ASK_TOOL_ID,
            modelo::PROPOR_TOOL_ID,
            crate::mochi::previa::ID,
            crate::whatsapp::aprovar::TOOL_ID,
        ] {
            assert!(
                !por_id.contains_key(bloqueada),
                "{bloqueada} não pode aparecer em rotinas_view"
            );
        }
    }

    #[test]
    fn at_most_three_proposals_wait_for_the_owner() {
        for i in 0..(MAX_PROPOSTAS + 2) {
            let r = json!({ "nome": format!("x-teste-max-{i}"), "passos": [{ "ferramenta": "ping", "argumentos": {} }] });
            guardar_proposta(r).unwrap();
        }
        let n_propostas = propostas()
            .iter()
            .filter(|p| p.entrada.nome.starts_with("x-teste-max-"))
            .count();
        assert!(n_propostas <= MAX_PROPOSTAS);
        let n = crate::proativo::proposta_hub::listar_no_app()
            .iter()
            .filter(|p| p.simulacao.gatilho.starts_with("x-teste-max-"))
            .count();
        assert!(n <= MAX_PROPOSTAS);
        {
            let mut lista = propostas();
            lista.retain(|p| !p.entrada.nome.starts_with("x-teste"));
            persistir_propostas(&lista);
        }
        crate::proativo::proposta_hub::limpar_por_prefixo("x-teste");
    }

    #[test]
    fn the_log_gets_fixed_phrases_only() {
        for codigo in [
            "concluida",
            "falhou",
            "pausada",
            "cancelada",
            "prazo",
            "iguais",
            "teto",
            "nao_rodou",
            "qualquer",
        ] {
            let frase = frase_de_log(codigo);
            assert!(frase.starts_with("rotinas: "));
            assert!(!frase.contains('{'));
        }
    }

    #[test]
    fn scheduled_routine_marks_ultimo_dia_only_on_success_and_notifies_on_failure() {
        assert!(deve_marcar_ultimo_dia(&executor::Fim::Concluida));
        assert!(!deve_notificar_falha(&executor::Fim::Concluida));

        assert!(!deve_marcar_ultimo_dia(&executor::Fim::Pausada));
        assert!(!deve_notificar_falha(&executor::Fim::Pausada));

        assert!(!deve_marcar_ultimo_dia(
            &executor::Fim::AguardandoAprovacao(2)
        ));
        assert!(!deve_notificar_falha(&executor::Fim::AguardandoAprovacao(
            2
        )));

        for falha in [
            executor::Fim::Falhou(1),
            executor::Fim::Cancelada,
            executor::Fim::Prazo,
            executor::Fim::Iguais,
            executor::Fim::Teto,
            executor::Fim::NaoRodou,
        ] {
            assert!(!deve_marcar_ultimo_dia(&falha), "{falha:?}");
            assert!(deve_notificar_falha(&falha), "{falha:?}");
        }
    }

    #[test]
    fn staged_routine_step_validation_rejects_pause_and_edited_routine() {
        let reg = ToolRegistry::with_default_tools();
        let mut l = Loja::default();
        let id = l
            .salvar(
                Entrada {
                    id: None,
                    nome: "Manhã".into(),
                    passos: vec![
                        Passo {
                            ferramenta: crate::tasks::ferramentas::BUSCAR_ID.into(),
                            argumentos: json!({ "quando": "hoje" }),
                        },
                        Passo {
                            ferramenta: crate::tasks::ferramentas::CONCLUIR_ID.into(),
                            argumentos: json!({ "id": "t-1" }),
                        },
                    ],
                    horario: None,
                    vigia: None,
                },
                &reg,
                1_800_000_000_000,
            )
            .unwrap();
        let imp = l.achar(&id).unwrap().impressao();
        l.aprovar(&id, &imp, &reg, 1_800_000_000_000).unwrap();

        // Válida quando aprovada, mesma impressão e sem pausa.
        assert!(validar_passo_preparado(
            false,
            l.achar(&id),
            &imp,
            1,
            crate::tasks::ferramentas::CONCLUIR_ID
        )
        .is_ok());

        // Pausa bloqueia execução.
        assert!(validar_passo_preparado(
            true,
            l.achar(&id),
            &imp,
            1,
            crate::tasks::ferramentas::CONCLUIR_ID
        )
        .is_err());

        // Editar a rotina muda a impressão e bloqueia confirmação do passo antigo.
        l.achar_mut(&id).unwrap().nome = "Manhã editada".into();
        assert!(validar_passo_preparado(
            false,
            l.achar(&id),
            &imp,
            1,
            crate::tasks::ferramentas::CONCLUIR_ID
        )
        .is_err());

        // Recibo relata os passos seguintes que rodam em seguida.
        let recibo = recibo_passo_confirmado("Manhã", 1, &["orbit_complete".into()]);
        assert!(recibo.contains("Passo 2"));
        assert!(recibo.contains("orbit_complete"));
    }

    fn rotina_de_tres_passos(nome: &str) -> Entrada {
        Entrada {
            id: None,
            nome: nome.into(),
            passos: vec![
                Passo {
                    ferramenta: "t_baixo".into(),
                    argumentos: json!({ "etiqueta": "v-1" }),
                },
                Passo {
                    ferramenta: "t_medio".into(),
                    argumentos: json!({ "etiqueta": "v-2" }),
                },
                Passo {
                    ferramenta: "t_baixo".into(),
                    argumentos: json!({ "etiqueta": "v-3" }),
                },
            ],
            horario: None,
            vigia: None,
        }
    }

    fn ponto_no_passo_dois(impressao: &str, escopo: &str, agora: i64) -> CheckpointPendente {
        CheckpointPendente {
            origem: crate::prepared_actions::ActionSource::ScheduledCheck,
            escopo_gatilho: escopo.into(),
            dia: escopo.into(),
            impressao_aprovada: impressao.into(),
            indice: 1,
            ferramenta: "t_medio".into(),
            argumentos: json!({ "etiqueta": "v-2" }),
            risco: RiskLevel::Medium,
            resumo_simulacao: "Ação de teste".into(),
            resumos_anteriores: Vec::new(),
            criado_em_ms: agora,
            expira_em_ms: agora + crate::prepared_actions::DRAFT_TTL_MS,
        }
    }

    #[test]
    fn versao_editada_no_meio_do_passo_nao_cria_ponto_nem_marca_dia() {
        let reg = modelo::testes::registro();
        let mut l = Loja::default();
        let t0 = 1_800_000_000_000;
        let dia = modelo::dia_de(t0);
        let id = l.salvar(rotina_de_tres_passos("Manhã"), &reg, t0).unwrap();
        let imp = l.achar(&id).unwrap().impressao();
        l.aprovar(&id, &imp, &reg, t0).unwrap();
        let cp = ponto_no_passo_dois(&imp, &dia, t0);
        l.achar_mut(&id).unwrap().pendente = Some(cp.clone());
        // O dono edita a rotina enquanto o passo 2 roda: a impressão muda e a aprovação some.
        l.salvar(
            Entrada {
                id: Some(id.clone()),
                ..rotina_de_tres_passos("Manhã editada")
            },
            &reg,
            t0 + 500,
        )
        .unwrap();
        assert!(!l.achar(&id).unwrap().aprovada());

        // A execução da versão antiga pede o passo 3: não pode virar ponto nem cartão.
        let pede_confirmacao = Relato {
            fim: executor::Fim::AguardandoAprovacao(3),
            motivo: None,
            passos: Vec::new(),
            resumos: Vec::new(),
            pendente: Some(executor::PassoPendente {
                indice: 2,
                ferramenta: "t_baixo".into(),
                argumentos: json!({ "etiqueta": "v-3" }),
                risco: RiskLevel::Medium,
                resumo_simulacao: "Ação de teste".into(),
                passos_restantes: Vec::new(),
            }),
        };
        let res = aplicar_pos_retomada(
            &mut l,
            &id,
            "Manhã",
            &cp,
            ExecucaoPassoRetomada::Retomada(pede_confirmacao.clone()),
            t0 + 1_000,
        );
        assert!(res.novo_cartao.is_none());
        assert!(l.achar(&id).unwrap().pendente.is_none());

        // Versão antiga concluída: não marca `ultimo_dia` da versão nova.
        let concluida = Relato {
            fim: executor::Fim::Concluida,
            motivo: None,
            passos: Vec::new(),
            resumos: Vec::new(),
            pendente: None,
        };
        aplicar_pos_retomada(
            &mut l,
            &id,
            "Manhã",
            &cp,
            ExecucaoPassoRetomada::Retomada(concluida),
            t0 + 2_000,
        );
        assert!(l.achar(&id).unwrap().ultimo_dia.is_none());

        // Caminho agendado: mesma regra ao gravar o novo ponto.
        let spec = aplicar_resultado_desacompanhada(
            &mut l,
            &id,
            &pede_confirmacao,
            crate::prepared_actions::ActionSource::ScheduledCheck,
            &dia,
            &imp,
            t0 + 3_000,
        );
        assert!(spec.is_none());
        assert!(l.achar(&id).unwrap().pendente.is_none());
    }

    #[test]
    fn cartao_de_outro_disparo_nao_executa_o_ponto_atual() {
        let reg = modelo::testes::registro();
        let mut l = Loja::default();
        let t0 = 1_800_000_000_000;
        let id = l.salvar(rotina_de_tres_passos("Manhã"), &reg, t0).unwrap();
        let imp = l.achar(&id).unwrap().impressao();
        l.aprovar(&id, &imp, &reg, t0).unwrap();
        l.achar_mut(&id).unwrap().pendente = Some(ponto_no_passo_dois(&imp, "2026-12-19", t0));
        // Cartão de outro disparo (escopo diferente) não executa o ponto atual.
        assert!(validar_e_extrair_checkpoint(
            false,
            l.achar(&id),
            &imp,
            1,
            "t_medio",
            "2026-12-20",
            t0 + 1_000
        )
        .is_err());
        assert!(validar_e_extrair_checkpoint(
            false,
            l.achar(&id),
            &imp,
            1,
            "t_medio",
            "2026-12-19",
            t0 + 1_000
        )
        .is_ok());
    }

    #[test]
    fn background_delivery_routes_read_summaries_and_non_paused_failures() {
        let com_resumo = Relato {
            fim: executor::Fim::Concluida,
            motivo: None,
            passos: vec![(
                crate::tasks::ferramentas::BUSCAR_ID.into(),
                executor::Estado::Feito,
            )],
            resumos: vec!["tarefas_buscar: 1 tarefa(s) (Revisar PR).".into()],
            pendente: None,
        };
        assert!(deve_marcar_ultimo_dia(&com_resumo.fim));
        assert_eq!(
            entrega_segundo_plano("Manhã", &com_resumo),
            EntregaSegundoPlano::Resumo {
                nome: "Manhã".into(),
                texto: com_resumo.texto("Manhã"),
            }
        );

        let sem_resumo = Relato {
            fim: executor::Fim::Concluida,
            motivo: None,
            passos: vec![("ping".into(), executor::Estado::Feito)],
            resumos: Vec::new(),
            pendente: None,
        };
        assert_eq!(
            entrega_segundo_plano("Silenciosa", &sem_resumo),
            EntregaSegundoPlano::Nenhuma
        );

        let resumo_vazio = Relato {
            fim: executor::Fim::Concluida,
            motivo: None,
            passos: vec![("ping".into(), executor::Estado::Feito)],
            resumos: vec!["   ".into()],
            pendente: None,
        };
        assert_eq!(
            entrega_segundo_plano("Vazia", &resumo_vazio),
            EntregaSegundoPlano::Nenhuma
        );

        let pausada = Relato {
            fim: executor::Fim::Pausada,
            motivo: None,
            passos: vec![("ping".into(), executor::Estado::NaoRodou)],
            resumos: Vec::new(),
            pendente: None,
        };
        assert_eq!(
            entrega_segundo_plano("Pausa", &pausada),
            EntregaSegundoPlano::Nenhuma
        );

        let aguardando = Relato {
            fim: executor::Fim::AguardandoAprovacao(2),
            motivo: None,
            passos: vec![
                ("ping".into(), executor::Estado::Feito),
                ("t_medio".into(), executor::Estado::AguardandoAprovacao),
            ],
            resumos: Vec::new(),
            pendente: None,
        };
        assert_eq!(
            entrega_segundo_plano("Aguardando", &aguardando),
            EntregaSegundoPlano::Nenhuma
        );

        let falhou = Relato {
            fim: executor::Fim::Falhou(1),
            motivo: None,
            passos: vec![(
                "t_falha".into(),
                executor::Estado::Falhou("Falha ao executar a ferramenta: erro".into()),
            )],
            resumos: Vec::new(),
            pendente: None,
        };
        assert_eq!(
            entrega_segundo_plano("Vigia CI", &falhou),
            EntregaSegundoPlano::Falha {
                nome: "Vigia CI".into(),
                texto: falhou.texto("Vigia CI"),
            }
        );
    }

    #[test]
    fn watcher_trigger_plans_deliveries_for_every_returned_relato() {
        let reg = modelo::testes::registro();
        let mut snapshot = Loja::default();
        let passo = Passo {
            ferramenta: "t_baixo".into(),
            argumentos: json!({ "etiqueta": "v" }),
        };
        let id_ok = snapshot
            .salvar(
                Entrada {
                    id: None,
                    nome: "Resumo CI".into(),
                    passos: vec![passo.clone()],
                    horario: None,
                    vigia: Some("ci_falhou".into()),
                },
                &reg,
                1_796_000_000_001,
            )
            .unwrap();
        let id_err = snapshot
            .salvar(
                Entrada {
                    id: None,
                    nome: "Alerta CI".into(),
                    passos: vec![passo.clone()],
                    horario: None,
                    vigia: Some("ci_falhou".into()),
                },
                &reg,
                1_796_000_000_002,
            )
            .unwrap();
        let id_pausa = snapshot
            .salvar(
                Entrada {
                    id: None,
                    nome: "Pausada CI".into(),
                    passos: vec![passo],
                    horario: None,
                    vigia: Some("ci_falhou".into()),
                },
                &reg,
                1_796_000_000_003,
            )
            .unwrap();

        let relato_ok = Relato {
            fim: executor::Fim::Concluida,
            motivo: None,
            passos: vec![("t_baixo".into(), executor::Estado::Feito)],
            resumos: vec!["ler_pagina (dado externo): Build verde".into()],
            pendente: None,
        };
        let relato_err = Relato {
            fim: executor::Fim::Falhou(1),
            motivo: None,
            passos: vec![(
                "t_falha".into(),
                executor::Estado::Falhou("Tempo limite esgotado ao executar a ferramenta.".into()),
            )],
            resumos: Vec::new(),
            pendente: None,
        };
        let relato_pausa = Relato {
            fim: executor::Fim::Pausada,
            motivo: None,
            passos: vec![("t_baixo".into(), executor::Estado::NaoRodou)],
            resumos: Vec::new(),
            pendente: None,
        };

        let entregas = planejar_entregas_vigia(
            &snapshot,
            &[
                (id_ok, relato_ok.clone()),
                (id_err, relato_err.clone()),
                (id_pausa, relato_pausa),
            ],
        );
        assert_eq!(
            entregas,
            vec![
                EntregaSegundoPlano::Resumo {
                    nome: "Resumo CI".into(),
                    texto: relato_ok.texto("Resumo CI"),
                },
                EntregaSegundoPlano::Falha {
                    nome: "Alerta CI".into(),
                    texto: relato_err.texto("Alerta CI"),
                },
                EntregaSegundoPlano::Nenhuma,
            ]
        );
    }

    #[test]
    fn no_timer_exists_outside_the_scheduler_task() {
        // O único `sleep` deste módulo está no laço do agendador, que só nasce com `precisa_tarefa`.
        let fonte = include_str!("mod.rs");
        let corpo = fonte.split("#[cfg(test)]").next().unwrap();
        assert_eq!(corpo.matches("tokio::time::sleep").count(), 1);
        assert!(corpo.contains("if !agendador::precisa_tarefa"));
        for arquivo in [
            include_str!("modelo.rs"),
            include_str!("executor.rs"),
            include_str!("frase.rs"),
            include_str!("gatilho.rs"),
            include_str!("agendador.rs"),
        ] {
            let corpo = arquivo.split("#[cfg(test)]").next().unwrap();
            assert!(
                !corpo.contains("tokio::time::sleep")
                    && !corpo.contains("thread::sleep")
                    && !corpo.contains("interval(")
            );
        }
    }

    #[test]
    fn passos_view_resolves_live_preview_for_whatsapp_draft_without_persisting_text() {
        use crate::whatsapp::kanban;
        use crate::whatsapp::rascunho_tool::TOOL_ID;
        use crate::whatsapp::store::{Store, StoredMessage};

        let chat = "5500000000001@s.whatsapp.net";
        let chat_id = kanban::card_id(chat);
        let reply = "Bom dia! Segue o link da reunião semanal.";
        let mut store = Store::open(
            &std::env::temp_dir().join("lumen-rotinas-preview-never-written.enc"),
            [9u8; 32],
        )
        .unwrap();
        store.upsert(
            chat,
            "Ana Sintetica",
            vec![StoredMessage {
                id: "r3".into(),
                sender: chat.into(),
                sender_name: "Ana Sintetica".into(),
                text: reply.into(),
                ts: 1_800_000_000_000,
                from_me: true,
                media: String::new(),
            }],
        );
        let reg = ToolRegistry::with_default_tools();
        let passos = vec![Passo {
            ferramenta: TOOL_ID.to_string(),
            argumentos: json!({ "chat_id": chat_id, "msg_id": "r3" }),
        }];

        // Com cópia aberta: resolve a prévia ao vivo só para exibição no Hub.
        let views_open = passos_view_with_store(&passos, &reg, Some(&store));
        assert_eq!(views_open.len(), 1);
        assert_eq!(views_open[0].risco, Some(RiskLevel::Low));
        let previa = views_open[0].previa.as_deref().unwrap_or("");
        assert!(previa.contains("Ana Sintetica"));
        assert!(previa.contains(reply));

        // Com cópia fechada: mostra aviso de cópia fechada sem vazar texto.
        let views_closed = passos_view_with_store(&passos, &reg, None);
        assert!(views_closed[0]
            .previa
            .as_deref()
            .is_some_and(|p| p.contains("Cópia cifrada fechada")));

        // O modelo persistido em `rotinas.json` nunca contém o texto da mensagem.
        let mut loja = Loja::default();
        let entrada = Entrada {
            id: None,
            nome: "Resposta semanal: Ana Sintetica".into(),
            passos,
            horario: None,
            vigia: None,
        };
        loja.salvar(entrada, &reg, 1_800_000_000_000).unwrap();
        let persisted = serde_json::to_string(&loja).unwrap();
        assert!(!persisted.contains(reply));
    }

    fn test_runtime(tag: &str) -> (std::path::PathBuf, MochiRuntime, ToolRegistry) {
        use std::sync::atomic::AtomicUsize;
        use std::sync::Arc;
        static SEQ: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "lumen-rotinas-mod-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(crate::mochi::permissions::PERMISSIONS_FILE_NAME),
            "{\"version\":1,\"alwaysAllow\":[]}\n",
        )
        .unwrap();
        let engine = Arc::new(crate::mochi::permissions::PermissionEngine::load_from(
            dir.join(crate::mochi::permissions::PERMISSIONS_FILE_NAME),
        ));
        let reg = modelo::testes::registro();
        let rt = MochiRuntime::new_with_parts(
            Arc::new(modelo::testes::registro()),
            engine,
            Arc::new(crate::mochi::audit::AuditLog::new_in_memory()),
        );
        (dir, rt, reg)
    }

    #[test]
    fn confirming_middle_gated_step_resumes_remaining_steps_and_updates_ultima_and_ultimo_dia() {
        let (dir, rt, reg) = test_runtime("resume-3");
        let mut l = Loja::default();
        let t0 = 1_800_000_000_000;
        let dia = modelo::dia_de(t0);
        let id = l
            .salvar(
                Entrada {
                    id: None,
                    nome: "Manhã".into(),
                    passos: vec![
                        Passo {
                            ferramenta: "t_baixo".into(),
                            argumentos: json!({ "etiqueta": "m3-1" }),
                        },
                        Passo {
                            ferramenta: "t_alto".into(),
                            argumentos: json!({ "etiqueta": "m3-2" }),
                        },
                        Passo {
                            ferramenta: "t_baixo".into(),
                            argumentos: json!({ "etiqueta": "m3-3" }),
                        },
                    ],
                    horario: None,
                    vigia: None,
                },
                &reg,
                t0,
            )
            .unwrap();
        let imp = l.achar(&id).unwrap().impressao();
        l.aprovar(&id, &imp, &reg, t0).unwrap();

        let sink = crate::mochi::chat_bridge::MemoryRunStateSink::default();
        let tokio_rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let rotina = l.achar(&id).unwrap().clone();
        let relato_inicial = tokio_rt.block_on(executor::executar_desacompanhada(
            &rt,
            &ToolContext::new(),
            &sink,
            &rotina,
            &reg,
            PRAZO_TURNO,
        ));
        assert_eq!(relato_inicial.fim, executor::Fim::AguardandoAprovacao(2));

        let spec = aplicar_resultado_desacompanhada(
            &mut l,
            &id,
            &relato_inicial,
            crate::prepared_actions::ActionSource::ScheduledCheck,
            &dia,
            &imp,
            t0,
        )
        .expect("cartão preparado");
        assert_eq!(spec.idempotency_key, format!("routine_step:{id}:{dia}:1"));
        assert!(l.achar(&id).unwrap().pendente.is_some());
        assert_eq!(
            l.achar(&id)
                .unwrap()
                .ultima
                .as_ref()
                .map(|u| u.fim.as_str()),
            Some("aguardando_aprovacao")
        );

        let (rotina_snap, cp) =
            validar_e_extrair_checkpoint(false, l.achar(&id), &imp, 1, "t_alto", &dia, t0 + 5_000)
                .expect("checkpoint válido");
        let execucao = tokio_rt.block_on(executar_passo_e_retomar_com_runtime(
            &rt,
            &ToolContext::new(),
            &sink,
            &rotina_snap,
            &cp,
            cp.argumentos.clone(),
            &reg,
            PRAZO_TURNO,
        ));
        let res = aplicar_pos_retomada(&mut l, &id, "Manhã", &cp, execucao, t0 + 10_000);
        assert_eq!(res.card_state, crate::action_cards::CardState::Confirmed);
        assert!(res.novo_cartao.is_none());
        assert_eq!(
            modelo::testes::rodou("m3-"),
            vec!["t_baixo:m3-1", "t_alto:m3-2", "t_baixo:m3-3"]
        );

        let r = l.achar(&id).unwrap();
        assert!(r.pendente.is_none());
        assert_eq!(r.ultimo_dia.as_deref(), Some(dia.as_str()));
        assert_eq!(r.ultima.as_ref().map(|u| u.fim.as_str()), Some("concluida"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn two_gated_steps_advance_checkpoint_and_stage_second_card() {
        let (dir, rt, reg) = test_runtime("resume-4");
        let mut l = Loja::default();
        let t0 = 1_800_000_000_000;
        let dia = modelo::dia_de(t0);
        let id = l
            .salvar(
                Entrada {
                    id: None,
                    nome: "Dupla".into(),
                    passos: vec![
                        Passo {
                            ferramenta: "t_baixo".into(),
                            argumentos: json!({ "etiqueta": "m4-1" }),
                        },
                        Passo {
                            ferramenta: "t_alto".into(),
                            argumentos: json!({ "etiqueta": "m4-2" }),
                        },
                        Passo {
                            ferramenta: "t_baixo".into(),
                            argumentos: json!({ "etiqueta": "m4-3" }),
                        },
                        Passo {
                            ferramenta: "t_alto".into(),
                            argumentos: json!({ "etiqueta": "m4-4" }),
                        },
                    ],
                    horario: None,
                    vigia: None,
                },
                &reg,
                t0,
            )
            .unwrap();
        let imp = l.achar(&id).unwrap().impressao();
        l.aprovar(&id, &imp, &reg, t0).unwrap();

        let sink = crate::mochi::chat_bridge::MemoryRunStateSink::default();
        let tokio_rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let rotina = l.achar(&id).unwrap().clone();
        let r1 = tokio_rt.block_on(executor::executar_desacompanhada(
            &rt,
            &ToolContext::new(),
            &sink,
            &rotina,
            &reg,
            PRAZO_TURNO,
        ));
        let escopo = format!("vigia:ci:{dia}");
        aplicar_resultado_desacompanhada(
            &mut l,
            &id,
            &r1,
            crate::prepared_actions::ActionSource::Watcher,
            &escopo,
            &imp,
            t0,
        )
        .expect("cartão passo 2");

        // Confirma passo 2: roda passo 2 e passo 3, avança checkpoint para passo 4.
        let (snap, cp1) = validar_e_extrair_checkpoint(
            false,
            l.achar(&id),
            &imp,
            1,
            "t_alto",
            &escopo,
            t0 + 1_000,
        )
        .unwrap();
        let exec1 = tokio_rt.block_on(executar_passo_e_retomar_com_runtime(
            &rt,
            &ToolContext::new(),
            &sink,
            &snap,
            &cp1,
            cp1.argumentos.clone(),
            &reg,
            PRAZO_TURNO,
        ));
        let res1 = aplicar_pos_retomada(&mut l, &id, "Dupla", &cp1, exec1, t0 + 2_000);
        assert_eq!(res1.card_state, crate::action_cards::CardState::Confirmed);
        let card2 = res1.novo_cartao.expect("novo cartão para passo 4");
        assert_eq!(
            card2.idempotency_key,
            format!("routine_step:{id}:{escopo}:3")
        );
        assert_eq!(
            l.achar(&id).unwrap().pendente.as_ref().map(|p| p.indice),
            Some(3)
        );
        assert_eq!(
            l.achar(&id).unwrap().ultima.as_ref().and_then(|u| u.passo),
            Some(4)
        );
        assert_eq!(
            modelo::testes::rodou("m4-"),
            vec!["t_baixo:m4-1", "t_alto:m4-2", "t_baixo:m4-3"]
        );

        // Confirma passo 4: conclui rotina e limpa checkpoint.
        let (snap2, cp2) = validar_e_extrair_checkpoint(
            false,
            l.achar(&id),
            &imp,
            3,
            "t_alto",
            &escopo,
            t0 + 3_000,
        )
        .unwrap();
        let exec2 = tokio_rt.block_on(executar_passo_e_retomar_com_runtime(
            &rt,
            &ToolContext::new(),
            &sink,
            &snap2,
            &cp2,
            cp2.argumentos.clone(),
            &reg,
            PRAZO_TURNO,
        ));
        let res2 = aplicar_pos_retomada(&mut l, &id, "Dupla", &cp2, exec2, t0 + 4_000);
        assert_eq!(res2.card_state, crate::action_cards::CardState::Confirmed);
        assert!(res2.novo_cartao.is_none());
        assert!(l.achar(&id).unwrap().pendente.is_none());
        assert_eq!(
            l.achar(&id)
                .unwrap()
                .ultima
                .as_ref()
                .map(|u| u.fim.as_str()),
            Some("concluida")
        );
        assert_eq!(
            modelo::testes::rodou("m4-"),
            vec!["t_baixo:m4-1", "t_alto:m4-2", "t_baixo:m4-3", "t_alto:m4-4"]
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn restart_rehydrates_unexpired_card_and_dismiss_clears_checkpoint() {
        let reg = modelo::testes::registro();
        let mut l = Loja::default();
        let t0 = 1_800_000_000_000;
        let dia = modelo::dia_de(t0);
        let id = l
            .salvar(
                Entrada {
                    id: None,
                    nome: "Reinicio".into(),
                    passos: vec![
                        Passo {
                            ferramenta: "t_baixo".into(),
                            argumentos: json!({ "etiqueta": "r-1" }),
                        },
                        Passo {
                            ferramenta: "t_medio".into(),
                            argumentos: json!({ "etiqueta": "r-2" }),
                        },
                    ],
                    horario: Some(Horario {
                        hora: 8,
                        minuto: 0,
                        ..Horario::default()
                    }),
                    vigia: None,
                },
                &reg,
                t0,
            )
            .unwrap();
        let imp = l.achar(&id).unwrap().impressao();
        l.aprovar(&id, &imp, &reg, t0).unwrap();

        let relato_pausa = Relato {
            fim: executor::Fim::AguardandoAprovacao(2),
            motivo: None,
            passos: vec![
                ("t_baixo".into(), executor::Estado::Feito),
                ("t_medio".into(), executor::Estado::AguardandoAprovacao),
            ],
            resumos: vec!["tarefas_buscar: 1 tarefa(s).".into()],
            pendente: Some(executor::PassoPendente {
                indice: 1,
                ferramenta: "t_medio".into(),
                argumentos: json!({ "etiqueta": "r-2" }),
                risco: RiskLevel::Medium,
                resumo_simulacao: "Ação de teste".into(),
                passos_restantes: Vec::new(),
            }),
        };
        let original_spec = aplicar_resultado_desacompanhada(
            &mut l,
            &id,
            &relato_pausa,
            crate::prepared_actions::ActionSource::ScheduledCheck,
            &dia,
            &imp,
            t0,
        )
        .unwrap();

        // Simula reinício: grava e recarrega `rotinas.json` e re-hidrata num `PreparedActionStore` vazio.
        let dir = std::env::temp_dir().join(format!("lumen-rotinas-rehyd-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(modelo::gravar(&dir, &l));
        let mut recarregada = modelo::carregar(&dir);

        let t_restart = t0 + 3_600_000;
        let specs = prepared_routine_step_specs_de(&recarregada, t_restart);
        assert_eq!(specs.len(), 1);
        assert_eq!(specs[0].idempotency_key, original_spec.idempotency_key);

        let store = crate::prepared_actions::PreparedActionStore::new();
        let restored = store.propose(specs[0].clone(), t_restart).unwrap();
        assert_eq!(
            restored.expires_at_ms,
            Some(t0 + crate::prepared_actions::DRAFT_TTL_MS)
        );
        let tok = restored.decision_token.clone().expect("novo token");

        // Expirado após 24h não re-hidrata.
        assert!(prepared_routine_step_specs_de(
            &recarregada,
            t0 + crate::prepared_actions::DRAFT_TTL_MS
        )
        .is_empty());

        // Dispensar limpa `pendente`, marca `ultima` como `cancelada` e impede reaparição.
        let (_denied, info) = store
            .dismiss_with_routine_info(&restored.id, &tok, t_restart + 1_000)
            .unwrap();
        let (rid, step_idx) = info.expect("routine info");
        assert_eq!(rid, id);
        assert_eq!(step_idx, 1);
        assert!(dispensar_passo_pendente_na_loja(
            &mut recarregada,
            &rid,
            step_idx,
            Some(dia.as_str()),
            t_restart + 1_000
        ));
        assert!(recarregada.achar(&id).unwrap().pendente.is_none());
        assert_eq!(
            recarregada
                .achar(&id)
                .unwrap()
                .ultima
                .as_ref()
                .map(|u| u.fim.as_str()),
            Some("cancelada")
        );
        assert!(prepared_routine_step_specs_de(&recarregada, t_restart + 2_000).is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn failure_during_resumed_step_clears_checkpoint_and_plans_failure_alert() {
        let (dir, rt, reg) = test_runtime("resume-fail");
        let mut l = Loja::default();
        let t0 = 1_800_000_000_000;
        let dia = modelo::dia_de(t0);
        let id = l
            .salvar(
                Entrada {
                    id: None,
                    nome: "Falha".into(),
                    passos: vec![
                        Passo {
                            ferramenta: "t_alto".into(),
                            argumentos: json!({ "etiqueta": "rf-1" }),
                        },
                        Passo {
                            ferramenta: "t_falha".into(),
                            argumentos: json!({ "etiqueta": "rf-2" }),
                        },
                    ],
                    horario: None,
                    vigia: None,
                },
                &reg,
                t0,
            )
            .unwrap();
        let imp = l.achar(&id).unwrap().impressao();
        l.aprovar(&id, &imp, &reg, t0).unwrap();

        let sink = crate::mochi::chat_bridge::MemoryRunStateSink::default();
        let tokio_rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let rotina = l.achar(&id).unwrap().clone();
        let r1 = tokio_rt.block_on(executor::executar_desacompanhada(
            &rt,
            &ToolContext::new(),
            &sink,
            &rotina,
            &reg,
            PRAZO_TURNO,
        ));
        aplicar_resultado_desacompanhada(
            &mut l,
            &id,
            &r1,
            crate::prepared_actions::ActionSource::ScheduledCheck,
            &dia,
            &imp,
            t0,
        )
        .unwrap();

        let (snap, cp) =
            validar_e_extrair_checkpoint(false, l.achar(&id), &imp, 0, "t_alto", &dia, t0 + 1_000)
                .unwrap();
        let exec = tokio_rt.block_on(executar_passo_e_retomar_com_runtime(
            &rt,
            &ToolContext::new(),
            &sink,
            &snap,
            &cp,
            cp.argumentos.clone(),
            &reg,
            PRAZO_TURNO,
        ));
        let res = aplicar_pos_retomada(&mut l, &id, "Falha", &cp, exec, t0 + 2_000);
        assert_eq!(res.card_state, crate::action_cards::CardState::Failed);
        assert!(matches!(res.entrega, EntregaSegundoPlano::Falha { .. }));
        let r = l.achar(&id).unwrap();
        assert!(r.pendente.is_none());
        assert_eq!(r.ultima.as_ref().map(|u| u.fim.as_str()), Some("falhou"));
        assert_eq!(r.ultima.as_ref().and_then(|u| u.passo), Some(2));
        assert!(r.ultimo_dia.is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn rotina_bloqueia_quando_pausa_global_do_silencio_esta_ligada() {
        let _guard = crate::proativo::pausa_global_test_guard();
        let reg = ToolRegistry::with_default_tools();
        let mut loja = Loja::default();
        let entrada = Entrada {
            id: None,
            nome: "Rotina de teste".into(),
            passos: vec![Passo {
                ferramenta: "ping".into(),
                argumentos: json!({}),
            }],
            horario: None,
            vigia: None,
        };
        let id = loja.salvar(entrada, &reg, 1_800_000_000_000).unwrap();
        let rotina = loja.achar(&id).unwrap();
        let fp = rotina.impressao();

        crate::proativo::silencio::definir_pausa_global_em_memoria_para_teste(true);
        let pausado = crate::proativo::pausa_global_ativa();
        assert!(pausado);
        let res = validar_passo_preparado(pausado, Some(rotina), &fp, 0, "ping");
        assert!(
            res.is_err(),
            "pausa global do silêncio deve recusar passo preparado"
        );
    }

    #[test]
    fn registrar_execucao_manual_guarda_apenas_rotina_aprovada_sem_horario_e_respeita_limite() {
        let reg = ToolRegistry::with_default_tools();
        let mut loja = Loja::default();
        let now = 1_796_646_600_000; // 2026-12-07 09:30 America/Sao_Paulo (segunda)
        let id = loja
            .salvar(
                Entrada {
                    id: None,
                    nome: "Checagem manual".into(),
                    passos: vec![Passo {
                        ferramenta: "ping".into(),
                        argumentos: json!({}),
                    }],
                    horario: None,
                    vigia: None,
                },
                &reg,
                now,
            )
            .unwrap();

        // Ainda não aprovada: não registra.
        let mut hist = Vec::new();
        let r_nao_aprovada = loja.achar(&id).unwrap().clone();
        assert!(!registrar_execucao_manual_em(
            &mut hist,
            &r_nao_aprovada,
            &reg,
            now
        ));
        assert!(hist.is_empty());

        // Depois de aprovada e sem horário: registra só semana, dia da semana e hora cheia.
        let fp = r_nao_aprovada.impressao();
        loja.aprovar(&id, &fp, &reg, now).unwrap();
        let r_aprovada = loja.achar(&id).unwrap().clone();
        assert!(registrar_execucao_manual_em(
            &mut hist,
            &r_aprovada,
            &reg,
            now
        ));
        assert_eq!(hist.len(), 1);
        assert_eq!(hist[0].rotina_id, id);
        assert_eq!(hist[0].dia_semana, 0);
        assert_eq!(hist[0].hora, 9);

        // Limite em memória (MAX_EXECUCOES_MANUAIS) nunca cresce sem teto.
        for i in 0..(MAX_EXECUCOES_MANUAIS + 25) {
            registrar_execucao_manual_em(&mut hist, &r_aprovada, &reg, now + (i as i64) * 60_000);
        }
        assert_eq!(hist.len(), MAX_EXECUCOES_MANUAIS);

        // Com horário já definido: não registra.
        let mut r_agendada = r_aprovada;
        r_agendada.horario = Some(Horario {
            hora: 9,
            minuto: 0,
            ate: None,
            dias: vec![0],
            em: None,
        });
        let fp_ag = r_agendada.impressao();
        r_agendada.aprovacao = Some(fp_ag);
        let antes = hist.len();
        assert!(!registrar_execucao_manual_em(
            &mut hist,
            &r_agendada,
            &reg,
            now
        ));
        assert_eq!(hist.len(), antes);
    }

    #[test]
    fn transient_failure_classification_separates_availability_errors_from_permanent_blocks() {
        let transitorio_tempo = Relato {
            fim: executor::Fim::Falhou(1),
            motivo: None,
            passos: vec![(
                "ler_pagina".into(),
                executor::Estado::Falhou("Tempo limite esgotado".into()),
            )],
            resumos: Vec::new(),
            pendente: None,
        };
        assert!(e_falha_transitoria(&transitorio_tempo));

        let transitorio_prazo = Relato {
            fim: executor::Fim::Prazo,
            motivo: None,
            passos: Vec::new(),
            resumos: Vec::new(),
            pendente: None,
        };
        assert!(e_falha_transitoria(&transitorio_prazo));

        let transitorio_prereq = Relato {
            fim: executor::Fim::Falhou(1),
            motivo: None,
            passos: vec![(
                "ler_pagina".into(),
                executor::Estado::Falhou("Pré-requisito ausente: rede".into()),
            )],
            resumos: Vec::new(),
            pendente: None,
        };
        assert!(e_falha_transitoria(&transitorio_prereq));

        let permanente_perm = Relato {
            fim: executor::Fim::Falhou(1),
            motivo: None,
            passos: vec![(
                "apps".into(),
                executor::Estado::Falhou("Permissão negada".into()),
            )],
            resumos: Vec::new(),
            pendente: None,
        };
        assert!(!e_falha_transitoria(&permanente_perm));

        let permanente_args = Relato {
            fim: executor::Fim::Falhou(1),
            motivo: None,
            passos: vec![(
                "apps".into(),
                executor::Estado::Falhou("Argumentos inválidos".into()),
            )],
            resumos: Vec::new(),
            pendente: None,
        };
        assert!(!e_falha_transitoria(&permanente_args));

        let permanente_nao_rodou = Relato::nao_rodou("espera a sua aprovação".into());
        assert!(!e_falha_transitoria(&permanente_nao_rodou));
    }

    #[test]
    fn recovery_validation_rejects_pause_unapproved_and_edited_routine() {
        let mut loja = Loja::default();
        let reg = ToolRegistry::with_default_tools();
        let agora = 1_800_000_000_000;
        let id = loja
            .salvar(
                Entrada {
                    id: None,
                    nome: "Manhã".into(),
                    passos: vec![Passo {
                        ferramenta: "ping".into(),
                        argumentos: json!({}),
                    }],
                    horario: Some(modelo::Horario {
                        hora: 8,
                        minuto: 0,
                        ..modelo::Horario::default()
                    }),
                    vigia: None,
                },
                &reg,
                agora,
            )
            .unwrap();
        let imp = loja.achar(&id).unwrap().impressao();
        loja.aprovar(&id, &imp, &reg, agora).unwrap();

        let rotina = loja.achar(&id).unwrap();
        assert!(validar_recuperacao_rotina(
            false,
            Some(rotina),
            &imp,
            crate::prepared_actions::RoutineRecoveryReason::TransientFailure,
            &modelo::dia_de(agora)
        )
        .is_ok());
        assert!(validar_recuperacao_rotina(
            true,
            Some(rotina),
            &imp,
            crate::prepared_actions::RoutineRecoveryReason::TransientFailure,
            &modelo::dia_de(agora)
        )
        .is_err());
        assert!(validar_recuperacao_rotina(
            false,
            None,
            &imp,
            crate::prepared_actions::RoutineRecoveryReason::TransientFailure,
            &modelo::dia_de(agora)
        )
        .is_err());
        assert!(validar_recuperacao_rotina(
            false,
            Some(rotina),
            "outra-impressao",
            crate::prepared_actions::RoutineRecoveryReason::TransientFailure,
            &modelo::dia_de(agora)
        )
        .is_err());

        // Editar a rotina muda a impressão e remove aprovação -> cartão antigo falha na validação.
        loja.salvar(
            Entrada {
                id: Some(id.clone()),
                nome: "Manhã editada".into(),
                passos: vec![Passo {
                    ferramenta: "ping".into(),
                    argumentos: json!({}),
                }],
                horario: Some(modelo::Horario {
                    hora: 8,
                    minuto: 30,
                    ..modelo::Horario::default()
                }),
                vigia: None,
            },
            &reg,
            agora + 1_000,
        )
        .unwrap();
        let editada = loja.achar(&id).unwrap();
        assert!(validar_recuperacao_rotina(
            false,
            Some(editada),
            &imp,
            crate::prepared_actions::RoutineRecoveryReason::TransientFailure,
            &modelo::dia_de(agora)
        )
        .is_err());

        // Construção do cartão de recuperação inclui idempotência por dia e motivo.
        let spec = construir_acao_recuperacao_rotina(
            editada,
            crate::prepared_actions::RoutineRecoveryReason::Missed,
            "2026-12-20",
            None,
            0,
        );
        assert_eq!(
            spec.idempotency_key,
            format!("routine_recovery:{id}:2026-12-20:missed")
        );
        assert_eq!(
            spec.kind,
            crate::prepared_actions::PreparedActionKind::RoutineRecovery
        );
    }

    #[test]
    fn salvar_sem_mudar_a_impressao_nao_invalida_cartoes() {
        assert!(!impressao_mudou(None, Some("a")));
        assert!(!impressao_mudou(Some("a"), Some("a")));
        assert!(impressao_mudou(Some("a"), Some("b")));

        // Com a rotina real: salvar de novo o mesmo conteúdo mantém a impressão.
        let reg = ToolRegistry::with_default_tools();
        let t0 = 1_800_000_000_000;
        let entrada = || Entrada {
            id: None,
            nome: "Manhã".into(),
            passos: vec![Passo {
                ferramenta: "ping".into(),
                argumentos: json!({}),
            }],
            horario: Some(modelo::Horario {
                hora: 8,
                minuto: 0,
                ..modelo::Horario::default()
            }),
            vigia: None,
        };
        let mut loja = Loja::default();
        let id = loja.salvar(entrada(), &reg, t0).unwrap();
        let antes = loja.achar(&id).unwrap().impressao();
        let mesma = Entrada {
            id: Some(id.clone()),
            ..entrada()
        };
        loja.salvar(mesma, &reg, t0 + 1_000).unwrap();
        let depois = loja.achar(&id).unwrap().impressao();
        assert!(!impressao_mudou(Some(&antes), Some(&depois)));
    }

    #[test]
    fn recuperacao_por_falha_avisa_que_recomeca_e_quantos_passos_ja_rodaram() {
        let reg = modelo::testes::registro();
        let t0 = 1_800_000_000_000;
        let mut loja = Loja::default();
        let id = loja
            .salvar(
                Entrada {
                    id: None,
                    nome: "Manhã".into(),
                    passos: vec![
                        Passo {
                            ferramenta: "t_baixo".into(),
                            argumentos: json!({ "etiqueta": "a" }),
                        },
                        Passo {
                            ferramenta: "t_medio".into(),
                            argumentos: json!({ "etiqueta": "b" }),
                        },
                        Passo {
                            ferramenta: "t_baixo".into(),
                            argumentos: json!({ "etiqueta": "c" }),
                        },
                    ],
                    horario: Some(modelo::Horario {
                        hora: 8,
                        minuto: 0,
                        ..modelo::Horario::default()
                    }),
                    vigia: None,
                },
                &reg,
                t0,
            )
            .unwrap();
        let rotina = loja.achar(&id).unwrap();
        let motivo = crate::prepared_actions::RoutineRecoveryReason::TransientFailure;

        let nenhum = construir_acao_recuperacao_rotina(
            rotina,
            motivo,
            "2026-12-20",
            Some("tempo_esgotado"),
            0,
        );
        assert!(nenhum.context.contains("recomeça do primeiro passo"));
        assert!(nenhum.context.contains("Nenhum passo tinha rodado."));

        let um = construir_acao_recuperacao_rotina(rotina, motivo, "2026-12-20", None, 1);
        assert!(um.context.contains("1 passo já rodou e roda de novo"));

        let dois = construir_acao_recuperacao_rotina(rotina, motivo, "2026-12-20", None, 2);
        assert!(dois.context.contains("2 passos já rodaram e rodam de novo"));
        assert!(dois.context.contains("recomeça do primeiro passo"));
    }

    #[test]
    fn recuperacao_de_horario_perdido_recusada_se_a_rotina_ja_concluiu_hoje() {
        let reg = modelo::testes::registro();
        let t0 = 1_800_000_000_000;
        let mut loja = Loja::default();
        let id = loja
            .salvar(
                Entrada {
                    id: None,
                    nome: "Manhã".into(),
                    passos: vec![Passo {
                        ferramenta: "t_baixo".into(),
                        argumentos: json!({ "etiqueta": "a" }),
                    }],
                    horario: Some(modelo::Horario {
                        hora: 8,
                        minuto: 0,
                        ..modelo::Horario::default()
                    }),
                    vigia: None,
                },
                &reg,
                t0,
            )
            .unwrap();
        let imp = loja.achar(&id).unwrap().impressao();
        loja.aprovar(&id, &imp, &reg, t0).unwrap();
        let hoje = modelo::dia_de(t0);
        loja.achar_mut(&id).unwrap().ultimo_dia = Some(hoje.clone());

        let rotina = loja.achar(&id);
        let perdida = crate::prepared_actions::RoutineRecoveryReason::Missed;
        let reexec = crate::prepared_actions::RoutineRecoveryReason::TransientFailure;
        assert!(validar_recuperacao_rotina(false, rotina, &imp, perdida, &hoje).is_err());
        assert!(validar_recuperacao_rotina(false, rotina, &imp, reexec, &hoje).is_ok());
    }

    #[test]
    fn execucoes_manuais_persistem_sem_pii_e_podam_janela_de_8_semanas() {
        let reg = modelo::testes::registro();
        let t0 = 1_800_000_000_000_i64;
        let semana_ms = 7 * 86_400_000_i64;
        let mut loja = Loja::default();
        let id = loja
            .salvar(
                Entrada {
                    id: None,
                    nome: "Resumo secreto da reunião".into(),
                    passos: vec![Passo {
                        ferramenta: "t_baixo".into(),
                        argumentos: json!({ "etiqueta": "confidencial" }),
                    }],
                    horario: None,
                    vigia: None,
                },
                &reg,
                t0,
            )
            .unwrap();
        let imp = loja.achar(&id).unwrap().impressao();
        loja.aprovar(&id, &imp, &reg, t0).unwrap();
        let rotina = loja.achar(&id).unwrap();

        let mut hist = Vec::new();
        assert!(registrar_execucao_manual_em(&mut hist, rotina, &reg, t0));
        assert!(registrar_execucao_manual_em(
            &mut hist,
            rotina,
            &reg,
            t0 + semana_ms
        ));
        assert!(registrar_execucao_manual_em(
            &mut hist,
            rotina,
            &reg,
            t0 + 2 * semana_ms
        ));
        assert_eq!(hist.len(), 3);

        let dir = std::env::temp_dir().join(format!("lumen-rotinas-exec-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(salvar_execucoes_manuais(&dir, &hist));

        let raw = std::fs::read_to_string(dir.join(ARQUIVO_EXECUCOES_MANUAIS)).unwrap();
        assert!(!raw.contains("Resumo secreto"));
        assert!(!raw.contains("confidencial"));
        let parsed: Vec<Value> = serde_json::from_str(&raw).unwrap();
        for item in &parsed {
            let keys: std::collections::BTreeSet<&str> = item
                .as_object()
                .unwrap()
                .keys()
                .map(|k| k.as_str())
                .collect();
            let esperado: std::collections::BTreeSet<&str> =
                ["rotina_id", "semana", "dia_semana", "hora"]
                    .into_iter()
                    .collect();
            assert_eq!(keys, esperado);
        }

        // Recarga imediata preserva todas as 3 execuções
        let recarregado = carregar_execucoes_manuais(&dir, t0 + 2 * semana_ms);
        assert_eq!(recarregado, hist);

        // Após mais de 8 semanas, a execução mais antiga é podada
        let futuro = t0 + (JANELA_SEMANAS_EXECUCOES + 1) * semana_ms;
        let podado = carregar_execucoes_manuais(&dir, futuro);
        assert_eq!(podado.len(), 2);
        assert_eq!(podado[0], hist[1]);
        assert_eq!(podado[1], hist[2]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn execucoes_manuais_respeitam_teto_de_200_e_gatilhos_de_chat_registram() {
        let reg = modelo::testes::registro();
        let t0 = 1_800_000_000_000_i64;
        let mut loja = Loja::default();
        let id = loja
            .salvar(
                Entrada {
                    id: None,
                    nome: "Fechar dia".into(),
                    passos: vec![Passo {
                        ferramenta: "t_baixo".into(),
                        argumentos: json!({ "etiqueta": "ok" }),
                    }],
                    horario: None,
                    vigia: None,
                },
                &reg,
                t0,
            )
            .unwrap();
        let imp = loja.achar(&id).unwrap().impressao();
        loja.aprovar(&id, &imp, &reg, t0).unwrap();
        let rotina = loja.achar(&id).unwrap();

        let mut hist = Vec::new();
        for i in 0..(MAX_EXECUCOES_MANUAIS + 25) {
            assert!(registrar_execucao_manual_em(
                &mut hist,
                rotina,
                &reg,
                t0 + (i as i64) * 60_000
            ));
        }
        assert_eq!(hist.len(), MAX_EXECUCOES_MANUAIS);

        let prod = include_str!("mod.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap_or("");
        for fn_name in [
            "pub async fn rotinas_rodar(",
            "pub async fn pedido_no_chat(",
            "pub async fn pedido_no_chat_proprio(",
        ] {
            let start = prod.find(fn_name).unwrap();
            let mut end = (start + 600).min(prod.len());
            while end < prod.len() && !prod.is_char_boundary(end) {
                end += 1;
            }
            let slice = &prod[start..end];
            assert!(
                slice.contains("registrar_execucao_manual("),
                "{fn_name} deve registrar execução manual"
            );
        }
    }

    #[test]
    fn manual_run_clears_pendente_and_invalidates_routine_step_without_touching_recovery() {
        let reg = modelo::testes::registro();
        let mut l = Loja::default();
        let t0 = 1_800_000_000_000_i64;
        let dia = modelo::dia_de(t0);
        let id = l
            .salvar(
                Entrada {
                    id: None,
                    nome: "Manhã".into(),
                    passos: vec![
                        Passo {
                            ferramenta: "t_baixo".into(),
                            argumentos: json!({ "etiqueta": "m1" }),
                        },
                        Passo {
                            ferramenta: "t_medio".into(),
                            argumentos: json!({ "etiqueta": "m2" }),
                        },
                    ],
                    horario: Some(Horario {
                        hora: 9,
                        minuto: 0,
                        ..Default::default()
                    }),
                    vigia: None,
                },
                &reg,
                t0,
            )
            .unwrap();
        let imp = l.achar(&id).unwrap().impressao();
        l.aprovar(&id, &imp, &reg, t0).unwrap();

        let relato_pausa = Relato {
            fim: executor::Fim::AguardandoAprovacao(2),
            motivo: None,
            passos: Vec::new(),
            resumos: vec!["ok".into()],
            pendente: Some(executor::PassoPendente {
                indice: 1,
                ferramenta: "t_medio".into(),
                argumentos: json!({ "etiqueta": "m2" }),
                risco: crate::mochi::registry::RiskLevel::Medium,
                resumo_simulacao: "Ação pendente".into(),
                passos_restantes: Vec::new(),
            }),
        };
        let step_spec = aplicar_resultado_desacompanhada(
            &mut l,
            &id,
            &relato_pausa,
            crate::prepared_actions::ActionSource::ScheduledCheck,
            &dia,
            &imp,
            t0,
        )
        .expect("checkpoint spec");
        assert!(l.achar(&id).unwrap().pendente.is_some());

        let store = crate::prepared_actions::PreparedActionStore::new();
        let step_card = store.propose(step_spec, t0).expect("propose step");
        let recovery_spec = construir_acao_recuperacao_rotina(
            l.achar(&id).unwrap(),
            crate::prepared_actions::RoutineRecoveryReason::Missed,
            &dia,
            None,
            0,
        );
        let recovery_card = store
            .propose(recovery_spec, t0 + 1_000)
            .expect("propose recovery");

        let relato_manual = Relato {
            fim: executor::Fim::Concluida,
            motivo: None,
            passos: Vec::new(),
            resumos: Vec::new(),
            pendente: None,
        };
        aplicar_resultado_manual(&mut l, &id, &relato_manual, t0 + 5_000);
        assert!(l.achar(&id).unwrap().pendente.is_none());

        assert!(sincronizar_cartao_passo_apos_execucao(
            &store,
            &id,
            None,
            t0 + 5_000,
        ));
        assert!(!sincronizar_cartao_passo_apos_execucao(
            &store,
            &id,
            None,
            t0 + 6_000,
        ));

        let listed = store.list(t0 + 6_000);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, recovery_card.id);
        assert_ne!(listed[0].id, step_card.id);
    }

    #[test]
    fn unattended_completion_and_new_pause_invalidate_prior_routine_step_cards() {
        let reg = modelo::testes::registro();
        let mut l = Loja::default();
        let t0 = 1_800_000_000_000_i64;
        let dia1 = "2026-12-24";
        let dia2 = "2026-12-25";
        let id = l
            .salvar(
                Entrada {
                    id: None,
                    nome: "Revisão".into(),
                    passos: vec![
                        Passo {
                            ferramenta: "t_medio".into(),
                            argumentos: json!({ "etiqueta": "p1" }),
                        },
                        Passo {
                            ferramenta: "t_medio".into(),
                            argumentos: json!({ "etiqueta": "p2" }),
                        },
                    ],
                    horario: Some(Horario {
                        hora: 9,
                        minuto: 0,
                        ..Default::default()
                    }),
                    vigia: None,
                },
                &reg,
                t0,
            )
            .unwrap();
        let imp = l.achar(&id).unwrap().impressao();
        l.aprovar(&id, &imp, &reg, t0).unwrap();

        let store = crate::prepared_actions::PreparedActionStore::new();

        // 1) Primeira execução desacompanhada pausa no passo 1 (dia1).
        let pausa1 = Relato {
            fim: executor::Fim::AguardandoAprovacao(1),
            motivo: None,
            passos: Vec::new(),
            resumos: Vec::new(),
            pendente: Some(executor::PassoPendente {
                indice: 0,
                ferramenta: "t_medio".into(),
                argumentos: json!({ "etiqueta": "p1" }),
                risco: crate::mochi::registry::RiskLevel::Medium,
                resumo_simulacao: "Passo 1".into(),
                passos_restantes: vec!["t_medio".into()],
            }),
        };
        let spec1 = aplicar_resultado_desacompanhada(
            &mut l,
            &id,
            &pausa1,
            crate::prepared_actions::ActionSource::ScheduledCheck,
            dia1,
            &imp,
            t0,
        );
        assert!(sincronizar_cartao_passo_apos_execucao(
            &store, &id, spec1, t0
        ));
        let first_list = store.list(t0 + 1_000);
        assert_eq!(first_list.len(), 1);
        let first_id = first_list[0].id.clone();

        // 2) Nova execução desacompanhada pausa em novo escopo/passo: invalida o cartão anterior antes de registrar o novo.
        let pausa2 = Relato {
            fim: executor::Fim::AguardandoAprovacao(2),
            motivo: None,
            passos: Vec::new(),
            resumos: Vec::new(),
            pendente: Some(executor::PassoPendente {
                indice: 1,
                ferramenta: "t_medio".into(),
                argumentos: json!({ "etiqueta": "p2" }),
                risco: crate::mochi::registry::RiskLevel::Medium,
                resumo_simulacao: "Passo 2".into(),
                passos_restantes: Vec::new(),
            }),
        };
        let spec2 = aplicar_resultado_desacompanhada(
            &mut l,
            &id,
            &pausa2,
            crate::prepared_actions::ActionSource::ScheduledCheck,
            dia2,
            &imp,
            t0 + 10_000,
        );
        assert!(sincronizar_cartao_passo_apos_execucao(
            &store,
            &id,
            spec2,
            t0 + 10_000,
        ));
        let second_list = store.list(t0 + 11_000);
        assert_eq!(second_list.len(), 1);
        assert_ne!(second_list[0].id, first_id);
        assert_eq!(
            second_list[0].routine_step.as_ref().map(|s| s.step_number),
            Some(2)
        );

        // 3) Execução desacompanhada que termina sem pausar limpa r.pendente e invalida o cartão anterior.
        let concluida = Relato {
            fim: executor::Fim::Concluida,
            motivo: None,
            passos: Vec::new(),
            resumos: Vec::new(),
            pendente: None,
        };
        let spec3 = aplicar_resultado_desacompanhada(
            &mut l,
            &id,
            &concluida,
            crate::prepared_actions::ActionSource::ScheduledCheck,
            dia2,
            &imp,
            t0 + 20_000,
        );
        assert!(spec3.is_none());
        assert!(l.achar(&id).unwrap().pendente.is_none());
        assert!(sincronizar_cartao_passo_apos_execucao(
            &store,
            &id,
            spec3,
            t0 + 20_000,
        ));
        assert!(store.list(t0 + 21_000).is_empty());
    }

    #[test]
    fn execution_paths_invalidate_routine_step_cards_and_emit_changed() {
        let prod = include_str!("mod.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap_or("");
        for fn_name in [
            "pub async fn rodar_rotina_desacompanhada(",
            "pub async fn rodar_rotina(",
        ] {
            let start = prod.find(fn_name).expect("função presente");
            let rest = &prod[start..];
            let end = rest
                .find("\n///")
                .or_else(|| rest.find("\n// ──"))
                .unwrap_or(rest.len());
            let body = &rest[..end];
            assert!(
                body.contains("sincronizar_cartao_passo_apos_execucao("),
                "{fn_name} deve sincronizar/invalidar cartões RoutineStep"
            );
            assert!(
                body.contains("crate::prepared_actions::emit_changed(app)"),
                "{fn_name} deve emitir prepared-actions-changed quando cartões mudarem"
            );
        }
    }

    #[test]
    fn dispensar_passo_pendente_na_loja_preserva_checkpoint_de_outro_dia() {
        let mut l = Loja::default();
        let reg = modelo::testes::registro();
        let t0 = 1_800_000_000_000;
        let id = l
            .salvar(
                Entrada {
                    id: None,
                    nome: "Diária".into(),
                    passos: vec![Passo {
                        ferramenta: "t_medio".into(),
                        argumentos: json!({ "etiqueta": "d-1" }),
                    }],
                    horario: Some(Horario {
                        hora: 8,
                        minuto: 0,
                        ..Horario::default()
                    }),
                    vigia: None,
                },
                &reg,
                t0,
            )
            .unwrap();
        let imp = l.achar(&id).unwrap().impressao();
        l.aprovar(&id, &imp, &reg, t0).unwrap();
        l.achar_mut(&id).unwrap().pendente = Some(CheckpointPendente {
            origem: crate::prepared_actions::ActionSource::ScheduledCheck,
            escopo_gatilho: "2026-12-20".into(),
            dia: "2026-12-20".into(),
            impressao_aprovada: imp,
            indice: 0,
            ferramenta: "t_medio".into(),
            argumentos: json!({ "etiqueta": "d-1" }),
            risco: RiskLevel::Medium,
            resumo_simulacao: "Ação".into(),
            resumos_anteriores: Vec::new(),
            criado_em_ms: t0,
            expira_em_ms: t0 + crate::prepared_actions::DRAFT_TTL_MS,
        });

        // Cartão antigo do dia anterior no mesmo índice não pode cancelar o checkpoint novo.
        assert!(!dispensar_passo_pendente_na_loja(
            &mut l,
            &id,
            0,
            Some("2026-12-19"),
            t0 + 1_000
        ));
        assert!(l.achar(&id).unwrap().pendente.is_some());

        // Mesmo dia/escopo cancela normalmente.
        assert!(dispensar_passo_pendente_na_loja(
            &mut l,
            &id,
            0,
            Some("2026-12-20"),
            t0 + 2_000
        ));
        assert!(l.achar(&id).unwrap().pendente.is_none());
    }

    #[test]
    fn proposals_persist_atomically_survive_restart_cap_and_expire_without_auto_approving() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-propostas-persist-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let t0 = 1_800_000_000_000_i64;
        let mut lista = Vec::new();
        for i in 0..(MAX_PROPOSTAS + 3) {
            let entrada = Entrada {
                id: None,
                nome: format!("Proposta {i}"),
                passos: vec![Passo {
                    ferramenta: "ping".into(),
                    argumentos: json!({}),
                }],
                horario: None,
                vigia: None,
            };
            propor_em_lista(&mut lista, entrada, t0 + (i as i64) * 1_000);
        }
        // Fila limitada a MAX_PROPOSTAS (10) com descarte FIFO dos mais antigos.
        assert_eq!(lista.len(), MAX_PROPOSTAS);
        assert_eq!(lista[0].entrada.nome, "Proposta 3");
        assert_eq!(
            lista.last().unwrap().entrada.nome,
            format!("Proposta {}", MAX_PROPOSTAS + 2)
        );

        // Persiste atomically em `propostas.json` e recarrega após reinício simulado.
        assert!(salvar_propostas(&dir, &lista));
        assert!(dir.join(ARQUIVO_PROPOSTAS).exists());
        // Nunca cria ou altera `rotinas.json` nem auto-aprova nenhuma rotina.
        assert!(modelo::carregar(&dir).rotinas.is_empty());

        let recarregadas = carregar_propostas(&dir, t0 + 60_000);
        assert_eq!(recarregadas, lista);

        // Após 14 dias (`PROPOSTA_TTL_MS`), propostas sem revisão expiram no recarregamento.
        let expiradas = carregar_propostas(&dir, t0 + PROPOSTA_TTL_MS + 60_000);
        assert!(expiradas.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn proposal_dismissal_records_policy_state_and_triggers_backoff_after_threshold() {
        use crate::proativo::politica::{
            target_suggestion_rotina, AlertType, Outcome, PolicyState, RuleKind, BACKOFF_THRESHOLD,
        };

        let mut policy = PolicyState::default();
        let t0 = 1_800_000_000_000_i64;
        let target = target_suggestion_rotina();

        for i in 0..BACKOFF_THRESHOLD {
            registrar_descarte_proposta_na_politica(&mut policy, t0 + (i as i64) * 1_000);
        }

        assert_eq!(policy.entries.len(), BACKOFF_THRESHOLD);
        assert!(policy.entries.iter().all(|e| {
            e.alert_type == AlertType::Suggestion
                && e.outcome == Outcome::Dispensou
                && e.target_hash.as_deref() == Some(target.as_str())
        }));
        assert!(
            policy
                .rules
                .iter()
                .any(|r| r.kind == RuleKind::Backoff && r.alert_type == Some(AlertType::Suggestion)),
            "dispensas repetidas de proposta devem ativar recuo automático em PolicyState"
        );

        // Aprovar uma proposta registra `Clicou` e limpa o recuo.
        registrar_aprovacao_proposta_na_politica(&mut policy, t0 + 10_000);
        assert!(!policy
            .rules
            .iter()
            .any(|r| r.kind == RuleKind::Backoff && r.alert_type == Some(AlertType::Suggestion)));
    }
}
