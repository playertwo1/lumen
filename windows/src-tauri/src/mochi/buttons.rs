//! Botões de comando da pílula (M2b): um clique chama a mesma ferramenta que o chat chamaria.
//!
//! A lista é declarada aqui, em Rust. A página só envia o `id` de um botão; nome da ferramenta e argumentos
//! nunca vêm dela. A execução passa por `MochiRuntime::invoke_tool`: pausa rápida, schema, permissões, cartão
//! de confirmação para risco médio e alto, e registro local.

use std::collections::HashSet;
use std::sync::{Mutex, PoisonError};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::AppHandle;

use super::approval_bridge::TauriApprovalRequester;
use super::registry::{ToolContext, ToolError};
use super::{host, MochiRuntime};
use crate::computer_use::autorizacao;
use crate::flow::agente::{self, Quem};
use crate::flow::Flow;
use crate::i18n::n_;
use crate::web::autorizacao as web_autorizacao;
use std::sync::Arc;

/// Como o pedido é montado: fixo, ou a partir de uma leitura feita antes pela mesma ferramenta.
enum Plan {
    Fixed(fn() -> Value),
    /// `read` e `then` passam pelo mesmo pipeline; `Err` vira a mensagem do botão, sem executar nada.
    Reads {
        read: fn() -> Value,
        then: fn(&Value) -> Result<Value, String>,
    },
    /// Botão de voz (agente do PC ou navegação web): não chama ferramenta. O clique liga ou termina o ditado do
    /// lado, pelo mesmo caminho do atalho (`flow::agente::botao`).
    Voz(Quem),
}

struct Spec {
    id: &'static str,
    /// Nome do ícone em `HUB_ICONS` (`src/hub/ui.ts`).
    icon: &'static str,
    /// Texto em inglês, traduzido pela página.
    label: &'static str,
    /// Ferramenta do registro; vazio nos botões de voz (`Plan::Voz`), que não chamam ferramenta.
    tool: &'static str,
    plan: Plan,
}

/// Quais lados de voz estão ligados. O botão do agente do PC só aparece com o Controle do PC ligado; o da web,
/// só com a Navegação web ligada.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Lados {
    pub pc: bool,
    pub web: bool,
}

impl Lados {
    /// Lê os dois arquivos de configuração, como o gancho de teclado faz.
    fn ligados() -> Self {
        Lados {
            pc: autorizacao::carregar_de(&autorizacao::arquivo()).ligado,
            web: web_autorizacao::carregar_de(&web_autorizacao::arquivo()).ligado,
        }
    }
}

/// Um botão de voz só aparece com o lado dele ligado; os outros aparecem sempre.
fn visivel(spec: &Spec, lados: Lados) -> bool {
    match spec.plan {
        Plan::Voz(Quem::Pc) => lados.pc,
        Plan::Voz(Quem::Web) => lados.web,
        _ => true,
    }
}

const VOLUME_STEP: i64 = 10;
/// A ferramenta `brilho` não lê o nível atual: os dois botões de brilho vão a níveis fixos.
const BRILHO_BAIXO: i64 = 30;
const BRILHO_CHEIO: i64 = 100;
/// Ordem da esquerda para a direita, a mesma do "organizar para programar" do chat.
const PROGRAMAR: [&str; 3] = ["codex", "claude", "antigravity"];

fn volume_step(read: &Value, delta: i64) -> Result<Value, String> {
    let atual = read["nivel"].as_i64().ok_or("não consegui ler o volume")?;
    Ok(json!({ "acao": "definir_volume", "nivel": (atual + delta).clamp(0, 100) }))
}

fn mute_toggle(read: &Value) -> Result<Value, String> {
    let mudo = read["mudo"]
        .as_bool()
        .ok_or("não consegui ler o estado do som")?;
    Ok(json!({ "acao": if mudo { "reativar_som" } else { "silenciar" } }))
}

/// Janelas já abertas de Codex, Claude Code e Antigravity, uma de cada, lado a lado. Não abre aplicativo
/// e não adivinha: com menos de duas dessas janelas abertas, recusa e diz o que falta.
fn arrange_side_by_side(read: &Value) -> Result<Value, String> {
    let janelas = read["janelas"]
        .as_array()
        .ok_or("não consegui listar as janelas")?;
    let alvos: Vec<i64> = PROGRAMAR
        .iter()
        .filter_map(|nome| {
            janelas.iter().find_map(|j| {
                let titulo = j["titulo"].as_str()?.to_lowercase();
                titulo.contains(nome).then(|| j["alvo"].as_i64()).flatten()
            })
        })
        .collect();
    if alvos.len() < 2 {
        return Err("abra ao menos duas janelas entre Codex, Claude Code e Antigravity".into());
    }
    Ok(json!({ "acao": "lado_a_lado", "alvos": alvos }))
}

const SPECS: &[Spec] = &[
    Spec {
        id: "media_prev",
        icon: "prev",
        label: n_("Previous track"),
        tool: "midia",
        plan: Plan::Fixed(|| json!({ "acao": "anterior" })),
    },
    Spec {
        id: "media_play",
        icon: "play",
        label: n_("Play"),
        tool: "midia",
        plan: Plan::Fixed(|| json!({ "acao": "tocar" })),
    },
    Spec {
        id: "media_pause",
        icon: "pause",
        label: n_("Pause"),
        tool: "midia",
        plan: Plan::Fixed(|| json!({ "acao": "pausar" })),
    },
    Spec {
        id: "media_next",
        icon: "next",
        label: n_("Next track"),
        tool: "midia",
        plan: Plan::Fixed(|| json!({ "acao": "proxima" })),
    },
    Spec {
        id: "volume_down",
        icon: "volumeDown",
        label: n_("Volume down"),
        tool: "audio",
        plan: Plan::Reads {
            read: || json!({ "acao": "ler" }),
            then: |r| volume_step(r, -VOLUME_STEP),
        },
    },
    Spec {
        id: "volume_up",
        icon: "volumeUp",
        label: n_("Volume up"),
        tool: "audio",
        plan: Plan::Reads {
            read: || json!({ "acao": "ler" }),
            then: |r| volume_step(r, VOLUME_STEP),
        },
    },
    Spec {
        id: "mute",
        icon: "volumeMute",
        label: n_("Mute"),
        tool: "audio",
        plan: Plan::Reads {
            read: || json!({ "acao": "ler" }),
            then: mute_toggle,
        },
    },
    Spec {
        id: "brightness_low",
        icon: "sunDim",
        label: n_("Dim screen"),
        tool: "brilho",
        plan: Plan::Fixed(|| json!({ "nivel": BRILHO_BAIXO })),
    },
    Spec {
        id: "brightness_full",
        icon: "sun",
        label: n_("Full brightness"),
        tool: "brilho",
        plan: Plan::Fixed(|| json!({ "nivel": BRILHO_CHEIO })),
    },
    Spec {
        id: "windows_side_by_side",
        icon: "columns",
        label: n_("Windows side by side"),
        tool: "janelas",
        plan: Plan::Reads {
            read: || json!({ "acao": "listar" }),
            then: arrange_side_by_side,
        },
    },
    Spec {
        id: "windows_undo",
        icon: "undo",
        label: n_("Undo"),
        tool: "janelas",
        plan: Plan::Fixed(|| json!({ "acao": "desfazer" })),
    },
    Spec {
        id: "lock",
        icon: "lock",
        label: n_("Lock screen"),
        tool: "bloquear_tela",
        plan: Plan::Fixed(|| json!({})),
    },
    Spec {
        id: "agente_pc",
        icon: "mic",
        label: n_("Talk to the PC agent"),
        tool: "",
        plan: Plan::Voz(Quem::Pc),
    },
    Spec {
        id: "agente_web",
        icon: "mic",
        label: n_("Talk to web browsing"),
        tool: "",
        plan: Plan::Voz(Quem::Web),
    },
];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ButtonInfo {
    pub id: &'static str,
    pub icon: &'static str,
    pub label: &'static str,
    pub available: bool,
    /// Por que o botão está desligado (pausa rápida, ferramenta ausente ou sem o que ela precisa).
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ButtonResult {
    pub ok: bool,
    pub text: String,
}

fn info(runtime: &MochiRuntime, ctx: &ToolContext, spec: &Spec) -> ButtonInfo {
    let reason = if runtime.is_paused(ctx) {
        Some(ToolError::Paused.to_string())
    } else if let Plan::Voz(_) = spec.plan {
        // O botão de voz não depende de ferramenta: a pausa rápida (acima) é o único motivo de desligar.
        None
    } else {
        runtime
            .registry()
            .get_if_available(spec.tool, ctx)
            .err()
            .map(|e| e.to_string())
    };
    ButtonInfo {
        id: spec.id,
        icon: spec.icon,
        label: spec.label,
        available: reason.is_none(),
        reason,
    }
}

/// The buttons to show: all, in declared order, when nothing was chosen; else the chosen ids in the order
/// given. Unknown ids (a button a later version dropped) and repeats are skipped, never an error.
fn choose(chosen: Option<&[String]>) -> Vec<&'static Spec> {
    let Some(ids) = chosen else {
        return SPECS.iter().collect();
    };
    let mut seen = HashSet::new();
    ids.iter()
        .filter(|id| seen.insert(id.as_str()))
        .filter_map(|id| SPECS.iter().find(|s| s.id == id.as_str()))
        .collect()
}

pub(crate) fn list_for(
    runtime: &MochiRuntime,
    ctx: &ToolContext,
    chosen: Option<&[String]>,
    lados: Lados,
) -> Vec<ButtonInfo> {
    choose(chosen)
        .into_iter()
        .filter(|s| visivel(s, lados))
        .map(|s| info(runtime, ctx, s))
        .collect()
}

/// Cliques em andamento: um segundo clique no mesmo botão não executa de novo.
static RUNNING: Mutex<Option<HashSet<&'static str>>> = Mutex::new(None);

struct Busy(&'static str);

impl Busy {
    fn take(id: &'static str) -> Option<Self> {
        let mut guard = RUNNING.lock().unwrap_or_else(PoisonError::into_inner);
        // Preguiçoso de propósito: um `Busy` criado e descartado aqui trancaria o mutex de novo no `Drop`.
        guard
            .get_or_insert_with(HashSet::new)
            .insert(id)
            .then(|| Busy(id))
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        if let Some(set) = RUNNING
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_mut()
        {
            set.remove(self.0);
        }
    }
}

#[tauri::command]
pub async fn mochi_buttons(
    runtime: tauri::State<'_, MochiRuntime>,
    flow: tauri::State<'_, Arc<Flow>>,
) -> Result<Vec<ButtonInfo>, String> {
    let chosen = flow
        .store
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .prefs
        .command_buttons
        .clone();
    let ctx =
        host::context(crate::integrations::PAUSED.load(std::sync::atomic::Ordering::Relaxed)).await;
    Ok(list_for(
        &runtime,
        &ctx,
        chosen.as_deref(),
        Lados::ligados(),
    ))
}

/// Every button there is, for the Settings list; which are shown and in what order is a preference.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    pub id: &'static str,
    pub icon: &'static str,
    pub label: &'static str,
    /// Falso só para um botão de voz cujo lado (Controle do PC ou Navegação web) está desligado.
    pub lado_ligado: bool,
}

#[tauri::command]
pub fn mochi_button_catalog() -> Vec<CatalogEntry> {
    catalog_for(Lados::ligados())
}

/// Todos os botões, na ordem declarada, cada um com `lado_ligado`: false só para um botão de voz cujo lado está
/// desligado. A lista de Ajustes mostra só os com `lado_ligado`, mas guarda a ordem usando o catálogo inteiro, para
/// o botão desligado manter o seu lugar. A barra da pílula continua usando `mochi_buttons`.
pub(crate) fn catalog_for(lados: Lados) -> Vec<CatalogEntry> {
    SPECS
        .iter()
        .map(|s| CatalogEntry {
            id: s.id,
            icon: s.icon,
            label: s.label,
            lado_ligado: visivel(s, lados),
        })
        .collect()
}

#[tauri::command]
pub async fn mochi_button_run(
    app: AppHandle,
    runtime: tauri::State<'_, MochiRuntime>,
    id: String,
) -> Result<ButtonResult, String> {
    let spec = SPECS
        .iter()
        .find(|s| s.id == id)
        .ok_or_else(|| "botão desconhecido".to_string())?;
    if let Plan::Voz(quem) = spec.plan {
        // O botão de voz não chama ferramenta: liga ou termina a escuta do lado. Com a pausa rápida, diz por quê.
        if crate::integrations::PAUSED.load(std::sync::atomic::Ordering::Relaxed) {
            return Ok(ButtonResult {
                ok: false,
                text: ToolError::Paused.to_string(),
            });
        }
        // Texto vazio: a barra já mostra o que acontece (o ✓ e o ✕ aparecem enquanto ouve).
        return Ok(ButtonResult {
            ok: agente::botao(&app, quem),
            text: String::new(),
        });
    }
    let Some(_busy) = Busy::take(spec.id) else {
        return Ok(ButtonResult {
            ok: false,
            text: "já em andamento".into(),
        });
    };
    let runtime: MochiRuntime = runtime.inner().clone();
    let (run_id, cancel_rx) = runtime.begin_run();
    let requester = TauriApprovalRequester::for_run(app, runtime.clone(), run_id);
    let ctx =
        host::context(crate::integrations::PAUSED.load(std::sync::atomic::Ordering::Relaxed)).await;
    let result = run_plan(&runtime, &requester, &ctx, spec, cancel_rx).await;
    runtime.finish_run(run_id);
    Ok(match result {
        Ok(text) => ButtonResult { ok: true, text },
        Err(text) => ButtonResult { ok: false, text },
    })
}

async fn run_plan(
    runtime: &MochiRuntime,
    requester: &TauriApprovalRequester,
    ctx: &ToolContext,
    spec: &Spec,
    cancel_rx: tokio::sync::watch::Receiver<bool>,
) -> Result<String, String> {
    let args = match &spec.plan {
        Plan::Fixed(args) => args(),
        Plan::Reads { read, then } => {
            let lido = runtime
                .invoke_tool(spec.tool, read(), ctx, requester, cancel_rx.clone())
                .await
                .map_err(|e| e.to_string())?;
            then(&lido.output)?
        }
        // `mochi_button_run` trata o botão de voz antes; aqui ele não tem ferramenta para chamar.
        Plan::Voz(_) => return Err("este botão não chama ferramenta".into()),
    };
    runtime
        .invoke_tool(spec.tool, args, ctx, requester, cancel_rx)
        .await
        .map(|ok| ok.audit_summary)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mochi::registry::ToolRegistry;
    use std::sync::Arc;

    fn runtime() -> MochiRuntime {
        MochiRuntime::new_with_registry(Arc::new(ToolRegistry::with_default_tools()))
    }

    fn all_caps() -> ToolContext {
        [
            "audio_endpoint",
            "internal_display",
            "media_session",
            "display",
        ]
        .into_iter()
        .fold(ToolContext::new(), |c, cap| c.with_capability(cap))
    }

    /// Uma leitura plausível de cada ferramenta, para exercitar o segundo passo dos botões que leem antes.
    fn sample(tool: &str) -> Value {
        match tool {
            "audio" => json!({ "nivel": 40, "mudo": false }),
            _ => json!({ "janelas": [
                { "alvo": 0, "titulo": "Explorer" },
                { "alvo": 1, "titulo": "Antigravity - projeto" },
                { "alvo": 2, "titulo": "Codex" },
                { "alvo": 3, "titulo": "Claude Code" },
            ] }),
        }
    }

    fn todos_os_lados() -> Lados {
        Lados {
            pc: true,
            web: true,
        }
    }

    #[test]
    fn every_button_points_at_a_registered_tool_with_valid_arguments() {
        let rt = runtime();
        for s in SPECS {
            // Os botões de voz não chamam ferramenta: o campo fica vazio e o clique vai a `flow::agente`.
            if let Plan::Voz(_) = s.plan {
                assert!(s.tool.is_empty(), "{}", s.id);
                continue;
            }
            let def = rt.registry().get_if_available(s.tool, &all_caps());
            // `bloquear_tela` só existe quando o sistema oferece; o resto tem de estar sempre registrado.
            let Ok(def) = def else {
                assert_eq!(s.tool, "bloquear_tela", "{}", s.id);
                continue;
            };
            let validate = |v: &Value| {
                crate::mochi::validate_schema(&def.input_schema, v)
                    .unwrap_or_else(|e| panic!("{}: {e}", s.id))
            };
            match &s.plan {
                Plan::Fixed(args) => validate(&args()),
                Plan::Reads { read, then } => {
                    validate(&read());
                    validate(&then(&sample(s.tool)).unwrap_or_else(|e| panic!("{}: {e}", s.id)));
                }
                Plan::Voz(_) => unreachable!("tratado acima"),
            }
        }
    }

    #[test]
    fn ids_are_unique() {
        let ids: HashSet<_> = SPECS.iter().map(|s| s.id).collect();
        assert_eq!(ids.len(), SPECS.len());
    }

    #[test]
    fn volume_steps_stay_inside_zero_to_one_hundred() {
        assert_eq!(
            volume_step(&json!({ "nivel": 40 }), 10).unwrap()["nivel"],
            50
        );
        assert_eq!(
            volume_step(&json!({ "nivel": 5 }), -10).unwrap()["nivel"],
            0
        );
        assert_eq!(
            volume_step(&json!({ "nivel": 98 }), 10).unwrap()["nivel"],
            100
        );
        assert!(volume_step(&json!({}), 10).is_err());
    }

    #[test]
    fn mute_toggles_from_the_state_just_read() {
        assert_eq!(
            mute_toggle(&json!({ "mudo": false })).unwrap()["acao"],
            "silenciar"
        );
        assert_eq!(
            mute_toggle(&json!({ "mudo": true })).unwrap()["acao"],
            "reativar_som"
        );
        assert!(mute_toggle(&json!({})).is_err());
    }

    #[test]
    fn side_by_side_picks_the_three_windows_in_order_and_refuses_with_fewer_than_two() {
        let todas = arrange_side_by_side(&sample("janelas")).unwrap();
        assert_eq!(
            todas["alvos"],
            json!([2, 3, 1]),
            "Codex, Claude, Antigravity"
        );
        let duas = json!({ "janelas": [{ "alvo": 7, "titulo": "Claude" }, { "alvo": 9, "titulo": "Codex" }] });
        assert_eq!(arrange_side_by_side(&duas).unwrap()["alvos"], json!([9, 7]));
        let uma = json!({ "janelas": [{ "alvo": 0, "titulo": "Codex" }, { "alvo": 1, "titulo": "Notepad" }] });
        assert!(arrange_side_by_side(&uma).is_err());
        assert!(arrange_side_by_side(&json!({})).is_err());
    }

    #[test]
    fn without_the_capability_the_button_is_off_with_a_reason() {
        let rt = runtime();
        let off = list_for(&rt, &ToolContext::new(), None, todos_os_lados());
        let media = off.iter().find(|b| b.id == "media_next").unwrap();
        assert!(!media.available);
        assert!(media.reason.is_some());
        let on = list_for(&rt, &all_caps(), None, todos_os_lados());
        assert!(on.iter().find(|b| b.id == "media_next").unwrap().available);
    }

    #[test]
    fn paused_turns_every_button_off() {
        let rt = runtime();
        let ctx = ToolContext::new()
            .with_capability("media_session")
            .with_paused(true);
        assert!(list_for(&rt, &ctx, None, todos_os_lados())
            .iter()
            .all(|b| !b.available));
    }

    #[test]
    fn os_botoes_de_voz_so_aparecem_com_o_lado_ligado() {
        let rt = runtime();
        let ids = |lados: Lados| -> Vec<&'static str> {
            list_for(&rt, &all_caps(), None, lados)
                .iter()
                .map(|b| b.id)
                .collect()
        };
        let nenhum = ids(Lados {
            pc: false,
            web: false,
        });
        assert!(!nenhum.contains(&"agente_pc") && !nenhum.contains(&"agente_web"));
        // Os botões antigos não mudam com a voz desligada.
        assert!(nenhum.contains(&"media_next") && nenhum.contains(&"lock"));
        let so_pc = ids(Lados {
            pc: true,
            web: false,
        });
        assert!(so_pc.contains(&"agente_pc") && !so_pc.contains(&"agente_web"));
        let so_web = ids(Lados {
            pc: false,
            web: true,
        });
        assert!(!so_web.contains(&"agente_pc") && so_web.contains(&"agente_web"));
        let ambos = ids(todos_os_lados());
        assert!(ambos.contains(&"agente_pc") && ambos.contains(&"agente_web"));
    }

    #[test]
    fn o_botao_de_voz_nao_depende_de_ferramenta_e_so_para_com_a_pausa() {
        let rt = runtime();
        // Sem nenhuma capacidade (nenhuma ferramenta disponível), o botão de voz continua ligado.
        let solto = list_for(&rt, &ToolContext::new(), None, todos_os_lados());
        let pc = solto.iter().find(|b| b.id == "agente_pc").unwrap();
        assert!(pc.available && pc.reason.is_none());
        assert_eq!(pc.label, "Talk to the PC agent");
        // A pausa rápida desliga o botão de voz, com o motivo.
        let pausado = ToolContext::new().with_paused(true);
        let off = list_for(&rt, &pausado, None, todos_os_lados());
        let web = off.iter().find(|b| b.id == "agente_web").unwrap();
        assert!(!web.available && web.reason.is_some());
    }

    #[test]
    fn o_botao_de_voz_pode_ser_escondido_e_reordenado_como_os_outros() {
        let picked = vec!["agente_web".to_string(), "lock".to_string()];
        let got: Vec<_> = choose(Some(&picked)).iter().map(|s| s.id).collect();
        assert_eq!(got, ["agente_web", "lock"]);
        let ligados: Vec<_> = catalog_for(todos_os_lados())
            .into_iter()
            .map(|c| c.id)
            .collect();
        assert!(ligados.contains(&"agente_pc") && ligados.contains(&"agente_web"));
    }

    #[test]
    fn o_catalogo_tem_todos_os_ids_com_lado_ligado_certo_para_cada_lado() {
        let todos_ids: Vec<&'static str> = SPECS.iter().map(|s| s.id).collect();
        let casos = [(true, true), (true, false), (false, true), (false, false)];
        for (pc, web) in casos {
            let lados = Lados { pc, web };
            let catalogo = catalog_for(lados);
            let ids: Vec<&'static str> = catalogo.iter().map(|c| c.id).collect();
            assert_eq!(ids, todos_ids, "todos os botões, na ordem declarada");
            for c in &catalogo {
                let esperado = match c.id {
                    "agente_pc" => pc,
                    "agente_web" => web,
                    _ => true,
                };
                assert_eq!(c.lado_ligado, esperado, "lado_ligado de {}", c.id);
            }
        }
        let json = serde_json::to_value(catalog_for(Lados {
            pc: false,
            web: true,
        }))
        .expect("catálogo serializa");
        let pc = json
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == "agente_pc")
            .unwrap();
        assert_eq!(pc["ladoLigado"], json!(false));
        assert!(pc.get("lado_ligado").is_none(), "o campo sai em camelCase");
    }

    #[test]
    fn a_ordem_gravada_do_botao_de_voz_sobrevive_ao_lado_desligado() {
        // A ordem gravada pelo dono tem o botão de voz no meio. Com o lado desligado ele some da lista,
        // mas a escolha continua a mesma: quando o lado volta, o botão reaparece no lugar gravado.
        let gravada = vec![
            "lock".to_string(),
            "agente_web".to_string(),
            "media_next".to_string(),
        ];
        let rt = runtime();
        let so_lock_e_media = |lados: Lados| -> Vec<&'static str> {
            list_for(&rt, &all_caps(), Some(&gravada), lados)
                .iter()
                .map(|b| b.id)
                .collect()
        };
        let desligado = so_lock_e_media(Lados {
            pc: true,
            web: false,
        });
        assert_eq!(desligado, ["lock", "media_next"]);
        let ligado = so_lock_e_media(todos_os_lados());
        assert_eq!(ligado, ["lock", "agente_web", "media_next"]);
    }

    #[test]
    fn a_second_click_while_running_is_refused() {
        let first = Busy::take("teste").expect("first");
        assert!(Busy::take("teste").is_none());
        drop(first);
        assert!(Busy::take("teste").is_some());
    }

    #[test]
    fn the_choice_orders_filters_and_forgives() {
        let ids = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let all: Vec<_> = choose(None).iter().map(|s| s.id).collect();
        assert_eq!(all.len(), SPECS.len(), "nothing chosen: every button");
        assert!(choose(Some(&[])).is_empty(), "an empty choice: none");
        let picked = ids(&["lock", "media_next", "lock", "gone", "mute"]);
        let got: Vec<_> = choose(Some(&picked)).iter().map(|s| s.id).collect();
        assert_eq!(
            got,
            ["lock", "media_next", "mute"],
            "order kept, repeat and unknown id dropped"
        );
    }
}
