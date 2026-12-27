// J11.4: a sessão aberta pelo `delegar_codigo` vira um cartão `sessao` no kanban do Hub e o fim dela
// (o `SessionEnd` do hook que já existe) leva o cartão para "Feito".
//
// O cartão guarda só o agente, o nome do projeto e a pasta (para o vínculo). O texto do pedido nunca
// chega aqui nem ao disco. Nada é enviado a ninguém e o log não recebe nada.
//
// O vínculo entre a sessão aberta e o `session_id` do hook é conservador, porque o `launch_session`
// não conhece o id (o terminal abre sozinho). Um cartão ainda sem sessão só é ligado ao `SessionStart`
// (começo de sessão nova, nunca a continuação de uma sessão que já corria) do mesmo agente, na mesma
// pasta, dentro de 10 minutos da abertura, e só quando for o único candidato. Com dois candidatos, ou
// nenhum, não liga: o cartão fica em "Em andamento" até o dono movê-lo. Um fim só move o cartão
// ligado àquele `session_id`; sem vínculo, nunca move outro cartão. `/clear` e retomada (`reason`
// "clear" e "resume") não encerram: a sessão do dono continua. O que falta ao teste real: uma sessão
// aberta à mão na mesma pasta e no mesmo agente dentro da janela ainda pode ser confundida com a
// delegada.
//
// J11.7, Antigravity: o hook dele não manda `SessionStart` nem `SessionEnd`. Por isso o cartão liga
// no primeiro `UserPromptSubmit` (o `PreInvocation` do Antigravity) do mesmo agente, na mesma pasta,
// dentro da janela, com o mesmo critério de candidato único; o próprio pedido delegado é esse primeiro
// envio. O fim é o fim de rodada: `Stop` (sucesso), `StopFailure` e `Interrupt` levam para Feito. Um
// evento repetido ou atrasado (`uso_agentes/antigravity.rs` diz que a rodada já acabou) não mexe em
// nada, e `StopPending` (trabalho em segundo plano) e `StopInconclusive` não encerram. O que falta ao
// teste real: confirmar que `workspacePaths` do Antigravity traz a pasta da abertura, e que uma conversa
// já aberta na mesma pasta não manda o primeiro pedido dentro da janela.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{Emitter, WebviewWindow};

use crate::delegar::{mesma_pasta, sem_barra_final};
use crate::whatsapp::kanban::{Card, CardKind, CardStatus, Column, MoveError};

/// O nome que o hook manda para o Antigravity (`coucou_agent`) e que o cartão guarda.
const AGENTE_ANTIGRAVITY: &str = "antigravity";

/// A janela entre abrir o terminal e o `SessionStart` chegar ao app.
const JANELA_MS: i64 = 10 * 60 * 1000;
/// Cartões guardados (os mais novos); o resto sai.
const MAX_CARTOES: usize = 20;
/// Um cartão com mais de 7 dias sai do quadro.
const VALIDADE_MS: i64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sessao {
    /// `sessao-` + hash curto; estável para o cartão.
    pub id: String,
    /// "claude", "codex" ou "antigravity".
    pub agente: String,
    pub projeto: String,
    pub pasta: String,
    pub aberta_em: i64,
    /// O `session_id` do hook, depois do vínculo.
    pub sessao: Option<String>,
    /// "afazer" (em andamento), "feito" ou "nao" (o dono dispensou).
    pub coluna: String,
    pub fim: Option<i64>,
    #[serde(default)]
    pub so_planejar: bool,
    /// Vínculo opcional com a tarefa técnica do Mission Control (MC05).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
}

pub const PREFIXO: &str = "sessao-";

pub fn is_sessao_id(id: &str) -> bool {
    id.starts_with(PREFIXO)
}

fn id_de(agente: &str, pasta: &str, aberta_em: i64) -> String {
    let texto = format!("{agente}|{pasta}|{aberta_em}");
    let digest = ring::digest::digest(&ring::digest::SHA256, texto.as_bytes());
    let hex: String = digest.as_ref()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("{PREFIXO}{hex}")
}

#[derive(Default)]
pub struct Quadro {
    pub itens: Vec<Sessao>,
}

/// Resultado de `observar_detalhe`: avisa quando um cartão mudou e se uma sessão encerrou.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EventoObservado {
    pub mudou: bool,
    pub encerrada: Option<SessaoEncerrada>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessaoEncerrada {
    pub card_id: String,
    pub task_id: Option<String>,
}

impl Quadro {
    /// Um cartão novo em "Em andamento". Devolve o id.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn abrir(
        &mut self,
        agente: &str,
        projeto: &str,
        pasta: &str,
        so_planejar: bool,
        agora: i64,
    ) -> String {
        self.abrir_com_task(agente, projeto, pasta, so_planejar, None, agora)
    }

    /// Um cartão novo em "Em andamento", opcionalmente ligado a um `task_id` do Mission Control.
    pub fn abrir_com_task(
        &mut self,
        agente: &str,
        projeto: &str,
        pasta: &str,
        so_planejar: bool,
        task_id: Option<String>,
        agora: i64,
    ) -> String {
        let pasta = sem_barra_final(pasta);
        let id = id_de(agente, &pasta, agora);
        self.itens.retain(|s| s.id != id);
        self.itens.push(Sessao {
            id: id.clone(),
            agente: agente.into(),
            projeto: projeto.into(),
            pasta,
            aberta_em: agora,
            sessao: None,
            coluna: "afazer".into(),
            fim: None,
            so_planejar,
            task_id: task_id.and_then(|t| {
                let s = t.trim();
                (!s.is_empty()).then(|| s.to_string())
            }),
        });
        self.podar(agora);
        id
    }

    fn podar(&mut self, agora: i64) {
        self.itens
            .retain(|s| agora.saturating_sub(s.aberta_em) <= VALIDADE_MS);
        let excesso = self.itens.len().saturating_sub(MAX_CARTOES);
        self.itens.drain(..excesso);
    }

    /// Lê um evento do hook. Devolve `true` quando algum cartão mudou.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn observar(
        &mut self,
        evento: &str,
        sessao: &str,
        agente: &str,
        cwd: &str,
        motivo: &str,
        agora: i64,
    ) -> bool {
        self.observar_detalhe(evento, sessao, agente, cwd, motivo, agora)
            .mudou
    }

    /// Lê um evento do hook e informa quando uma sessão vinculada encerrou (MC06).
    pub fn observar_detalhe(
        &mut self,
        evento: &str,
        sessao: &str,
        agente: &str,
        cwd: &str,
        motivo: &str,
        agora: i64,
    ) -> EventoObservado {
        if sessao.is_empty() || sessao.len() > 128 {
            return EventoObservado::default();
        }
        match evento {
            "SessionStart" => EventoObservado {
                mudou: self.ligar(sessao, agente, cwd, agora),
                encerrada: None,
            },
            // J11.7: o Antigravity não manda `SessionStart`; o primeiro pedido da conversa faz esse papel.
            "UserPromptSubmit" if agente == AGENTE_ANTIGRAVITY => EventoObservado {
                mudou: self.ligar(sessao, agente, cwd, agora),
                encerrada: None,
            },
            "SessionEnd" => {
                if matches!(motivo, "clear" | "resume") {
                    return EventoObservado::default();
                }
                match self.encerrar(sessao, agora) {
                    Some(enc) => EventoObservado {
                        mudou: true,
                        encerrada: Some(enc),
                    },
                    None => EventoObservado::default(),
                }
            }
            // J11.7: o fim de rodada do Antigravity. `StopPending` e `StopInconclusive` não caem aqui.
            "Stop" | "StopFailure" | "Interrupt" if agente == AGENTE_ANTIGRAVITY => {
                match self.encerrar(sessao, agora) {
                    Some(enc) => EventoObservado {
                        mudou: true,
                        encerrada: Some(enc),
                    },
                    None => EventoObservado::default(),
                }
            }
            _ => EventoObservado::default(),
        }
    }

    /// Encerra o cartão ligado àquela sessão, se ainda estiver em "Em andamento".
    /// Sessão SEM `task_id`: comportamento atual intacto (`feito`).
    /// Sessão COM `task_id` técnico (MC06): vai para `revisao`, nunca para `feito`.
    fn encerrar(&mut self, sessao: &str, agora: i64) -> Option<SessaoEncerrada> {
        let item = self
            .itens
            .iter_mut()
            .find(|s| s.sessao.as_deref() == Some(sessao))?;
        if item.coluna != "afazer" {
            return None;
        }
        item.coluna = if item.task_id.is_some() {
            "revisao".into()
        } else {
            "feito".into()
        };
        item.fim = Some(agora);
        Some(SessaoEncerrada {
            card_id: item.id.clone(),
            task_id: item.task_id.clone(),
        })
    }

    fn ligar(&mut self, sessao: &str, agente: &str, cwd: &str, agora: i64) -> bool {
        if cwd.is_empty()
            || self
                .itens
                .iter()
                .any(|s| s.sessao.as_deref() == Some(sessao))
        {
            return false;
        }
        let cwd = sem_barra_final(cwd);
        let candidatos: Vec<usize> = self
            .itens
            .iter()
            .enumerate()
            .filter(|(_, s)| {
                s.sessao.is_none()
                    && s.coluna == "afazer"
                    && s.agente == agente
                    && mesma_pasta(&s.pasta, &cwd)
                    && agora >= s.aberta_em
                    && agora - s.aberta_em <= JANELA_MS
            })
            .map(|(i, _)| i)
            .collect();
        match candidatos.as_slice() {
            [i] => {
                self.itens[*i].sessao = Some(sessao.into());
                true
            }
            _ => false,
        }
    }

    /// Conta sessões ativas (colunas abertas) válidas em `agora`, sem mutar o estado nem gravar.
    pub fn count_open_at(&self, agora: i64) -> usize {
        let valid: Vec<&Sessao> = self
            .itens
            .iter()
            .filter(|s| agora.saturating_sub(s.aberta_em) <= VALIDADE_MS)
            .collect();
        let start = valid.len().saturating_sub(MAX_CARTOES);
        valid[start..]
            .iter()
            .filter(|s| {
                Column::from_slug(&s.coluna)
                    .unwrap_or(Column::ToDo)
                    .is_open()
            })
            .count()
    }

    /// Os cartões do quadro. O token de uso único de cada um é mantido até ser usado.
    pub fn cartoes(&self, tokens: &mut HashMap<String, String>) -> Vec<Card> {
        self.itens
            .iter()
            .map(|s| {
                let token = tokens
                    .entry(s.id.clone())
                    .or_insert_with(|| crate::action_cards::random_hex(16).unwrap_or_default())
                    .clone();
                let sufixo = if s.coluna == "revisao" {
                    " · Revisão"
                } else if s.so_planejar {
                    " · Só planejar"
                } else {
                    ""
                };
                Card {
                    id: s.id.clone(),
                    kind: CardKind::Session,
                    column: Column::from_slug(&s.coluna).unwrap_or(Column::ToDo),
                    title: format!("{} · {}{sufixo}", rotulo_do_agente(&s.agente), s.projeto),
                    group: false,
                    summary: None,
                    summary_parts: Vec::new(),
                    sources: Vec::new(),
                    draft: None,
                    draft_expires_at: None,
                    receipt: None,
                    last_ts: s.fim.unwrap_or(s.aberta_em),
                    status: CardStatus::Ready,
                    move_token: token,
                    mail: None,
                }
            })
            .collect()
    }

    /// O dono move o cartão (ex.: dispensa uma sessão sem fim detectado).
    pub fn mover(
        &mut self,
        tokens: &mut HashMap<String, String>,
        id: &str,
        token: &str,
        para: Column,
        agora: i64,
    ) -> Result<(), MoveError> {
        let i = self
            .itens
            .iter()
            .position(|s| s.id == id)
            .ok_or(MoveError::NotFound)?;
        crate::whatsapp::kanban::take_token(tokens, id, token)?;
        let item = &mut self.itens[i];
        if Column::from_slug(&item.coluna) == Some(para) {
            return Err(MoveError::SameColumn);
        }
        item.coluna = para.slug().into();
        item.fim = (para == Column::Done).then_some(agora);
        Ok(())
    }

    /// Encerra o cartão pelo seu id (ex.: `encerrar_sessao_agente` via MCP), se ainda em andamento.
    pub fn encerrar_por_id(&mut self, id: &str, agora: i64) -> Option<SessaoEncerrada> {
        let item = self.itens.iter_mut().find(|s| s.id == id)?;
        if item.coluna != "afazer" {
            return None;
        }
        item.coluna = if item.task_id.is_some() {
            "revisao".into()
        } else {
            "feito".into()
        };
        item.fim = Some(agora);
        Some(SessaoEncerrada {
            card_id: item.id.clone(),
            task_id: item.task_id.clone(),
        })
    }

    /// Devolve `(sessao, pasta)` para retomar um cartão de sessão, quando há vínculo ou pasta.
    pub fn destino_sessao(&self, id: &str) -> Option<(Option<String>, Option<String>)> {
        let item = self.itens.iter().find(|s| s.id == id)?;
        let sessao = item.sessao.clone().filter(|s| !s.trim().is_empty());
        let pasta = (!item.pasta.trim().is_empty()).then(|| item.pasta.clone());
        if sessao.is_none() && pasta.is_none() {
            return None;
        }
        Some((sessao, pasta))
    }
}

// ── Estado do app ─────────────────────────────────────────────────────────────

static ESTADO: Mutex<Option<Quadro>> = Mutex::new(None);

fn arquivo() -> PathBuf {
    crate::settings::local_dir().join("delegar-sessoes.json")
}

fn carregar(path: &Path) -> Quadro {
    let itens: Vec<Sessao> = std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    Quadro { itens }
}

fn salvar(path: &Path, q: &Quadro) {
    if let Some(dir) = path.parent() {
        if crate::platform::ensure_private_dir(dir).is_err() {
            return;
        }
    }
    if let Ok(bytes) = serde_json::to_vec(&q.itens) {
        let _ = crate::tasks::store::write_atomic(path, &bytes);
    }
}

fn com_estado<T>(f: impl FnOnce(&mut Quadro) -> T) -> T {
    let mut guard = ESTADO.lock().unwrap_or_else(PoisonError::into_inner);
    f(guard.get_or_insert_with(|| carregar(&arquivo())))
}

fn agora() -> i64 {
    crate::whatsapp::gateway::now_ms()
}

/// Avisa o Hub e a Ilha para refazer o quadro (o mesmo evento que o quadro já escuta).
fn avisar_hub() {
    if let Some(app) = crate::delegar::app() {
        let _ = app.emit_to(crate::HUB_LABEL, "whatsapp-pessoal", ());
        let _ = app.emit_to(crate::island::WINDOW_LABEL, "whatsapp-pessoal", ());
    }
}

/// A ferramenta abriu a sessão: nasce o cartão em "Em andamento".
pub fn abrir(agente: &str, projeto: &str, pasta: &str, so_planejar: bool) {
    let _ = abrir_com_task(agente, projeto, pasta, so_planejar, None);
}

/// Abre um cartão de sessão em "Em andamento", opcionalmente vinculado a uma tarefa técnica (MC05).
pub fn abrir_com_task(
    agente: &str,
    projeto: &str,
    pasta: &str,
    so_planejar: bool,
    task_id: Option<&str>,
) -> String {
    let id = com_estado(|q| {
        let id = q.abrir_com_task(
            agente,
            projeto,
            pasta,
            so_planejar,
            task_id.map(str::to_string),
            agora(),
        );
        salvar(&arquivo(), q);
        id
    });
    avisar_hub();
    id
}

/// O agente que o hook diz ser: sem `coucou_agent` (ou o do app Claude) é o Claude Code.
fn agente_do_hook(payload: &Value) -> &str {
    match payload.get("coucou_agent").and_then(Value::as_str) {
        None | Some("") | Some("claude") | Some("claude-desktop") => "claude",
        Some(outro) => outro,
    }
}

/// O que mostrar no título do cartão para o agente guardado.
fn rotulo_do_agente(agente: &str) -> &'static str {
    match agente {
        "codex" => "Codex",
        AGENTE_ANTIGRAVITY => "Antigravity",
        _ => "Claude Code",
    }
}

/// Os eventos que podem mexer no quadro. Uma reentrega ou um atraso de rodada já encerrada
/// (`repetida`, vindo do controle de rodadas do Antigravity) não mexe em nada.
pub fn relevante(evento: &str, repetida: bool) -> bool {
    !repetida
        && matches!(
            evento,
            "SessionStart"
                | "SessionEnd"
                | "UserPromptSubmit"
                | "Stop"
                | "StopFailure"
                | "Interrupt"
        )
}

/// O `Stop` do Antigravity só fecha a rodada: a sessão pode seguir aberta e escrevendo.
fn fim_de_sessao_certo(evento: &str) -> bool {
    evento == "SessionEnd"
}

/// Chamada pelo relay do hook a cada evento, depois do controle de rodadas (`repetida` é a decisão
/// dele). Barata: sai logo quando não há cartão.
pub fn observe(payload: &Value, evento: &str, repetida: bool) {
    if !relevante(evento, repetida) {
        return;
    }
    let texto = |k: &str| payload.get(k).and_then(Value::as_str).unwrap_or_default();
    let ts = agora();
    let obs = com_estado(|q| {
        if q.itens.is_empty() {
            return EventoObservado::default();
        }
        let obs = q.observar_detalhe(
            evento,
            texto("session_id"),
            agente_do_hook(payload),
            texto("cwd"),
            texto("reason"),
            ts,
        );
        if obs.mudou {
            salvar(&arquivo(), q);
        }
        obs
    });
    if let Some(enc) = obs.encerrada {
        if let Some(task_id) = enc.task_id {
            let fim_certo = fim_de_sessao_certo(evento);
            crate::mc_quadro::store_global().registrar_fim_sessao(&task_id, fim_certo, ts);
            crate::mc_delegar::store_global().encerrar_por_sessao(
                &enc.card_id,
                &task_id,
                fim_certo,
                ts,
            );
        }
    }
    if obs.mudou {
        avisar_hub();
    }
}

/// Conta as sessões delegadas ativas (colunas abertas) para a barra lateral do Hub. Só leitura.
pub fn open_session_count() -> usize {
    com_estado(|q| q.count_open_at(agora()))
}

/// Os cartões de sessão para o quadro do Hub.
pub fn cartoes(tokens: &mut HashMap<String, String>) -> Vec<Card> {
    com_estado(|q| {
        let antes = q.itens.len();
        q.podar(agora());
        if q.itens.len() != antes {
            salvar(&arquivo(), q);
        }
        let cartoes = q.cartoes(tokens);
        let vivos: Vec<&str> = q.itens.iter().map(|s| s.id.as_str()).collect();
        tokens.retain(|id, _| !is_sessao_id(id) || vivos.contains(&id.as_str()));
        cartoes
    })
}

pub fn mover(
    tokens: &mut HashMap<String, String>,
    id: &str,
    token: &str,
    para: Column,
) -> Result<(), MoveError> {
    com_estado(|q| {
        let r = q.mover(tokens, id, token, para, agora());
        if r.is_ok() {
            salvar(&arquivo(), q);
        }
        r
    })
}

pub fn destino(id: &str) -> Option<(Option<String>, Option<String>)> {
    com_estado(|q| q.destino_sessao(id))
}

/// Encerra um cartão de sessão aberta pelo seu id e avisa o Hub/Ilha.
pub fn encerrar_cartao(id: &str, fim_certo: bool) -> bool {
    let ts = agora();
    let enc = com_estado(|q| {
        let enc = q.encerrar_por_id(id, ts);
        if enc.is_some() {
            salvar(&arquivo(), q);
        }
        enc
    });
    if let Some(enc) = enc {
        if let Some(task_id) = enc.task_id {
            crate::mc_quadro::store_global().registrar_fim_sessao(&task_id, fim_certo, ts);
            crate::mc_delegar::store_global().encerrar_por_sessao(
                &enc.card_id,
                &task_id,
                fim_certo,
                ts,
            );
        }
        avisar_hub();
        return true;
    }
    false
}

/// Retoma a janela do terminal ou abre a pasta vinculada a um cartão de sessão delegada.
#[tauri::command]
pub async fn kanban_open_session(window: WebviewWindow, id: String) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    if id.len() > 64 || !is_sessao_id(&id) {
        return Err("Sessão não encontrada no quadro.".into());
    }
    let Some((sessao, pasta)) = destino(&id) else {
        return Err("Não há terminal ou pasta vinculada para esta sessão.".into());
    };
    if crate::focus_or_open_session(sessao, pasta).await {
        Ok(())
    } else {
        Err("Não foi possível abrir o terminal ou a pasta desta sessão.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const T0: i64 = 1_000_000;
    const PASTA: &str = "C:\\sint\\site";

    fn com_cartao(agente: &str) -> (Quadro, String) {
        let mut q = Quadro::default();
        let id = q.abrir(agente, "site", PASTA, false, T0);
        (q, id)
    }

    fn coluna(q: &Quadro, id: &str) -> String {
        q.itens.iter().find(|s| s.id == id).unwrap().coluna.clone()
    }

    #[test]
    fn a_abertura_cria_o_cartao_em_andamento_com_agente_e_projeto_sem_o_pedido() {
        let (q, id) = com_cartao("codex");
        let cartoes = q.cartoes(&mut HashMap::new());
        assert_eq!(cartoes.len(), 1);
        assert_eq!(cartoes[0].id, id);
        assert_eq!(cartoes[0].kind, CardKind::Session);
        assert_eq!(cartoes[0].column, Column::ToDo);
        assert_eq!(cartoes[0].title, "Codex · site");
        assert!(cartoes[0].summary.is_none() && cartoes[0].draft.is_none());
        let json = serde_json::to_string(&cartoes[0]).unwrap();
        assert!(json.contains("\"kind\":\"sessao\""));
        assert!(!json.contains("sint"), "a pasta não vai para a página");
    }

    #[test]
    fn o_inicio_da_sessao_liga_o_cartao_e_o_fim_leva_para_feito() {
        let (mut q, id) = com_cartao("claude");
        assert!(q.observar(
            "SessionStart",
            "s1",
            "claude",
            "C:\\sint\\site\\",
            "",
            T0 + 5_000
        ));
        assert_eq!(q.itens[0].sessao.as_deref(), Some("s1"));
        assert_eq!(coluna(&q, &id), "afazer");
        assert!(q.observar("SessionEnd", "s1", "claude", "", "other", T0 + 60_000));
        assert_eq!(coluna(&q, &id), "feito");
        assert_eq!(q.itens[0].fim, Some(T0 + 60_000));
        // um segundo fim não muda mais nada
        assert!(!q.observar("SessionEnd", "s1", "claude", "", "other", T0 + 70_000));
    }

    #[test]
    fn o_fim_de_outra_sessao_nunca_move_o_cartao() {
        let (mut q, id) = com_cartao("claude");
        q.observar("SessionStart", "s1", "claude", PASTA, "", T0 + 1);
        assert!(!q.observar("SessionEnd", "outra", "claude", PASTA, "", T0 + 2));
        assert_eq!(coluna(&q, &id), "afazer");
    }

    #[test]
    fn sessao_que_nunca_foi_ligada_nao_e_movida_por_um_fim_qualquer() {
        let (mut q, id) = com_cartao("claude");
        assert!(!q.observar("SessionEnd", "s9", "claude", PASTA, "", T0 + 1));
        assert_eq!(coluna(&q, &id), "afazer");
    }

    #[test]
    fn so_liga_com_o_mesmo_agente_a_mesma_pasta_e_dentro_da_janela() {
        let (mut q, _) = com_cartao("claude");
        assert!(
            !q.observar("SessionStart", "a", "codex", PASTA, "", T0 + 1),
            "outro agente"
        );
        assert!(
            !q.observar("SessionStart", "b", "claude", "C:\\sint\\outra", "", T0 + 1),
            "outra pasta"
        );
        assert!(
            !q.observar("SessionStart", "c", "claude", PASTA, "", T0 + JANELA_MS + 1),
            "fora da janela"
        );
        assert!(
            !q.observar("SessionStart", "d", "claude", PASTA, "", T0 - 1),
            "antes da abertura"
        );
        assert!(q.itens[0].sessao.is_none());
        if cfg!(windows) {
            assert!(
                q.observar(
                    "SessionStart",
                    "e",
                    "claude",
                    "c:\\SINT\\site",
                    "",
                    T0 + JANELA_MS
                ),
                "sem diferença de caixa no Windows"
            );
        }
    }

    #[test]
    fn evento_que_nao_e_inicio_de_sessao_nao_liga() {
        let (mut q, _) = com_cartao("claude");
        // uma sessão que já corria na mesma pasta emite outros eventos, nunca SessionStart
        for ev in ["UserPromptSubmit", "PreToolUse", "Stop"] {
            assert!(!q.observar(ev, "antiga", "claude", PASTA, "", T0 + 1));
        }
        assert!(q.itens[0].sessao.is_none());
    }

    #[test]
    fn dois_candidatos_na_mesma_pasta_nao_ligam_nenhum() {
        let mut q = Quadro::default();
        q.abrir("claude", "site", PASTA, false, T0);
        q.abrir("claude", "site", PASTA, false, T0 + 1_000);
        assert!(!q.observar("SessionStart", "s1", "claude", PASTA, "", T0 + 2_000));
        assert!(q.itens.iter().all(|s| s.sessao.is_none()));
    }

    #[test]
    fn uma_sessao_ja_ligada_nao_liga_a_outro_cartao() {
        let mut q = Quadro::default();
        q.abrir("claude", "site", PASTA, false, T0);
        assert!(q.observar("SessionStart", "s1", "claude", PASTA, "", T0 + 1));
        q.abrir("claude", "site", PASTA, false, T0 + 2_000);
        assert!(
            !q.observar("SessionStart", "s1", "claude", PASTA, "", T0 + 3_000),
            "mesmo id de novo"
        );
        assert_eq!(q.itens.iter().filter(|s| s.sessao.is_some()).count(), 1);
    }

    #[test]
    fn clear_e_retomada_nao_encerram_o_cartao() {
        let (mut q, id) = com_cartao("claude");
        q.observar("SessionStart", "s1", "claude", PASTA, "", T0 + 1);
        assert!(!q.observar("SessionEnd", "s1", "claude", "", "clear", T0 + 2));
        assert!(!q.observar("SessionEnd", "s1", "claude", "", "resume", T0 + 3));
        assert_eq!(coluna(&q, &id), "afazer");
    }

    #[test]
    fn o_dono_move_com_token_de_uso_unico_e_token_alheio_nao_move() {
        let (mut q, id) = com_cartao("claude");
        let mut tokens = HashMap::new();
        let token = q.cartoes(&mut tokens)[0].move_token.clone();
        assert!(!token.is_empty());
        assert_eq!(
            q.mover(&mut tokens, &id, "errado", Column::WontDo, T0),
            Err(MoveError::TokenMismatch)
        );
        assert_eq!(coluna(&q, &id), "afazer");
        assert_eq!(
            q.mover(&mut tokens, &id, &token, Column::WontDo, T0),
            Ok(())
        );
        assert_eq!(coluna(&q, &id), "nao");
        assert_eq!(
            q.mover(&mut tokens, &id, &token, Column::Done, T0),
            Err(MoveError::TokenMismatch),
            "token já usado"
        );
        // um cartão dispensado não é mais encerrado pelo hook
        q.observar("SessionStart", "x", "claude", PASTA, "", T0 + 1);
        assert!(!q.observar("SessionEnd", "x", "claude", "", "", T0 + 2));
    }

    #[test]
    fn o_agente_do_hook_sem_etiqueta_e_o_claude() {
        assert_eq!(agente_do_hook(&json!({})), "claude");
        assert_eq!(
            agente_do_hook(&json!({"coucou_agent": "claude-desktop"})),
            "claude"
        );
        assert_eq!(agente_do_hook(&json!({"coucou_agent": "codex"})), "codex");
    }

    // ── J11.7: o Antigravity entra no quadro ──────────────────────────────────

    const CONV: &str = "conv-agy-1";

    fn com_cartao_agy() -> (Quadro, String) {
        let mut q = Quadro::default();
        let id = q.abrir("antigravity", "site", PASTA, false, T0);
        (q, id)
    }

    #[test]
    fn o_cartao_do_antigravity_tem_o_titulo_dele() {
        let (q, _) = com_cartao_agy();
        let cartoes = q.cartoes(&mut HashMap::new());
        assert_eq!(cartoes[0].title, "Antigravity · site");
        assert!(!serde_json::to_string(&cartoes[0]).unwrap().contains("sint"));
    }

    #[test]
    fn o_primeiro_pedido_do_antigravity_liga_o_cartao() {
        let (mut q, id) = com_cartao_agy();
        // O pedido de outro agente na mesma pasta não liga.
        assert!(!q.observar("UserPromptSubmit", CONV, "claude", PASTA, "", T0 + 1));
        assert!(q.itens[0].sessao.is_none());
        // O primeiro envio da conversa do Antigravity liga (o próprio pedido delegado).
        assert!(q.observar(
            "UserPromptSubmit",
            CONV,
            "antigravity",
            "C:\\sint\\site\\",
            "",
            T0 + 2_000
        ));
        assert_eq!(q.itens[0].sessao.as_deref(), Some(CONV));
        assert_eq!(coluna(&q, &id), "afazer");
        // Um segundo envio da mesma conversa não muda o vínculo nem mexe no cartão.
        assert!(!q.observar(
            "UserPromptSubmit",
            CONV,
            "antigravity",
            PASTA,
            "",
            T0 + 3_000
        ));
    }

    #[test]
    fn o_primeiro_pedido_do_antigravity_fora_da_janela_ou_de_outra_pasta_nao_liga() {
        let (mut q, _) = com_cartao_agy();
        assert!(!q.observar(
            "UserPromptSubmit",
            CONV,
            "antigravity",
            "C:\\sint\\outra",
            "",
            T0 + 1
        ));
        assert!(!q.observar(
            "UserPromptSubmit",
            CONV,
            "antigravity",
            PASTA,
            "",
            T0 + JANELA_MS + 1
        ));
        assert!(q.itens[0].sessao.is_none());
    }

    #[test]
    fn dois_cartoes_do_antigravity_na_mesma_pasta_nao_ligam_nenhum() {
        let mut q = Quadro::default();
        q.abrir("antigravity", "site", PASTA, false, T0);
        q.abrir("antigravity", "site", PASTA, false, T0 + 1_000);
        assert!(!q.observar(
            "UserPromptSubmit",
            CONV,
            "antigravity",
            PASTA,
            "",
            T0 + 2_000
        ));
        assert!(q.itens.iter().all(|s| s.sessao.is_none()));
    }

    #[test]
    fn o_fim_de_rodada_do_antigravity_leva_o_cartao_para_feito_uma_vez() {
        let (mut q, id) = com_cartao_agy();
        q.observar("UserPromptSubmit", CONV, "antigravity", PASTA, "", T0 + 1);
        assert!(q.observar("Stop", CONV, "antigravity", "", "", T0 + 60_000));
        assert_eq!(coluna(&q, &id), "feito");
        assert_eq!(q.itens[0].fim, Some(T0 + 60_000));
        // Outra rodada da mesma conversa, já com o cartão em Feito: não mexe de novo.
        assert!(!q.observar("Stop", CONV, "antigravity", "", "", T0 + 70_000));
        assert_eq!(q.itens[0].fim, Some(T0 + 60_000));
    }

    #[test]
    fn falha_e_interrupcao_do_antigravity_tambem_encerram_a_rodada() {
        for evento in ["StopFailure", "Interrupt"] {
            let (mut q, id) = com_cartao_agy();
            q.observar("UserPromptSubmit", CONV, "antigravity", PASTA, "", T0 + 1);
            assert!(
                q.observar(evento, CONV, "antigravity", "", "", T0 + 2),
                "{evento}"
            );
            assert_eq!(coluna(&q, &id), "feito", "{evento}");
        }
    }

    #[test]
    fn segundo_plano_e_inconclusivo_do_antigravity_nao_encerram() {
        let (mut q, id) = com_cartao_agy();
        q.observar("UserPromptSubmit", CONV, "antigravity", PASTA, "", T0 + 1);
        for evento in [
            "StopPending",
            "StopInconclusive",
            "PostToolUse",
            "PreToolUse",
        ] {
            assert!(
                !q.observar(evento, CONV, "antigravity", "", "", T0 + 2),
                "{evento}"
            );
        }
        assert_eq!(coluna(&q, &id), "afazer");
        // Os eventos que mexem no quadro são só os de início e de fim.
        assert!(!relevante("StopPending", false));
        assert!(!relevante("StopInconclusive", false));
        assert!(relevante("Stop", false));
    }

    #[test]
    fn reentrega_ou_atraso_do_antigravity_nao_mexe_no_quadro() {
        assert!(!relevante("Stop", true), "reentrega de rodada encerrada");
        assert!(!relevante("UserPromptSubmit", true));
        assert!(!relevante("Interrupt", true));
        // Sem a decisão de repetida, a rodada segue o caminho normal.
        assert!(relevante("Stop", false));
    }

    #[test]
    fn o_fim_de_rodada_nunca_encerra_cartao_de_claude_ou_codex() {
        let (mut q, id) = com_cartao("claude");
        q.observar("SessionStart", "s1", "claude", PASTA, "", T0 + 1);
        for evento in ["Stop", "StopFailure", "Interrupt"] {
            assert!(
                !q.observar(evento, "s1", "claude", "", "", T0 + 2),
                "{evento}"
            );
        }
        assert_eq!(coluna(&q, &id), "afazer");
        // Um Stop de uma conversa do Antigravity sem vínculo não move nenhum cartão.
        let (mut q2, id2) = com_cartao_agy();
        assert!(!q2.observar("Stop", CONV, "antigravity", "", "", T0 + 1));
        assert_eq!(coluna(&q2, &id2), "afazer");
    }

    #[test]
    fn a_poda_limita_a_quantidade_e_a_idade_e_o_arquivo_volta_igual() {
        let mut q = Quadro::default();
        for i in 0..(MAX_CARTOES as i64 + 5) {
            q.abrir("claude", "site", &format!("C:\\sint\\p{i}"), false, T0 + i);
        }
        assert_eq!(q.itens.len(), MAX_CARTOES);
        q.podar(T0 + VALIDADE_MS + 1_000_000);
        assert!(q.itens.is_empty());

        let dir = std::env::temp_dir().join(format!("lumen-sessoes-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("sessoes.json");
        let (q, _) = com_cartao("codex");
        salvar(&path, &q);
        assert_eq!(carregar(&path).itens, q.itens);
        assert!(carregar(&dir.join("sumiu.json")).itens.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn destino_sessao_devolve_vinculo_e_pasta_ou_none_quando_falta() {
        let (mut q, id) = com_cartao("claude");
        assert_eq!(q.destino_sessao(&id), Some((None, Some(PASTA.into()))));
        assert!(q.observar("SessionStart", "s1", "claude", PASTA, "", T0 + 1));
        assert_eq!(
            q.destino_sessao(&id),
            Some((Some("s1".into()), Some(PASTA.into())))
        );
        assert_eq!(q.destino_sessao("sessao-desconhecida"), None);
        let id_vazio = q.abrir("codex", "vazio", "", false, T0 + 2);
        assert_eq!(q.destino_sessao(&id_vazio), None);
    }

    #[test]
    fn cartao_so_planejar_mostra_sufixo_e_sessao_antiga_desserializa_como_false() {
        let mut q = Quadro::default();
        q.abrir("claude", "site", PASTA, true, T0);
        q.abrir("codex", "api", PASTA, false, T0 + 1);
        let cartoes = q.cartoes(&mut HashMap::new());
        assert_eq!(cartoes[0].title, "Claude Code · site · Só planejar");
        assert_eq!(cartoes[1].title, "Codex · api");

        let legado = json!({
            "id": "sessao-0123456789abcdef",
            "agente": "claude",
            "projeto": "site",
            "pasta": PASTA,
            "aberta_em": T0,
            "sessao": null,
            "coluna": "afazer",
            "fim": null
        });
        let sessao: Sessao = serde_json::from_value(legado).unwrap();
        assert!(!sessao.so_planejar);
        assert!(sessao.task_id.is_none());

        let mut q2 = Quadro::default();
        let id = q2.abrir_com_task("codex", "api", PASTA, false, Some("t-mc05".into()), T0 + 2);
        assert_eq!(q2.itens[0].id, id);
        assert_eq!(q2.itens[0].task_id.as_deref(), Some("t-mc05"));
    }

    #[test]
    fn mc06_sessao_com_task_id_vai_para_revisao_e_sem_task_id_segue_para_feito() {
        let mut q = Quadro::default();
        let id_livre = q.abrir("claude", "livre", PASTA, false, T0);
        let id_tec = q.abrir_com_task(
            "codex",
            "tec",
            "C:\\sint\\tec",
            false,
            Some("t-mc06".into()),
            T0 + 1,
        );

        assert!(q.observar("SessionStart", "s-livre", "claude", PASTA, "", T0 + 2));
        assert!(q.observar(
            "SessionStart",
            "s-tec",
            "codex",
            "C:\\sint\\tec",
            "",
            T0 + 3
        ));

        let obs_livre = q.observar_detalhe("SessionEnd", "s-livre", "claude", "", "other", T0 + 10);
        assert!(obs_livre.mudou);
        assert_eq!(coluna(&q, &id_livre), "feito");
        assert!(obs_livre.encerrada.unwrap().task_id.is_none());

        let obs_tec = q.observar_detalhe("SessionEnd", "s-tec", "codex", "", "other", T0 + 11);
        assert!(obs_tec.mudou);
        assert_eq!(coluna(&q, &id_tec), "revisao");
        assert_eq!(
            obs_tec.encerrada.unwrap().task_id.as_deref(),
            Some("t-mc06")
        );
        let cartoes = q.cartoes(&mut HashMap::new());
        let cartao_tec = cartoes.iter().find(|c| c.id == id_tec).unwrap();
        assert_eq!(cartao_tec.column, Column::ToDo);
        assert!(cartao_tec.title.contains("Revisão"));
    }

    #[test]
    fn mc06_so_session_end_e_fim_certo() {
        assert!(fim_de_sessao_certo("SessionEnd"));
        for evento in ["Stop", "StopFailure", "Interrupt"] {
            assert!(!fim_de_sessao_certo(evento), "{evento}");
        }
    }

    #[test]
    fn encerrar_por_id_move_cartao_aberto_e_ignora_ja_encerrado() {
        let mut q = Quadro::default();
        let id = q.abrir_com_task("codex", "site", PASTA, false, None, T0);
        let id_tec = q.abrir_com_task(
            "claude",
            "api",
            "C:\\sint\\api",
            false,
            Some("t-1".into()),
            T0 + 1,
        );

        let enc = q.encerrar_por_id(&id, T0 + 10).unwrap();
        assert_eq!(enc.card_id, id);
        assert!(enc.task_id.is_none());
        assert_eq!(coluna(&q, &id), "feito");
        assert!(q.encerrar_por_id(&id, T0 + 20).is_none());

        let enc_tec = q.encerrar_por_id(&id_tec, T0 + 30).unwrap();
        assert_eq!(enc_tec.task_id.as_deref(), Some("t-1"));
        assert_eq!(coluna(&q, &id_tec), "revisao");
    }

    #[test]
    fn avisar_hub_emite_atualizacao_para_hub_e_ilha() {
        let code = include_str!("delegar_quadro.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(
            code.contains("app.emit_to(crate::HUB_LABEL, \"whatsapp-pessoal\", ())"),
            "deve emitir para o Hub"
        );
        assert!(
            code.contains("app.emit_to(crate::island::WINDOW_LABEL, \"whatsapp-pessoal\", ())"),
            "deve emitir também para a Ilha"
        );
    }
}
