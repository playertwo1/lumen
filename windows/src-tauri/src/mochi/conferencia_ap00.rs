//! AP00 (assistente proativo, base e limites): provas sintéticas do inventário de ferramentas, da negação por capacidade ausente e da pausa antes e durante uma ação. Só existe em teste. Todo dado é inventado.

use std::collections::BTreeMap;
use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::Notify;

use super::audit::AuditLog;
use super::permissions::{DefaultDenyRequester, PermissionEngine, PERMISSIONS_FILE_NAME};
use super::registry::{
    Availability, ExecutionContext, RiskLevel, ToolContext, ToolDefinition, ToolError, ToolFuture,
    ToolRegistry,
};
use super::MochiRuntime;

/// Inventário esperado do registro padrão, conferido com o código da M2, da M5 a M11 e do Orbit.
/// `bloquear_tela` só aparece no Windows (ver `disponivel` em `mochi/tools/power.rs`).
const TABELA: [(&str, RiskLevel); 29] = [
    ("ping", RiskLevel::Low),
    ("janelas", RiskLevel::Low),
    ("audio", RiskLevel::Low),
    ("brilho", RiskLevel::Low),
    ("apps", RiskLevel::Low),
    ("midia", RiskLevel::Low),
    ("bloquear_tela", RiskLevel::Medium),
    ("suspender", RiskLevel::High),
    ("reiniciar", RiskLevel::High),
    ("desligar", RiskLevel::High),
    ("whatsapp_aprovar_resposta", RiskLevel::High),
    ("whatsapp_preparar_rascunho", RiskLevel::Low),
    ("orbit_criar_pendencia", RiskLevel::Medium),
    ("orbit_concluir_pendencia", RiskLevel::Medium),
    ("orbit_remarcar_pendencia", RiskLevel::Medium),
    ("perguntar_ao_dono", RiskLevel::Low),
    ("propor_rotina", RiskLevel::Low),
    ("tarefas_buscar", RiskLevel::Low),
    ("tarefas_propor", RiskLevel::Low),
    ("tarefas_concluir", RiskLevel::Medium),
    ("delegar_codigo", RiskLevel::Medium),
    ("ler_tela", RiskLevel::Low),
    ("agir_na_tela", RiskLevel::Medium),
    ("ler_pagina", RiskLevel::Low),
    ("agir_na_pagina", RiskLevel::Medium),
    ("enviar_formulario", RiskLevel::High),
    ("baixar_arquivo", RiskLevel::High),
    ("ler_mais", RiskLevel::Low),
    ("lembrar_memoria", RiskLevel::Medium),
];

/// Todas as capacidades que as ferramentas do registro padrão consultam.
const CAPACIDADES: [&str; 19] = [
    "display",
    "audio_endpoint",
    "internal_display",
    "ddc_display",
    "start_menu",
    "media_session",
    "sleep_supported",
    "shutdown_privilege",
    "whatsapp_card_click",
    "whatsapp_store",
    "orbit_card_click",
    "perguntar",
    "delegar_codigo",
    "computer_use",
    "computer_use_acao",
    "web_leitura",
    "web_acao",
    "previa",
    "memoria_chat",
];

fn block_on<T>(fut: impl Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(fut)
}

/// Pasta temporária com um `mochi-permissions.json` válido e vazio.
struct Pasta(PathBuf);

impl Pasta {
    fn nova(tag: &str) -> Self {
        static SEQ: AtomicUsize = AtomicUsize::new(0);
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("lumen-ap00-{tag}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(PERMISSIONS_FILE_NAME),
            "{\"version\":1,\"alwaysAllow\":[]}\n",
        )
        .unwrap();
        Self(dir)
    }
}

impl Drop for Pasta {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn runtime(tag: &str, registry: ToolRegistry) -> (Pasta, MochiRuntime) {
    let pasta = Pasta::nova(tag);
    let engine = Arc::new(PermissionEngine::load_from(
        pasta.0.join(PERMISSIONS_FILE_NAME),
    ));
    let rt = MochiRuntime::new_with_parts(
        Arc::new(registry),
        engine,
        Arc::new(AuditLog::new_in_memory()),
    );
    (pasta, rt)
}

/// Ferramenta sintética: o `execute`, o risco e o tempo limite mudam por teste; o resto é fixo.
fn ferramenta(
    id: &'static str,
    risco: RiskLevel,
    tempo: Duration,
    execute: fn(Value, ExecutionContext) -> ToolFuture,
) -> ToolDefinition {
    ToolDefinition {
        id,
        description: "Ferramenta sintética da conferência AP00.",
        input_schema: json!({
            "type": "object",
            "properties": {},
            "additionalProperties": false
        }),
        risk: risco,
        timeout: tempo,
        check_availability: |_| Availability::Available,
        dry_run: |_| Ok("simulação sintética".into()),
        execute,
        verify: |_, _| Ok(()),
        audit_summary: |_, _| "ferramenta sintética".into(),
    }
}

/// Contexto com todas as capacidades do registro padrão, uma a uma.
fn todas_as_capacidades() -> ToolContext {
    CAPACIDADES
        .iter()
        .fold(ToolContext::new(), |ctx, cap| ctx.with_capability(*cap))
}

// ── A: inventário ───────────────────────────────────────────────────────────

#[test]
fn ap00_inventario_tem_as_28_ferramentas_com_o_risco_fixo() {
    let registro = ToolRegistry::with_default_tools();
    let listadas = registro.list_available(&todas_as_capacidades());
    // Ordenado por id: a comparação não depende da ordem do registro.
    let obtido: BTreeMap<&str, RiskLevel> =
        listadas.iter().map(|d| (d.id.as_str(), d.risk)).collect();
    let mut esperado: BTreeMap<&str, RiskLevel> = TABELA.into_iter().collect();
    if !cfg!(windows) {
        // Fora do Windows, o bloqueio de tela não se oferece.
        esperado.remove("bloquear_tela");
    }
    assert_eq!(obtido, esperado, "inventário ou risco divergente do código");
}

// ── B: sem capacidade, toda ferramenta é negada ─────────────────────────────

#[test]
fn ap00_sem_capacidade_toda_ferramenta_e_negada() {
    let registro = ToolRegistry::with_default_tools();
    let ctx = ToolContext::new();
    for (id, _) in TABELA {
        let r = registro.get_if_available(id, &ctx).map(|_| ());
        // `ping` não tem pré-requisito; `bloquear_tela` depende só do Windows.
        let deve_estar_disponivel = id == "ping" || (id == "bloquear_tela" && cfg!(windows));
        if deve_estar_disponivel {
            assert_eq!(r, Ok(()), "{id} deveria estar disponível sem capacidade");
        } else {
            assert!(
                matches!(r, Err(ToolError::PrerequisiteMissing(_))),
                "{id} deveria ser negada por capacidade ausente: {r:?}"
            );
        }
    }
    assert_eq!(
        registro.get_if_available("powershell", &ctx).map(|_| ()),
        Err(ToolError::UnknownTool("powershell".into())),
        "ferramenta fora do inventário não existe para o modelo"
    );
}

// ── C: pausa antes da ação ──────────────────────────────────────────────────

#[test]
fn ap00_pausa_antes_da_acao_nada_executa() {
    static EXECUCOES: AtomicUsize = AtomicUsize::new(0);
    fn contar(_args: Value, _ctx: ExecutionContext) -> ToolFuture {
        Box::pin(async move {
            EXECUCOES.fetch_add(1, Ordering::SeqCst);
            Ok(json!({ "ok": true }))
        })
    }

    let mut reg = ToolRegistry::with_default_tools();
    reg.register_and_enable(ferramenta(
        "ap00_contador",
        RiskLevel::Low,
        Duration::from_secs(2),
        contar,
    ))
    .unwrap();
    let (_p, rt) = runtime("pausa-antes", reg);
    let (_id, rx) = rt.begin_run();
    let ctx = ToolContext::new().with_paused(true);

    let r = block_on(rt.invoke_tool("ap00_contador", json!({}), &ctx, &DefaultDenyRequester, rx));
    assert_eq!(r.unwrap_err(), ToolError::Paused);
    assert_eq!(
        EXECUCOES.load(Ordering::SeqCst),
        0,
        "pausado, a ferramenta não chega a rodar"
    );
}

// ── D: pausa durante a ação ─────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ap00_pausa_durante_a_acao_cancela_e_a_seguinte_e_recusada() {
    static INICIO: OnceLock<Notify> = OnceLock::new();
    static EXECUCOES: AtomicUsize = AtomicUsize::new(0);
    fn lenta(_args: Value, _ctx: ExecutionContext) -> ToolFuture {
        Box::pin(async move {
            INICIO.get_or_init(Notify::new).notify_one();
            tokio::time::sleep(Duration::from_secs(2)).await;
            EXECUCOES.fetch_add(1, Ordering::SeqCst);
            Ok(json!({ "ok": true }))
        })
    }

    let mut reg = ToolRegistry::with_default_tools();
    reg.register_and_enable(ferramenta(
        "ap00_lenta",
        RiskLevel::Low,
        Duration::from_secs(5),
        lenta,
    ))
    .unwrap();
    let (_p, rt) = runtime("pausa-durante", reg);
    let rt = Arc::new(rt);
    let (_id, rx) = rt.begin_run();

    // A "pausa" chega como em produção: `cancel_execution`, o mesmo que `mochi::set_paused`.
    let cancelador = {
        let rt = Arc::clone(&rt);
        tokio::spawn(async move {
            INICIO.get_or_init(Notify::new).notified().await;
            rt.cancel_execution(None)
        })
    };

    let r = rt
        .invoke_tool(
            "ap00_lenta",
            json!({}),
            &ToolContext::new(),
            &DefaultDenyRequester,
            rx,
        )
        .await;
    assert_eq!(r.unwrap_err(), ToolError::Cancelled);
    assert!(
        cancelador.await.unwrap(),
        "havia uma execução ativa para cancelar"
    );

    // O futuro foi descartado: o contador não sobe nem depois do tempo que a ferramenta levaria.
    tokio::time::sleep(Duration::from_millis(2500)).await;
    assert_eq!(
        EXECUCOES.load(Ordering::SeqCst),
        0,
        "a ação cancelada não termina depois"
    );

    // Com a pausa ativa, a chamada seguinte é recusada antes de rodar.
    let (_id2, rx2) = rt.begin_run();
    let seguinte = rt
        .invoke_tool(
            "ap00_lenta",
            json!({}),
            &ToolContext::new().with_paused(true),
            &DefaultDenyRequester,
            rx2,
        )
        .await;
    assert_eq!(seguinte.unwrap_err(), ToolError::Paused);
    assert_eq!(EXECUCOES.load(Ordering::SeqCst), 0);
}

// ── E: caracterização da lacuna de efeito bloqueante ────────────────────────

/// CARACTERIZAÇÃO de uma lacuna (não é correção). Lacuna registrada na AP00: as ferramentas da M2
/// rodam em `spawn_blocking` (`mochi/tools/mod.rs:63-82`); cancelar descarta o futuro, mas o efeito
/// no Windows pode acontecer. O proativo deve tratar isso como efeito incerto e reconciliar antes de repetir.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ap00_efeito_de_ferramenta_bloqueante_cancelada_fica_incerto() {
    static INICIO: OnceLock<Notify> = OnceLock::new();
    static EXECUCOES: AtomicUsize = AtomicUsize::new(0);
    fn bloqueante(_args: Value, _ctx: ExecutionContext) -> ToolFuture {
        Box::pin(async move {
            INICIO.get_or_init(Notify::new).notify_one();
            // A thread do bloqueio não é cancelável: ela termina e grava o efeito mesmo sem o futuro.
            let _ = tokio::task::spawn_blocking(|| {
                std::thread::sleep(Duration::from_millis(300));
                EXECUCOES.fetch_add(1, Ordering::SeqCst);
            })
            .await;
            Ok::<Value, ToolError>(json!({ "ok": true }))
        })
    }

    let mut reg = ToolRegistry::with_default_tools();
    reg.register_and_enable(ferramenta(
        "ap00_bloqueante",
        RiskLevel::Low,
        Duration::from_secs(5),
        bloqueante,
    ))
    .unwrap();
    let (_p, rt) = runtime("bloqueante", reg);
    let rt = Arc::new(rt);
    let (_id, rx) = rt.begin_run();

    let cancelador = {
        let rt = Arc::clone(&rt);
        tokio::spawn(async move {
            INICIO.get_or_init(Notify::new).notified().await;
            rt.cancel_execution(None)
        })
    };

    let r = rt
        .invoke_tool(
            "ap00_bloqueante",
            json!({}),
            &ToolContext::new(),
            &DefaultDenyRequester,
            rx,
        )
        .await;
    assert_eq!(r.unwrap_err(), ToolError::Cancelled);
    assert!(
        cancelador.await.unwrap(),
        "havia uma execução ativa para cancelar"
    );

    // Cancelada, mas o efeito aconteceu: esta é a lacuna que o proativo precisa tratar.
    tokio::time::sleep(Duration::from_millis(800)).await;
    assert_eq!(
        EXECUCOES.load(Ordering::SeqCst),
        1,
        "a thread do bloqueio terminou mesmo com o futuro cancelado"
    );
}
