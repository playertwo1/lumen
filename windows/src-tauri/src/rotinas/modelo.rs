// A rotina (J9.5, D23): uma lista ordenada de chamadas de ferramentas do registro, com os argumentos
// já validados pelo schema de cada uma. O dono aprova a **impressão** do conteúdo todo; qualquer
// mudança muda a impressão e a rotina volta a esperar aprovação. Este arquivo é puro: não fala com
// o Tauri, não loga e não executa nada. Guarda só o necessário (nome, passos, horário, vigia).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::mochi::chat_bridge::ASK_TOOL_ID;
use crate::mochi::guardas::{canonico, chave_chamada, reparar_argumentos};
use crate::mochi::registry::{validate_schema, RiskLevel, ToolRegistry};
use crate::tasks::model::{
    civil_from_days, days_from_civil, format_date, local_parts_at, parse_date,
};
use crate::text_fold::fold_pt;

pub const MAX_PASSOS: usize = 20;
pub const MAX_ROTINAS: usize = 20;
pub const MAX_NOME: usize = 40;
/// A ferramenta com que o modelo propõe uma rotina (nunca é passo de rotina).
pub const PROPOR_TOOL_ID: &str = "propor_rotina";
pub const ZONA: &str = crate::tasks::model::TODO_TIME_ZONE;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Passo {
    pub ferramenta: String,
    #[serde(default = "objeto_vazio")]
    pub argumentos: Value,
}

fn objeto_vazio() -> Value {
    Value::Object(serde_json::Map::new())
}

/// A esta hora (fuso do dono): todo dia, ou só nos `dias` da semana (0 = segunda … 6 = domingo), ou
/// uma vez só em `em`; até a data `ate` (inclusive), se houver. `dias` e `em` vazios = todo dia.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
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

/// O dia da semana de `aaaa-mm-dd`: 0 = segunda … 6 = domingo (1970-01-01 foi quinta).
pub fn dia_da_semana(dia: &str) -> Option<u8> {
    let (y, m, d) = parse_date(dia)?;
    u8::try_from((days_from_civil(y, m, d) + 3).rem_euclid(7)).ok()
}

/// Como a última execução terminou: só códigos fixos e o passo, nunca resultado nem argumento.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UltimaExecucao {
    pub em_ms: i64,
    pub fim: String,
    pub passo: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub erro_categoria: Option<String>,
}

/// Ponto de retomada persistido de uma rotina desacompanhada parada em um passo que exige
/// confirmação. Guarda o resumo da simulação e os argumentos validados pelo schema (já estão em
/// `passos`), sem segredos nem tokens, e nunca entra em `impressao()`. Os resumos de leitura
/// ficam só na memória: podem trazer títulos, páginas ou tela de terceiros.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointPendente {
    pub origem: crate::prepared_actions::ActionSource,
    pub escopo_gatilho: String,
    /// `aaaa-mm-dd` local em que a rotina disparou.
    pub dia: String,
    pub impressao_aprovada: String,
    /// Índice 0-based do passo que aguarda confirmação em `rotina.passos`.
    pub indice: usize,
    pub ferramenta: String,
    #[serde(default = "objeto_vazio")]
    pub argumentos: Value,
    pub risco: RiskLevel,
    /// Resumo curto e higienizado da simulação (`dry_run`).
    pub resumo_simulacao: String,
    /// Resumos higienizados dos passos anteriores acumulados nesta execução. Nunca vão ao disco
    /// (como `Relato::resumos`): depois de um reinício a retomada segue só com o que rodar dali.
    #[serde(skip)]
    pub resumos_anteriores: Vec<String>,
    pub criado_em_ms: i64,
    pub expira_em_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rotina {
    pub id: String,
    pub nome: String,
    pub passos: Vec<Passo>,
    #[serde(default)]
    pub horario: Option<Horario>,
    /// O id de um vigia que dispara esta rotina.
    #[serde(default)]
    pub vigia: Option<String>,
    /// A impressão que o dono aprovou.
    #[serde(default)]
    pub aprovacao: Option<String>,
    /// Quando o dono aprovou (ms). Sem ele, a rotina conta como aprovada antes de qualquer horário de hoje.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aprovada_em_ms: Option<i64>,
    /// `aaaa-mm-dd` do último dia em que o horário disparou (no máximo uma vez por dia).
    #[serde(default)]
    pub ultimo_dia: Option<String>,
    #[serde(default)]
    pub ultima: Option<UltimaExecucao>,
    /// Checkpoint persistido quando uma rotina desacompanhada aguarda confirmação de um passo.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pendente: Option<CheckpointPendente>,
}

/// O que a tela e o modelo enviam para criar ou mudar uma rotina (sem aprovação nem histórico).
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

/// Autorização prévia escopada a um passo específico de uma rotina aprovada.
/// Só pode ser construída via `Rotina::pre_auth_para_passo` quando `rotina.aprovada()` é
/// verdadeiro (a `aprovacao` gravada bate com o SHA-256 canônico atual `rotina.impressao()`).
/// Nunca autoriza `RiskLevel::High` e nunca grava `alwaysAllow` global.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RoutinePreAuth {
    routine_id: String,
    approved_impressao: String,
    step_index: usize,
    tool_id: String,
}

impl RoutinePreAuth {
    #[allow(dead_code)]
    pub fn routine_id(&self) -> &str {
        &self.routine_id
    }

    #[allow(dead_code)]
    pub fn approved_impressao(&self) -> &str {
        &self.approved_impressao
    }

    #[allow(dead_code)]
    pub fn step_index(&self) -> usize {
        self.step_index
    }

    #[allow(dead_code)]
    pub fn tool_id(&self) -> &str {
        &self.tool_id
    }

    /// Confere se a autorização prévia tem rotina, impressão SHA-256 canônica (64 hex) e
    /// ferramenta exatamente correspondentes.
    pub fn matches_tool(&self, tool_id: &str) -> bool {
        !self.routine_id.trim().is_empty()
            && self.approved_impressao.len() == 64
            && self
                .approved_impressao
                .bytes()
                .all(|b| b.is_ascii_hexdigit())
            && self.tool_id == tool_id
    }
}

impl Rotina {
    /// SHA-256 do conteúdo em forma canônica: é isto que o dono aprova.
    pub fn impressao(&self) -> String {
        impressao_de(&self.nome, &self.passos, &self.horario, &self.vigia)
    }

    pub fn aprovada(&self) -> bool {
        self.aprovacao.as_deref() == Some(self.impressao().as_str())
    }

    /// Constrói uma autorização prévia escopada para o passo `step_index` apenas quando
    /// `self.aprovada()` é verdadeiro. Qualquer mudança em nome, passos, argumentos, horário ou
    /// vigia altera `self.impressao()`, invalida `self.aprovada()` e devolve `None`.
    pub fn pre_auth_para_passo(&self, step_index: usize) -> Option<RoutinePreAuth> {
        if !self.aprovada() {
            return None;
        }
        let passo = self.passos.get(step_index)?;
        Some(RoutinePreAuth {
            routine_id: self.id.clone(),
            approved_impressao: self.impressao(),
            step_index,
            tool_id: passo.ferramenta.clone(),
        })
    }

    /// Devolve o checkpoint pendente apenas se a rotina continuar aprovada com a mesma impressão,
    /// o passo ainda corresponder e o prazo de 24 h não tiver expirado.
    pub fn checkpoint_ativo(&self, agora_ms: i64) -> Option<&CheckpointPendente> {
        let cp = self.pendente.as_ref()?;
        if !self.aprovada()
            || cp.impressao_aprovada != self.impressao()
            || agora_ms >= cp.expira_em_ms
        {
            return None;
        }
        self.passos
            .get(cp.indice)
            .filter(|p| p.ferramenta == cp.ferramenta)?;
        Some(cp)
    }

    /// Indica se há um checkpoint pendente ativo para o dia local informado (`aaaa-mm-dd`).
    pub fn tem_pendente_no_dia(&self, dia: &str, agora_ms: i64) -> bool {
        self.checkpoint_ativo(agora_ms)
            .is_some_and(|cp| cp.dia == dia)
    }
}

pub fn impressao_de(
    nome: &str,
    passos: &[Passo],
    horario: &Option<Horario>,
    vigia: &Option<String>,
) -> String {
    let corpo = json!({
        "nome": nome,
        "passos": passos.iter().map(|p| json!({ "f": p.ferramenta, "a": p.argumentos })).collect::<Vec<_>>(),
        "horario": horario.as_ref().map(|h| {
            let mut v = json!({ "h": h.hora, "m": h.minuto, "ate": h.ate });
            // Só entram quando usados: a impressão das rotinas antigas (todo dia) não muda.
            if !h.dias.is_empty() {
                v["d"] = json!(h.dias);
            }
            if let Some(em) = &h.em {
                v["em"] = json!(em);
            }
            v
        }),
        "vigia": vigia,
    });
    let digest = ring::digest::digest(&ring::digest::SHA256, canonico(&corpo).as_bytes());
    digest.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// Categorias explícitas de ferramentas elegíveis como passo de rotina.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CategoriaRotina {
    Sistema,
    Tarefas,
    Orbit,
    Web,
    Tela,
    Delegacao,
    WhatsAppRascunho,
    EmailRascunho,
    #[cfg(test)]
    Teste,
}

/// Ferramentas estritamente interativas (chat ou clique em cartão): nunca podem ser passo de rotina.
pub fn e_bloqueada_em_rotina(id: &str) -> bool {
    matches!(
        id,
        ASK_TOOL_ID | PROPOR_TOOL_ID | crate::mochi::previa::ID | crate::whatsapp::aprovar::TOOL_ID
    )
}

/// Política explícita de elegibilidade por categoria para passos de rotina (negação por padrão).
pub fn categoria_na_rotina(id: &str) -> Option<CategoriaRotina> {
    if e_bloqueada_em_rotina(id) {
        return None;
    }
    if matches!(
        id,
        "ping"
            | "janelas"
            | "audio"
            | "brilho"
            | "apps"
            | "midia"
            | "bloquear_tela"
            | "suspender"
            | "reiniciar"
            | "desligar"
    ) {
        return Some(CategoriaRotina::Sistema);
    }
    if crate::tasks::ferramentas::e_de_tarefa(id) {
        return Some(CategoriaRotina::Tarefas);
    }
    if matches!(
        id,
        crate::orbit::TOOL_CREATE | crate::orbit::TOOL_COMPLETE | crate::orbit::TOOL_RESCHEDULE
    ) {
        return Some(CategoriaRotina::Orbit);
    }
    if matches!(
        id,
        crate::web::leitura::ID
            | crate::web::acao::ID
            | crate::web::acao::ID_ENVIO
            | crate::web::download::ID
    ) {
        return Some(CategoriaRotina::Web);
    }
    if matches!(
        id,
        crate::computer_use::leitura::ID | crate::computer_use::acao::ID
    ) {
        return Some(CategoriaRotina::Tela);
    }
    if id == crate::delegar::ID {
        return Some(CategoriaRotina::Delegacao);
    }
    if id == crate::whatsapp::rascunho_tool::TOOL_ID {
        return Some(CategoriaRotina::WhatsAppRascunho);
    }
    if id == crate::mail::rascunho_tool::TOOL_ID {
        return Some(CategoriaRotina::EmailRascunho);
    }
    #[cfg(test)]
    if id.starts_with("t_") {
        return Some(CategoriaRotina::Teste);
    }
    None
}

/// Indica se a ferramenta é elegível para compor passos de uma rotina.
pub fn pode_ser_passo_de_rotina(id: &str) -> bool {
    categoria_na_rotina(id).is_some()
}

/// Valida o conteúdo contra o registro e devolve os passos já reparados (só o trivial).
/// Qualquer problema invalida a rotina inteira.
pub fn validar(
    nome: &str,
    passos: &[Passo],
    horario: &Option<Horario>,
    vigia: &Option<String>,
    registro: &ToolRegistry,
    hoje: Option<&str>,
) -> Result<Vec<Passo>, String> {
    let nome = nome.trim();
    if nome.is_empty() || nome.chars().count() > MAX_NOME || nome.chars().any(char::is_control) {
        return Err(format!("O nome precisa ter de 1 a {MAX_NOME} caracteres."));
    }
    if passos.is_empty() {
        return Err("A rotina precisa de pelo menos um passo.".into());
    }
    if passos.len() > MAX_PASSOS {
        return Err(format!("A rotina pode ter no máximo {MAX_PASSOS} passos."));
    }
    let gatilho_automatico = horario.is_some() || vigia.is_some();
    let mut reparados: Vec<Passo> = Vec::with_capacity(passos.len());
    let mut chaves: Vec<String> = Vec::new();
    for (i, passo) in passos.iter().enumerate() {
        let n = i + 1;
        let id = passo.ferramenta.trim();
        // Ferramentas exclusivas do chat interativo (ou de clique em cartão) não rodam em rotina.
        if e_bloqueada_em_rotina(id) {
            return Err(format!(
                "Passo {n}: esta ferramenta não pode ser passo de rotina."
            ));
        }
        let Some(definicao) = registro.definition(id) else {
            return Err(format!("Passo {n}: ferramenta desconhecida ou desligada."));
        };
        if !pode_ser_passo_de_rotina(id) {
            return Err(format!(
                "Passo {n}: esta ferramenta não pode ser passo de rotina."
            ));
        }
        if gatilho_automatico && definicao.risk == RiskLevel::High {
            return Err(format!(
                "Passo {n}: ferramentas de risco alto só podem rodar em rotinas manuais (sem horário nem vigia)."
            ));
        }
        let bruto = if passo.argumentos.is_null() {
            objeto_vazio()
        } else {
            passo.argumentos.clone()
        };
        if !bruto.is_object() {
            return Err(format!("Passo {n}: os argumentos precisam ser um objeto."));
        }
        let argumentos = reparar_argumentos(&definicao.input_schema, &bruto);
        if let Err(erro) = validate_schema(&definicao.input_schema, &argumentos) {
            return Err(format!("Passo {n}: {erro}"));
        }
        let chave = chave_chamada(id, &argumentos);
        if chaves.contains(&chave) {
            return Err(format!(
                "Passo {n}: repete um passo anterior (mesma ferramenta, mesmos argumentos)."
            ));
        }
        chaves.push(chave);
        reparados.push(Passo {
            ferramenta: id.to_string(),
            argumentos,
        });
    }
    if let Some(h) = horario {
        if h.hora > 23 || h.minuto > 59 {
            return Err("O horário não existe.".into());
        }
        if let Some(ate) = &h.ate {
            if parse_date(ate).is_none() {
                return Err("A data de fim precisa ser aaaa-mm-dd.".into());
            }
            if hoje.is_some_and(|hoje| ate.as_str() < hoje) {
                return Err("A data de fim já passou.".into());
            }
        }
        if h.dias.iter().any(|d| *d > 6)
            || (1..h.dias.len()).any(|i| h.dias[..i].contains(&h.dias[i]))
        {
            return Err("Os dias da semana são inválidos.".into());
        }
        if let Some(em) = &h.em {
            if parse_date(em).is_none() {
                return Err("A data precisa ser aaaa-mm-dd.".into());
            }
            if !h.dias.is_empty() || h.ate.is_some() {
                return Err("Uma vez só não combina com dias da semana nem data de fim.".into());
            }
            if hoje.is_some_and(|hoje| em.as_str() < hoje) {
                return Err("A data já passou.".into());
            }
        }
    }
    if let Some(v) = vigia {
        if !crate::mochi::registry::is_valid_tool_id(v) {
            return Err("O id do vigia é inválido.".into());
        }
    }
    Ok(reparados)
}

/// O dia de hoje (`aaaa-mm-dd`) no fuso do dono.
pub fn dia_de(ms: i64) -> String {
    let (y, m, d, _, _) = local_parts_at(ms, ZONA);
    format_date(y, m, d)
}

/// O dia seguinte a `aaaa-mm-dd`.
pub fn dia_seguinte(dia: &str) -> Option<String> {
    let (y, m, d) = parse_date(dia)?;
    let (ny, nm, nd) = civil_from_days(days_from_civil(y, m, d) + 1);
    Some(format_date(ny, nm, nd))
}

// ── A loja ────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Loja {
    pub rotinas: Vec<Rotina>,
}

fn novo_id(nome: &str, agora_ms: i64) -> String {
    let digest = ring::digest::digest(
        &ring::digest::SHA256,
        format!("{nome}|{agora_ms}").as_bytes(),
    );
    let hex: String = digest.as_ref()[..6]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("rt-{hex}")
}

impl Loja {
    pub fn achar(&self, id: &str) -> Option<&Rotina> {
        self.rotinas.iter().find(|r| r.id == id)
    }

    pub fn achar_mut(&mut self, id: &str) -> Option<&mut Rotina> {
        self.rotinas.iter_mut().find(|r| r.id == id)
    }

    /// Acha pelo nome, sem acento nem caixa.
    pub fn achar_por_nome(&self, nome: &str) -> Option<&Rotina> {
        let alvo = fold_pt(nome.trim());
        if alvo.is_empty() {
            return None;
        }
        self.rotinas.iter().find(|r| fold_pt(&r.nome) == alvo)
    }

    /// Salva uma rotina nova ou a mudança de uma existente. **Nunca aprova**: se o conteúdo
    /// mudou, a aprovação antiga deixa de valer sozinha (a impressão é outra).
    pub fn salvar(
        &mut self,
        entrada: Entrada,
        registro: &ToolRegistry,
        agora_ms: i64,
    ) -> Result<String, String> {
        let hoje = dia_de(agora_ms);
        let passos = validar(
            &entrada.nome,
            &entrada.passos,
            &entrada.horario,
            &entrada.vigia,
            registro,
            Some(&hoje),
        )?;
        let nome = entrada.nome.trim().to_string();
        let repetido = self
            .rotinas
            .iter()
            .any(|r| fold_pt(&r.nome) == fold_pt(&nome) && Some(&r.id) != entrada.id.as_ref());
        if repetido {
            return Err("Já existe uma rotina com esse nome.".into());
        }
        match entrada.id {
            Some(id) => {
                let rotina = self
                    .achar_mut(&id)
                    .ok_or_else(|| "Rotina não encontrada.".to_string())?;
                let impressao_antes = rotina.impressao();
                rotina.nome = nome;
                rotina.passos = passos;
                rotina.horario = entrada.horario;
                rotina.vigia = entrada.vigia;
                if rotina.impressao() != impressao_antes {
                    rotina.pendente = None;
                }
                Ok(id)
            }
            None => {
                if self.rotinas.len() >= MAX_ROTINAS {
                    return Err(format!(
                        "O limite é de {MAX_ROTINAS} rotinas. Apague uma antes."
                    ));
                }
                let id = novo_id(&nome, agora_ms);
                self.rotinas.push(Rotina {
                    id: id.clone(),
                    nome,
                    passos,
                    horario: entrada.horario,
                    vigia: entrada.vigia,
                    aprovacao: None,
                    aprovada_em_ms: None,
                    ultimo_dia: None,
                    ultima: None,
                    pendente: None,
                });
                Ok(id)
            }
        }
    }

    /// O clique "Aprovar": só vale para a impressão que o dono viu, e a rotina precisa estar válida.
    pub fn aprovar(
        &mut self,
        id: &str,
        impressao: &str,
        registro: &ToolRegistry,
        agora_ms: i64,
    ) -> Result<(), String> {
        let hoje = dia_de(agora_ms);
        let rotina = self
            .achar_mut(id)
            .ok_or_else(|| "Rotina não encontrada.".to_string())?;
        if rotina.impressao() != impressao {
            return Err(
                "A rotina mudou desde que você a viu. Revise os passos e aprove de novo.".into(),
            );
        }
        validar(
            &rotina.nome,
            &rotina.passos,
            &rotina.horario,
            &rotina.vigia,
            registro,
            Some(&hoje),
        )?;
        rotina.aprovacao = Some(impressao.to_string());
        rotina.aprovada_em_ms = Some(agora_ms);
        Ok(())
    }

    pub fn apagar(&mut self, id: &str) -> bool {
        let antes = self.rotinas.len();
        self.rotinas.retain(|r| r.id != id);
        self.rotinas.len() != antes
    }

    /// Pode rodar agora? Aprovada **e** ainda válida no registro de hoje.
    pub fn pode_rodar(&self, id: &str, registro: &ToolRegistry) -> Result<&Rotina, String> {
        let rotina = self
            .achar(id)
            .ok_or_else(|| "Rotina não encontrada.".to_string())?;
        if !rotina.aprovada() {
            return Err("A rotina espera a sua aprovação.".into());
        }
        validar(
            &rotina.nome,
            &rotina.passos,
            &rotina.horario,
            &rotina.vigia,
            registro,
            None,
        )?;
        Ok(rotina)
    }
}

pub fn pasta() -> PathBuf {
    crate::platform::config_dir().join("rotinas")
}

pub fn carregar(dir: &Path) -> Loja {
    let path = dir.join("rotinas.json");
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) => {
            // Ausente é só primeira vez; outro erro pode ser arquivo com conteúdo: guarda.
            if e.kind() != std::io::ErrorKind::NotFound {
                crate::tasks::store::guardar_ilegivel(&path);
            }
            return Loja::default();
        }
    };
    serde_json::from_slice(&bytes).unwrap_or_else(|_| {
        crate::tasks::store::guardar_ilegivel(&path);
        Loja::default()
    })
}

/// Grava por um temporário e uma troca.
pub fn gravar(dir: &Path, loja: &Loja) -> bool {
    serde_json::to_vec(loja)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join("rotinas.json"), &bytes))
        .is_ok()
}

#[cfg(test)]
pub mod testes {
    //! Ferramentas e registro de mentira, compartilhados com os testes do executor e do agendador.
    use std::sync::Mutex;
    use std::time::Duration;

    use serde_json::{json, Value};

    use crate::mochi::registry::{
        Availability, ExecutionContext, RiskLevel, ToolDefinition, ToolError, ToolFuture,
        ToolRegistry,
    };

    /// O que as ferramentas de mentira rodaram, na ordem: `ferramenta:etiqueta`.
    pub static RODOU: Mutex<Vec<String>> = Mutex::new(Vec::new());

    pub fn rodou(prefixo: &str) -> Vec<String> {
        RODOU
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e.contains(prefixo))
            .cloned()
            .collect()
    }

    fn definicao(
        id: &'static str,
        risk: RiskLevel,
        execute: fn(Value, ExecutionContext) -> ToolFuture,
    ) -> ToolDefinition {
        ToolDefinition {
            id,
            description: "Ferramenta de teste.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "etiqueta": {"type": "string", "minLength": 1, "maxLength": 40},
                    "nivel": {"type": "integer", "minimum": 0, "maximum": 100}
                },
                "required": ["etiqueta"],
                "additionalProperties": false
            }),
            risk,
            timeout: Duration::from_secs(5),
            check_availability: |_| Availability::Available,
            dry_run: |_| Ok("Ação de teste".into()),
            execute,
            verify: |_, _| Ok(()),
            audit_summary: |_, _| "teste".into(),
        }
    }

    fn anotar(ferramenta: &str, args: &Value) {
        let etiqueta = args.get("etiqueta").and_then(Value::as_str).unwrap_or("?");
        RODOU
            .lock()
            .unwrap()
            .push(format!("{ferramenta}:{etiqueta}"));
    }

    pub fn registro() -> ToolRegistry {
        let mut r = ToolRegistry::new();
        r.register_and_enable(definicao("t_baixo", RiskLevel::Low, |a, _| {
            Box::pin(async move {
                anotar("t_baixo", &a);
                Ok(json!({ "ok": true, "etiqueta": a["etiqueta"] }))
            })
        }))
        .unwrap();
        r.register_and_enable(definicao("t_medio", RiskLevel::Medium, |a, _| {
            Box::pin(async move {
                anotar("t_medio", &a);
                Ok(json!({ "ok": true }))
            })
        }))
        .unwrap();
        r.register_and_enable(definicao("t_alto", RiskLevel::High, |a, _| {
            Box::pin(async move {
                anotar("t_alto", &a);
                Ok(json!({ "ok": true }))
            })
        }))
        .unwrap();
        r.register_and_enable(definicao("t_falha", RiskLevel::Low, |a, _| {
            Box::pin(async move {
                anotar("t_falha", &a);
                Err(ToolError::ExecutionFailed("falhou de propósito".into()))
            })
        }))
        .unwrap();
        r.register_and_enable(definicao("t_lento", RiskLevel::Low, |a, _| {
            Box::pin(async move {
                tokio::time::sleep(Duration::from_millis(120)).await;
                anotar("t_lento", &a);
                Ok(json!({ "ok": true, "etiqueta": a["etiqueta"] }))
            })
        }))
        .unwrap();
        r
    }
}

#[cfg(test)]
mod tests {
    use super::testes::registro;
    use super::*;

    fn passo(f: &str, etiqueta: &str) -> Passo {
        Passo {
            ferramenta: f.into(),
            argumentos: json!({ "etiqueta": etiqueta }),
        }
    }

    fn entrada(nome: &str, passos: Vec<Passo>) -> Entrada {
        Entrada {
            id: None,
            nome: nome.into(),
            passos,
            horario: None,
            vigia: None,
        }
    }

    const AGORA: i64 = 1_796_000_000_000;

    #[test]
    fn a_valid_routine_is_saved_but_never_approved_by_saving() {
        let mut loja = Loja::default();
        let id = loja
            .salvar(
                entrada(
                    "Modo programar",
                    vec![passo("t_baixo", "a"), passo("t_medio", "b")],
                ),
                &registro(),
                AGORA,
            )
            .unwrap();
        let r = loja.achar(&id).unwrap();
        assert!(!r.aprovada());
        assert!(loja.pode_rodar(&id, &registro()).is_err());
    }

    #[test]
    fn approval_needs_the_fingerprint_the_owner_saw() {
        let mut loja = Loja::default();
        let id = loja
            .salvar(
                entrada("a", vec![passo("t_baixo", "a")]),
                &registro(),
                AGORA,
            )
            .unwrap();
        assert!(loja
            .aprovar(&id, "outra-coisa", &registro(), AGORA)
            .is_err());
        let imp = loja.achar(&id).unwrap().impressao();
        loja.aprovar(&id, &imp, &registro(), AGORA).unwrap();
        assert!(loja.pode_rodar(&id, &registro()).is_ok());
    }

    #[test]
    fn any_change_asks_for_a_new_approval() {
        let mut loja = Loja::default();
        let id = loja
            .salvar(
                entrada("a", vec![passo("t_baixo", "a")]),
                &registro(),
                AGORA,
            )
            .unwrap();
        let imp = loja.achar(&id).unwrap().impressao();
        loja.aprovar(&id, &imp, &registro(), AGORA).unwrap();
        // Salvar o mesmo conteúdo não tira a aprovação.
        let mesma = Entrada {
            id: Some(id.clone()),
            ..entrada("a", vec![passo("t_baixo", "a")])
        };
        loja.salvar(mesma, &registro(), AGORA).unwrap();
        assert!(loja.achar(&id).unwrap().aprovada());
        // Mudar um argumento, o nome, o horário ou o vigia tira.
        let mudancas = [
            Entrada {
                id: Some(id.clone()),
                ..entrada("a", vec![passo("t_baixo", "b")])
            },
            Entrada {
                id: Some(id.clone()),
                ..entrada("a2", vec![passo("t_baixo", "a")])
            },
            Entrada {
                id: Some(id.clone()),
                horario: Some(Horario {
                    hora: 8,
                    minuto: 0,
                    ate: None,
                    ..Horario::default()
                }),
                ..entrada("a", vec![passo("t_baixo", "a")])
            },
            Entrada {
                id: Some(id.clone()),
                vigia: Some("ci".into()),
                ..entrada("a", vec![passo("t_baixo", "a")])
            },
            Entrada {
                id: Some(id.clone()),
                ..entrada("a", vec![passo("t_baixo", "a"), passo("t_medio", "a")])
            },
        ];
        for m in mudancas {
            // Volta ao conteúdo aprovado e aprova de novo, para testar cada mudança sozinha.
            let mut l = loja.clone();
            l.salvar(m, &registro(), AGORA).unwrap();
            assert!(!l.achar(&id).unwrap().aprovada());
            assert!(l.pode_rodar(&id, &registro()).is_err());
        }
    }

    #[test]
    fn an_invalid_routine_is_not_saved() {
        let reg = registro();
        let mut loja = Loja::default();
        let casos: Vec<(Entrada, &str)> = vec![
            (entrada("", vec![passo("t_baixo", "a")]), "nome"),
            (
                entrada(&"x".repeat(41), vec![passo("t_baixo", "a")]),
                "nome",
            ),
            (entrada("a", vec![]), "pelo menos um passo"),
            (entrada("a", vec![passo("nao_existe", "a")]), "desconhecida"),
            (
                entrada("a", vec![passo("perguntar_ao_dono", "a")]),
                "não pode ser passo",
            ),
            (
                entrada("a", vec![passo("propor_rotina", "a")]),
                "não pode ser passo",
            ),
            (
                entrada(
                    "a",
                    vec![Passo {
                        ferramenta: "t_baixo".into(),
                        argumentos: json!({}),
                    }],
                ),
                "etiqueta",
            ),
            (
                entrada(
                    "a",
                    vec![Passo {
                        ferramenta: "t_baixo".into(),
                        argumentos: json!({ "etiqueta": "a", "x": 1 }),
                    }],
                ),
                "x",
            ),
            (
                entrada(
                    "a",
                    vec![Passo {
                        ferramenta: "t_baixo".into(),
                        argumentos: json!([1]),
                    }],
                ),
                "objeto",
            ),
            (
                entrada("a", vec![passo("t_baixo", "a"), passo("t_baixo", "a")]),
                "repete",
            ),
            (
                entrada(
                    "a",
                    (0..21)
                        .map(|i| passo("t_baixo", &format!("p{i}")))
                        .collect(),
                ),
                "20 passos",
            ),
        ];
        for (e, trecho) in casos {
            let erro = loja.salvar(e, &reg, AGORA).unwrap_err();
            assert!(erro.contains(trecho), "{erro} / {trecho}");
        }
        assert!(loja.rotinas.is_empty());
        // Horário e vigia inválidos.
        for h in [
            Horario {
                hora: 24,
                minuto: 0,
                ate: None,
                ..Horario::default()
            },
            Horario {
                hora: 8,
                minuto: 60,
                ate: None,
                ..Horario::default()
            },
            Horario {
                hora: 8,
                minuto: 0,
                ate: Some("sexta".into()),
                ..Horario::default()
            },
            Horario {
                hora: 8,
                minuto: 0,
                ate: Some("2020-01-01".into()),
                ..Horario::default()
            },
        ] {
            let e = Entrada {
                horario: Some(h),
                ..entrada("a", vec![passo("t_baixo", "a")])
            };
            assert!(loja.salvar(e, &reg, AGORA).is_err());
        }
        let e = Entrada {
            vigia: Some("Com Espaço".into()),
            ..entrada("a", vec![passo("t_baixo", "a")])
        };
        assert!(loja.salvar(e, &reg, AGORA).is_err());
        assert!(loja.rotinas.is_empty());
    }

    #[test]
    fn the_trivial_repair_is_applied_before_saving() {
        let mut loja = Loja::default();
        let e = entrada(
            "a",
            vec![Passo {
                ferramenta: "t_baixo".into(),
                argumentos: json!({ "etiqueta": "  a  ", "nivel": "20%" }),
            }],
        );
        let id = loja.salvar(e, &registro(), AGORA).unwrap();
        assert_eq!(
            loja.achar(&id).unwrap().passos[0].argumentos,
            json!({ "etiqueta": "a", "nivel": 20 })
        );
    }

    #[test]
    fn names_are_unique_ignoring_accents_and_case_and_there_is_a_limit() {
        let mut loja = Loja::default();
        loja.salvar(
            entrada("Preparação", vec![passo("t_baixo", "a")]),
            &registro(),
            AGORA,
        )
        .unwrap();
        assert!(loja
            .salvar(
                entrada("preparacao", vec![passo("t_baixo", "a")]),
                &registro(),
                AGORA
            )
            .is_err());
        assert_eq!(
            loja.achar_por_nome("PREPARACAO").map(|r| r.nome.as_str()),
            Some("Preparação")
        );
        for i in 1..MAX_ROTINAS {
            loja.salvar(
                entrada(&format!("r{i}"), vec![passo("t_baixo", "a")]),
                &registro(),
                AGORA + i as i64,
            )
            .unwrap();
        }
        assert!(loja
            .salvar(
                entrada("mais uma", vec![passo("t_baixo", "a")]),
                &registro(),
                AGORA + 99
            )
            .is_err());
    }

    #[test]
    fn a_routine_whose_tool_vanished_is_not_runnable() {
        let mut loja = Loja::default();
        let id = loja
            .salvar(
                entrada("a", vec![passo("t_baixo", "a")]),
                &registro(),
                AGORA,
            )
            .unwrap();
        let imp = loja.achar(&id).unwrap().impressao();
        loja.aprovar(&id, &imp, &registro(), AGORA).unwrap();
        let mut sem = registro();
        sem.disable("t_baixo");
        assert!(loja
            .pode_rodar(&id, &sem)
            .unwrap_err()
            .contains("desconhecida"));
    }

    #[test]
    fn the_file_keeps_only_what_is_needed() {
        let dir = std::env::temp_dir().join(format!("lumen-rotinas-modelo-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut loja = Loja::default();
        let id = loja
            .salvar(
                entrada("a", vec![passo("t_baixo", "a")]),
                &registro(),
                AGORA,
            )
            .unwrap();
        let imp = loja.achar(&id).unwrap().impressao();
        loja.aprovar(&id, &imp, &registro(), AGORA).unwrap();
        assert!(gravar(&dir, &loja));
        assert_eq!(carregar(&dir), loja);
        assert!(carregar(&dir.join("nada")).rotinas.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_end_date_is_inclusive_and_days_roll_over() {
        assert_eq!(dia_seguinte("2026-12-31").as_deref(), Some("2027-01-01"));
        assert_eq!(dia_seguinte("2028-02-28").as_deref(), Some("2028-02-29"));
        assert!(dia_seguinte("sexta").is_none());
        let mut loja = Loja::default();
        let hoje = dia_de(AGORA);
        let e = Entrada {
            horario: Some(Horario {
                hora: 8,
                minuto: 0,
                ate: Some(hoje),
                ..Horario::default()
            }),
            ..entrada("a", vec![passo("t_baixo", "a")])
        };
        assert!(loja.salvar(e, &registro(), AGORA).is_ok());
    }

    #[test]
    fn weekdays_and_once_change_the_fingerprint_and_are_validated() {
        assert_eq!(dia_da_semana("2026-12-07"), Some(0)); // segunda
        assert_eq!(dia_da_semana("2026-12-13"), Some(6)); // domingo
        let base = Horario {
            hora: 8,
            minuto: 0,
            ..Horario::default()
        };
        let passos = vec![passo("t_baixo", "a")];
        let diario = impressao_de("a", &passos, &Some(base.clone()), &None);
        let semana = Horario {
            dias: vec![0, 2],
            ..base.clone()
        };
        assert_ne!(diario, impressao_de("a", &passos, &Some(semana), &None));
        let uma = Horario {
            em: Some("2026-12-30".into()),
            ..base.clone()
        };
        assert_ne!(diario, impressao_de("a", &passos, &Some(uma), &None));
        let hoje = dia_de(AGORA);
        let ok = |h: Horario| validar("a", &passos, &Some(h), &None, &registro(), Some(&hoje));
        assert!(ok(Horario {
            dias: vec![0, 4],
            ..base.clone()
        })
        .is_ok());
        assert!(ok(Horario {
            dias: vec![7],
            ..base.clone()
        })
        .is_err());
        assert!(ok(Horario {
            dias: vec![1, 1],
            ..base.clone()
        })
        .is_err());
        assert!(ok(Horario {
            em: Some("2000-01-01".into()),
            ..base.clone()
        })
        .is_err());
        assert!(ok(Horario {
            em: Some(hoje.clone()),
            dias: vec![1],
            ..base
        })
        .is_err());
    }

    #[test]
    fn interactive_chat_and_card_tools_are_rejected_in_routines() {
        let reg = ToolRegistry::with_default_tools();
        for tool_id in [
            ASK_TOOL_ID,
            PROPOR_TOOL_ID,
            crate::mochi::previa::ID,
            crate::whatsapp::aprovar::TOOL_ID,
        ] {
            assert!(!pode_ser_passo_de_rotina(tool_id), "{tool_id}");
            let err = validar(
                "Teste",
                &[Passo {
                    ferramenta: tool_id.into(),
                    argumentos: json!({}),
                }],
                &None,
                &None,
                &reg,
                None,
            )
            .unwrap_err();
            assert!(
                err.contains("não pode ser passo de rotina"),
                "{tool_id}: {err}"
            );
        }
    }

    #[test]
    fn eligible_assistant_tools_are_accepted_in_routines() {
        let reg = ToolRegistry::with_default_tools();
        let casos = [
            (
                crate::tasks::ferramentas::BUSCAR_ID,
                json!({ "quando": "atrasadas" }),
                CategoriaRotina::Tarefas,
            ),
            (
                crate::tasks::ferramentas::PROPOR_ID,
                json!({ "itens": [{ "title": "Revisar proposta" }] }),
                CategoriaRotina::Tarefas,
            ),
            (
                crate::tasks::ferramentas::CONCLUIR_ID,
                json!({ "id": "tarefa-1" }),
                CategoriaRotina::Tarefas,
            ),
            (
                crate::orbit::TOOL_CREATE,
                json!({ "token": "tok-1", "clientId": "cli-1", "action": "Enviar documento" }),
                CategoriaRotina::Orbit,
            ),
            (
                crate::orbit::TOOL_COMPLETE,
                json!({ "card": "orb-1", "token": "tok-1" }),
                CategoriaRotina::Orbit,
            ),
            (
                crate::orbit::TOOL_RESCHEDULE,
                json!({ "card": "orb-1", "token": "tok-1" }),
                CategoriaRotina::Orbit,
            ),
            (
                crate::web::leitura::ID,
                json!({ "url": "https://status.example.com" }),
                CategoriaRotina::Web,
            ),
            (
                crate::web::acao::ID,
                json!({
                    "url": "https://status.example.com",
                    "passos": [{ "acao": "clicar", "elemento": { "nome": "Atualizar" } }]
                }),
                CategoriaRotina::Web,
            ),
            (
                crate::computer_use::leitura::ID,
                json!({ "acao": "janelas" }),
                CategoriaRotina::Tela,
            ),
            (
                crate::computer_use::acao::ID,
                json!({
                    "app": "notepad",
                    "passos": [{ "acao": "clicar", "elemento": { "nome": "OK" } }]
                }),
                CategoriaRotina::Tela,
            ),
            (
                crate::delegar::ID,
                json!({ "projeto": "demo", "pedido": "Rodar testes" }),
                CategoriaRotina::Delegacao,
            ),
        ];

        for (tool_id, args, cat) in casos {
            assert_eq!(categoria_na_rotina(tool_id), Some(cat), "{tool_id}");
            assert!(pode_ser_passo_de_rotina(tool_id), "{tool_id}");
            validar(
                "Rotina assistente",
                &[Passo {
                    ferramenta: tool_id.into(),
                    argumentos: args,
                }],
                &None,
                &None,
                &reg,
                None,
            )
            .unwrap_or_else(|e| panic!("{tool_id} deveria ser aceita: {e}"));
        }
    }

    #[test]
    fn high_risk_tools_are_rejected_on_unattended_triggers_but_allowed_manually() {
        let reg = ToolRegistry::with_default_tools();
        let high_steps = [
            Passo {
                ferramenta: crate::web::acao::ID_ENVIO.into(),
                argumentos: json!({
                    "url": "https://status.example.com",
                    "formulario": "Contato",
                    "campos": [],
                    "enviar": { "nome": "Enviar" }
                }),
            },
            Passo {
                ferramenta: crate::web::download::ID.into(),
                argumentos: json!({
                    "url": "https://status.example.com",
                    "link": { "nome": "Relatorio" },
                    "arquivo": "relatorio.pdf"
                }),
            },
            Passo {
                ferramenta: "desligar".into(),
                argumentos: json!({}),
            },
        ];
        let horario = Some(Horario {
            hora: 8,
            minuto: 30,
            ..Horario::default()
        });
        let vigia = Some("ci".to_string());

        for passo_alto in high_steps {
            // Manual (sem horário nem vigia): permitido na validação (risco alto ainda exige clique ao vivo).
            validar(
                "Manual alto",
                std::slice::from_ref(&passo_alto),
                &None,
                &None,
                &reg,
                None,
            )
            .unwrap_or_else(|e| {
                panic!(
                    "{} deveria ser aceita manualmente: {e}",
                    passo_alto.ferramenta
                )
            });

            // Com horário: recusado.
            let err_horario = validar(
                "Agendada alta",
                std::slice::from_ref(&passo_alto),
                &horario,
                &None,
                &reg,
                None,
            )
            .unwrap_err();
            assert!(
                err_horario.contains("risco alto"),
                "{}: {err_horario}",
                passo_alto.ferramenta
            );

            // Com vigia: recusado.
            let err_vigia = validar(
                "Vigia alta",
                std::slice::from_ref(&passo_alto),
                &None,
                &vigia,
                &reg,
                None,
            )
            .unwrap_err();
            assert!(
                err_vigia.contains("risco alto"),
                "{}: {err_vigia}",
                passo_alto.ferramenta
            );
        }

        // Também impede `t_alto` no registro de testes com gatilho automático.
        let reg_teste = registro();
        let err = validar(
            "Alta teste",
            &[passo("t_alto", "a")],
            &horario,
            &None,
            &reg_teste,
            None,
        )
        .unwrap_err();
        assert!(err.contains("risco alto"), "{err}");
    }

    #[test]
    fn ultima_execucao_deserializes_legacy_json_without_erro_categoria() {
        let legacy = r#"{"emMs":1796000000000,"fim":"falhou","passo":2}"#;
        let parsed: UltimaExecucao = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.em_ms, 1_796_000_000_000);
        assert_eq!(parsed.fim, "falhou");
        assert_eq!(parsed.passo, Some(2));
        assert_eq!(parsed.erro_categoria, None);

        let serialized_none = serde_json::to_string(&parsed).unwrap();
        assert!(
            !serialized_none.contains("erroCategoria"),
            "{serialized_none}"
        );

        let with_cat = UltimaExecucao {
            em_ms: 1_796_000_000_000,
            fim: "falhou".into(),
            passo: Some(1),
            erro_categoria: Some("permissao_negada".into()),
        };
        let serialized = serde_json::to_string(&with_cat).unwrap();
        assert!(
            serialized.contains("\"erroCategoria\":\"permissao_negada\""),
            "{serialized}"
        );
        let roundtrip: UltimaExecucao = serde_json::from_str(&serialized).unwrap();
        assert_eq!(roundtrip, with_cat);
    }

    #[test]
    fn checkpoint_pendente_does_not_change_fingerprint_and_clears_on_edit_or_delete() {
        let reg = registro();
        let mut loja = Loja::default();
        let id = loja
            .salvar(
                entrada(
                    "Manhã",
                    vec![
                        passo("t_baixo", "cp-1"),
                        passo("t_medio", "cp-2"),
                        passo("t_baixo", "cp-3"),
                    ],
                ),
                &reg,
                AGORA,
            )
            .unwrap();
        let imp = loja.achar(&id).unwrap().impressao();
        loja.aprovar(&id, &imp, &reg, AGORA).unwrap();

        let cp = CheckpointPendente {
            origem: crate::prepared_actions::ActionSource::ScheduledCheck,
            escopo_gatilho: dia_de(AGORA),
            dia: dia_de(AGORA),
            impressao_aprovada: imp.clone(),
            indice: 1,
            ferramenta: "t_medio".into(),
            argumentos: json!({ "etiqueta": "cp-2" }),
            risco: RiskLevel::Medium,
            resumo_simulacao: "Ação de teste".into(),
            resumos_anteriores: vec!["tarefas_buscar: 1 tarefa(s).".into()],
            criado_em_ms: AGORA,
            expira_em_ms: AGORA + crate::prepared_actions::DRAFT_TTL_MS,
        };

        loja.achar_mut(&id).unwrap().pendente = Some(cp.clone());
        // `pendente` não entra em `impressao()`.
        assert_eq!(loja.achar(&id).unwrap().impressao(), imp);
        assert!(loja.achar(&id).unwrap().aprovada());
        assert_eq!(
            loja.achar(&id).unwrap().checkpoint_ativo(AGORA + 1000),
            Some(&cp)
        );
        // Expirado após 24h deixa de estar ativo.
        assert_eq!(
            loja.achar(&id)
                .unwrap()
                .checkpoint_ativo(AGORA + crate::prepared_actions::DRAFT_TTL_MS),
            None
        );

        // Round-trip em `rotinas.json`.
        let dir = std::env::temp_dir().join(format!("lumen-rotinas-cp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(gravar(&dir, &loja));
        let recarregada = carregar(&dir);
        // Os resumos de leitura não vão ao disco: voltam vazios depois de reabrir.
        assert_eq!(
            recarregada.achar(&id).unwrap().pendente,
            Some(CheckpointPendente {
                resumos_anteriores: Vec::new(),
                ..cp.clone()
            })
        );
        let _ = std::fs::remove_dir_all(&dir);

        // Editar qualquer campo limpa `pendente` e invalida aprovação.
        let mut editada = loja.clone();
        editada
            .salvar(
                Entrada {
                    id: Some(id.clone()),
                    ..entrada(
                        "Manhã editada",
                        vec![
                            passo("t_baixo", "cp-1"),
                            passo("t_medio", "cp-2"),
                            passo("t_baixo", "cp-3"),
                        ],
                    )
                },
                &reg,
                AGORA + 2000,
            )
            .unwrap();
        assert_eq!(editada.achar(&id).unwrap().pendente, None);
        assert!(!editada.achar(&id).unwrap().aprovada());

        // Apagar remove rotina e checkpoint.
        assert!(loja.apagar(&id));
        assert!(loja.achar(&id).is_none());
    }

    #[test]
    fn checkpoint_nao_grava_resumos_de_leitura_em_disco() {
        let cp = CheckpointPendente {
            origem: crate::prepared_actions::ActionSource::ScheduledCheck,
            escopo_gatilho: dia_de(AGORA),
            dia: dia_de(AGORA),
            impressao_aprovada: "fp-sintetico".into(),
            indice: 1,
            ferramenta: "t_medio".into(),
            argumentos: json!({ "etiqueta": "cp-2" }),
            risco: RiskLevel::Medium,
            resumo_simulacao: "Ação de teste".into(),
            resumos_anteriores: vec!["tarefas_buscar: 1 tarefa(s) (Titulo Sintetico).".into()],
            criado_em_ms: AGORA,
            expira_em_ms: AGORA + crate::prepared_actions::DRAFT_TTL_MS,
        };
        let json = serde_json::to_string(&cp).unwrap();
        assert!(!json.contains("Titulo Sintetico"), "{json}");
        assert!(!json.contains("resumosAnteriores"), "{json}");
        let volta: CheckpointPendente = serde_json::from_str(&json).unwrap();
        assert!(volta.resumos_anteriores.is_empty());
        assert_eq!(volta.resumo_simulacao, "Ação de teste");
    }

    #[test]
    fn rotinas_json_sem_pendente_abre_na_versao_nova() {
        // Formato que a main grava hoje: nenhum campo `pendente`.
        let json = r#"{"rotinas":[{"id":"rt-1","nome":"Manhã","passos":[{"ferramenta":"t_baixo","argumentos":{}}],"horario":null,"vigia":null,"aprovacao":null,"ultimoDia":null,"ultima":null}]}"#;
        let loja: Loja = serde_json::from_str(json).expect("abre sem erro");
        assert_eq!(loja.rotinas.len(), 1);
        assert!(loja.rotinas[0].pendente.is_none());
        assert!(loja.rotinas[0].checkpoint_ativo(AGORA).is_none());
    }

    #[test]
    fn email_preparar_rascunho_e_elegivel_em_rotina_agendada() {
        let reg = ToolRegistry::with_default_tools();
        assert_eq!(
            categoria_na_rotina(crate::mail::rascunho_tool::TOOL_ID),
            Some(CategoriaRotina::EmailRascunho)
        );
        assert!(pode_ser_passo_de_rotina(
            crate::mail::rascunho_tool::TOOL_ID
        ));
        let passo = Passo {
            ferramenta: crate::mail::rascunho_tool::TOOL_ID.to_string(),
            argumentos: json!({
                "thread_id": "em-0123456789abcdef",
                "msg_id": "em-fedcba9876543210",
            }),
        };
        let horario = Some(Horario {
            hora: 9,
            minuto: 0,
            ate: None,
            dias: vec![0],
            em: None,
        });
        let reparados = validar(
            "Rascunho semanal",
            std::slice::from_ref(&passo),
            &horario,
            &None,
            &reg,
            None,
        )
        .expect("email_preparar_rascunho deve passar na validação com horário semanal");
        assert_eq!(reparados.len(), 1);
    }

    #[test]
    fn rotinas_json_com_perdida_abre_sem_erro_e_sem_aprovada_em_antiga() {
        // Arquivo gravado pela versão nova (com "perdida" e a hora da aprovação) e lido pela anterior
        // (sem `aprovadaEmMs`): nenhum dos dois pode quebrar a leitura.
        let nova = r#"{"rotinas":[{"id":"rt-1","nome":"Manhã","passos":[{"ferramenta":"t_baixo","argumentos":{}}],"horario":{"hora":8,"minuto":0,"dias":[],"ate":null,"em":null},"vigia":null,"aprovacao":null,"aprovadaEmMs":1796000000000,"ultimoDia":null,"ultima":{"emMs":1796000000000,"fim":"perdida","passo":null,"erroCategoria":null}}]}"#;
        let l: Loja = serde_json::from_str(nova).expect("perdida lê sem erro");
        assert_eq!(l.rotinas[0].ultima.as_ref().unwrap().fim, "perdida");
        assert_eq!(l.rotinas[0].aprovada_em_ms, Some(1_796_000_000_000));

        let antiga = r#"{"rotinas":[{"id":"rt-2","nome":"Tarde","passos":[{"ferramenta":"t_baixo","argumentos":{}}],"horario":null,"vigia":null,"aprovacao":null,"ultimoDia":null,"ultima":null}]}"#;
        let a: Loja = serde_json::from_str(antiga).expect("sem aprovadaEmMs lê sem erro");
        assert_eq!(a.rotinas[0].aprovada_em_ms, None);
        // Não grava o campo vazio: o arquivo continua como antes.
        assert!(!serde_json::to_string(&a).unwrap().contains("aprovadaEmMs"));
    }

    fn guardados(dir: &std::path::Path, prefixo: &str) -> Vec<String> {
        std::fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with(prefixo))
            .collect()
    }

    #[test]
    fn json_invalido_fica_guardado_e_a_gravacao_seguinte_nao_o_apaga() {
        let dir =
            std::env::temp_dir().join(format!("lumen-rotinas-ilegivel-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("rotinas.json"), b"{ quebrado").unwrap();

        assert!(carregar(&dir).rotinas.is_empty());
        assert!(!dir.join("rotinas.json").exists());
        let achados = guardados(&dir, "rotinas.json.ilegivel-");
        assert_eq!(achados.len(), 1);
        assert_eq!(std::fs::read(dir.join(&achados[0])).unwrap(), b"{ quebrado");

        // Gravar a partir de vazio não pode apagar o conteúdo original.
        assert!(gravar(&dir, &Loja::default()));
        assert_eq!(std::fs::read(dir.join(&achados[0])).unwrap(), b"{ quebrado");

        // Arquivo ausente não cria nada.
        let sem_pasta = dir.join("sem-pasta");
        assert!(carregar(&sem_pasta).rotinas.is_empty());
        assert!(!sem_pasta.exists());
        assert_eq!(guardados(&dir, "rotinas.json.ilegivel-").len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn routine_pre_auth_binds_to_approved_impressao_and_invalidates_on_any_edit() {
        let mut r = Rotina {
            id: "rt-preauth".into(),
            nome: "Diária".into(),
            passos: vec![
                Passo {
                    ferramenta: "t_baixo".into(),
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
                ..Horario::default()
            }),
            vigia: None,
            aprovacao: None,
            aprovada_em_ms: None,
            ultimo_dia: None,
            ultima: None,
            pendente: None,
        };

        // Sem aprovação: nenhuma pré-autorização é emitida.
        assert!(r.pre_auth_para_passo(1).is_none());

        // Aprovada: emite RoutinePreAuth escopado ao passo exato e à impressão SHA-256.
        let imp = r.impressao();
        r.aprovacao = Some(imp.clone());
        let grant = r.pre_auth_para_passo(1).expect("grant válido");
        assert_eq!(grant.routine_id(), "rt-preauth");
        assert_eq!(grant.approved_impressao(), imp);
        assert_eq!(grant.step_index(), 1);
        assert_eq!(grant.tool_id(), "t_medio");
        assert!(grant.matches_tool("t_medio"));
        assert!(!grant.matches_tool("t_baixo"));
        assert!(r.pre_auth_para_passo(99).is_none());

        // Qualquer edição (nome, passo, argumento, horário ou vigia) muda impressao() e invalida.
        let mut edit_nome = r.clone();
        edit_nome.nome = "Diária editada".into();
        assert!(edit_nome.pre_auth_para_passo(1).is_none());

        let mut edit_arg = r.clone();
        edit_arg.passos[1].argumentos = json!({ "etiqueta": "p2-mod" });
        assert!(edit_arg.pre_auth_para_passo(1).is_none());

        let mut edit_passo = r.clone();
        edit_passo.passos.push(Passo {
            ferramenta: "t_baixo".into(),
            argumentos: json!({ "etiqueta": "p3" }),
        });
        assert!(edit_passo.pre_auth_para_passo(1).is_none());

        let mut edit_horario = r.clone();
        edit_horario.horario = Some(Horario {
            hora: 10,
            minuto: 30,
            ..Horario::default()
        });
        assert!(edit_horario.pre_auth_para_passo(1).is_none());

        let mut edit_vigia = r.clone();
        edit_vigia.vigia = Some("ci".into());
        assert!(edit_vigia.pre_auth_para_passo(1).is_none());
    }
}
