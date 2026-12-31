//! Shims privados mantidos apenas durante a F3a para manter `proativo/` compilando até a F3b.
//! `ajudantes/`, `vigia/` e `rotinas/` já foram removidos do app; a F3b remove `proativo/` inteiro.

#[allow(dead_code, unused_variables)]
pub(crate) mod vigia {
    pub mod estado {
        use serde::{Deserialize, Serialize};

        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub enum What {
            Alert,
            Disabled,
            Summary,
            Before,
            After,
        }

        #[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub struct Pend {
            pub key: String,
            pub what: What,
            pub who: String,
            pub at_ms: i64,
            pub start_ms: i64,
        }
    }

    pub mod motor {
        pub const AFTER_WINDOW_MS: i64 = 60 * 60_000;
    }

    pub mod pauta {
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum Sinal {
            DevoResponder,
            OrigemAmbigua,
            AguardoResposta,
        }
    }

    pub mod resumo {
        use serde::Serialize;

        #[derive(Clone, Debug, PartialEq, Eq, Serialize)]
        #[serde(rename_all = "camelCase")]
        pub struct WaitingOtherItem {
            pub source: &'static str,
            pub target_id: String,
            pub contact: String,
            pub subject: String,
            pub elapsed_days: i64,
        }

        #[derive(Clone, Debug, PartialEq, Eq, Serialize)]
        #[serde(rename_all = "camelCase")]
        pub struct WaitingReplyItem {
            pub chat_id: String,
            pub contact: String,
        }

        #[derive(Clone, Debug, PartialEq, Eq, Serialize)]
        #[serde(rename_all = "camelCase")]
        pub struct OpenPromiseItem {
            pub id: String,
            pub chat_id: String,
            pub contact: String,
            pub date: Option<String>,
            pub why: Option<String>,
        }
    }

    pub fn toast_text(
        summary: bool,
        alerts: usize,
        disabled: usize,
        before: usize,
    ) -> (String, String) {
        toast_text_full(summary, alerts, disabled, before, 0)
    }

    pub fn toast_text_full(
        summary: bool,
        alerts: usize,
        disabled: usize,
        before: usize,
        after: usize,
    ) -> (String, String) {
        let mut parts: Vec<String> = Vec::new();
        if before > 0 {
            parts.push("Um compromisso começa em breve.".to_string());
        }
        if after > 0 {
            parts.push("Um compromisso terminou.".to_string());
        }
        if summary {
            parts.push("Resumo do dia pronto.".to_string());
        }
        if alerts > 0 {
            parts.push(format!("{alerts} alerta(s)."));
        }
        if disabled > 0 {
            parts.push(format!("{disabled} aviso(s) pausado(s)."));
        }
        let body = if parts.is_empty() {
            "Aviso".to_string()
        } else {
            parts.join(" ")
        };
        ("Lumen".to_string(), body)
    }

    pub fn proxima_reuniao_em_cache(_agora_ms: i64) -> Option<(String, i64, bool)> {
        None
    }

    pub fn reuniao_em_cache_disponivel(_chave: &str, _agora_ms: i64) -> bool {
        false
    }
}

#[allow(dead_code, unused_variables)]
pub(crate) mod rotinas {
    use serde::{Deserialize, Serialize};

    pub const MAX_PROPOSTAS: usize = 3;

    #[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase")]
    pub(crate) struct ExecucaoManual {
        pub rotina_id: String,
        pub semana: i64,
        pub dia_semana: u8,
        pub hora: u8,
    }

    pub fn execucoes_manuais_em_memoria() -> Vec<ExecucaoManual> {
        Vec::new()
    }

    pub fn rotinas_em_memoria() -> Vec<modelo::Rotina> {
        Vec::new()
    }

    pub fn propor_em_memoria(_entrada: modelo::Entrada) -> Result<String, String> {
        Err("As rotinas foram removidas.".to_string())
    }

    pub mod modelo {
        use serde::{Deserialize, Serialize};
        use serde_json::Value;

        use crate::tasks::model::{
            days_from_civil, format_date, local_parts_at, parse_date, TODO_TIME_ZONE,
        };

        pub const MAX_NOME: usize = 40;
        pub const ZONA: &str = TODO_TIME_ZONE;

        fn objeto_vazio() -> Value {
            Value::Object(serde_json::Map::new())
        }

        #[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub struct Passo {
            pub ferramenta: String,
            #[serde(default = "objeto_vazio")]
            pub argumentos: Value,
        }

        #[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub struct Horario {
            pub hora: u8,
            pub minuto: u8,
            #[serde(default)]
            pub ate: Option<String>,
            #[serde(default, skip_serializing_if = "Vec::is_empty")]
            pub dias: Vec<u8>,
            #[serde(default, skip_serializing_if = "Option::is_none")]
            pub em: Option<String>,
        }

        #[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub struct Rotina {
            pub id: String,
            pub nome: String,
            pub passos: Vec<Passo>,
            #[serde(default)]
            pub horario: Option<Horario>,
            #[serde(default)]
            pub vigia: Option<String>,
            #[serde(default)]
            pub aprovacao: Option<String>,
            #[serde(default, skip_serializing_if = "Option::is_none")]
            pub aprovada_em_ms: Option<i64>,
            #[serde(default)]
            pub ultimo_dia: Option<String>,
            #[serde(default)]
            pub ultima: Option<()>,
            #[serde(default)]
            pub pendente: Option<()>,
        }

        impl Rotina {
            pub fn aprovada(&self) -> bool {
                false
            }

            pub fn impressao(&self) -> String {
                String::new()
            }
        }

        #[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub struct Entrada {
            #[serde(default)]
            pub id: Option<String>,
            pub nome: String,
            pub passos: Vec<Passo>,
            #[serde(default)]
            pub horario: Option<Horario>,
            #[serde(default)]
            pub vigia: Option<String>,
        }

        pub fn dia_de(ms: i64) -> String {
            let (y, m, d, _, _) = local_parts_at(ms, ZONA);
            format_date(y, m, d)
        }

        pub fn dia_da_semana(dia: &str) -> Option<u8> {
            let (y, m, d) = parse_date(dia)?;
            u8::try_from((days_from_civil(y, m, d) + 3).rem_euclid(7)).ok()
        }

        pub fn pode_ser_passo_de_rotina(_id: &str) -> bool {
            false
        }
    }

    pub mod executor {
        use std::sync::atomic::AtomicBool;
        use std::time::Duration;

        use crate::mochi::chat_bridge::RunStateSink;
        use crate::mochi::permissions::{
            ApprovalFuture, ApprovalPromptRequest, ApprovalRequester, UserApprovalReply,
        };
        use crate::mochi::registry::{RiskLevel, ToolContext, ToolError, ToolRegistry};
        use crate::mochi::MochiRuntime;

        pub struct ConfirmedCardApprovalRequester {
            _expected_tool_id: String,
            _expected_risk: RiskLevel,
            _used: AtomicBool,
        }

        impl ConfirmedCardApprovalRequester {
            pub fn new(expected_tool_id: impl Into<String>, expected_risk: RiskLevel) -> Self {
                Self {
                    _expected_tool_id: expected_tool_id.into(),
                    _expected_risk: expected_risk,
                    _used: AtomicBool::new(false),
                }
            }
        }

        impl ApprovalRequester for ConfirmedCardApprovalRequester {
            fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                Box::pin(async move { UserApprovalReply::NoResponse })
            }
        }

        #[allow(clippy::too_many_arguments)]
        pub async fn executar_passo_unico(
            _runtime: &MochiRuntime,
            _tool_ctx: &ToolContext,
            _requester_builder: impl FnOnce(u64) -> Box<dyn ApprovalRequester>,
            _sink: &dyn RunStateSink,
            _ferramenta: &str,
            _argumentos: serde_json::Value,
            _registro: &ToolRegistry,
            _prazo_total: Duration,
        ) -> Result<(), ToolError> {
            Err(ToolError::ExecutionFailed(
                "As rotinas foram removidas.".to_string(),
            ))
        }
    }
}
