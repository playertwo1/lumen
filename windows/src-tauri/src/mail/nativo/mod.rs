// E-mail nativo, "Contas conectadas" (spec 2026-12-12-email-nativo-google.md): o Lumen fala direto
// com a conta, sem depender de outro programa aberto: o Outlook pessoal pela Microsoft Graph
// (`graph.rs`) e o Gmail pela Gmail API (`gmail.rs`), com o login Google que o Lumen já tem.
//
// As funções públicas têm a mesma forma das do MailCraft (`mailcraft.rs` desvia para cá), então
// triagem, resumo, limpeza, kanban e painel funcionam sem mudar.
//
// Regras: nada é enviado (a trava está em `graph::chamada_permitida` e o app nem pede `Mail.Send`);
// excluir é mover para Excluídos; rascunho fica em Rascunhos da conta; tokens só no Credential
// Manager; em disco só a lista de contas (`mail/contas.json`), sem token.

pub mod followup;
pub mod gmail;
pub mod graph;
pub mod novidades;
pub mod oauth;

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{Mutex as AsyncMutex, Semaphore};

use super::mailcraft::{DetailData, DraftRequest, DraftResult, InboxListing, MailCraftStatus};
use super::triage::{Action, Filter, Query};
use crate::secrets::{clear_internal, read_internal, set_internal};
use crate::tasks::model::{
    civil_from_days, days_from_civil, effective_offset_minutes, now_utc_ms, TODO_TIME_ZONE,
};

/// `store_id` das mensagens lidas daqui.
pub const STORE: &str = "nativo";
/// Limite de anexo inline para rascunho direto (compatível com Microsoft Graph e Gmail API).
pub const MAX_ANEXO_RASCUNHO: usize = 3 * 1024 * 1024;
const KEY_MS_CLIENT: &str = "mail-ms-client-id";
const RENOVAR_ANTES_MS: i64 = 120_000;
const DETALHES_CONCORRENCIA: usize = 10;
const CONTAS_CONCORRENCIA: usize = 4;

static RENOVANDO: LazyLock<AsyncMutex<()>> = LazyLock::new(|| AsyncMutex::new(()));
static CONTAS: LazyLock<std::sync::Mutex<()>> = LazyLock::new(|| std::sync::Mutex::new(()));

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provedor {
    Outlook,
    Gmail,
}

impl Provedor {
    fn prefixo(self) -> &'static str {
        match self {
            Provedor::Outlook => "ms",
            Provedor::Gmail => "gm",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conta {
    /// 16 hex, gerado aqui: nomeia os tokens no Credential Manager.
    pub id: String,
    pub provedor: Provedor,
    pub email: String,
    #[serde(default)]
    pub nome: String,
    #[serde(default)]
    pub conectada_em: i64,
    /// ID do aplicativo da Microsoft com que esta conta entrou: o refresh_token só renova com ele.
    /// Vazio só em contas de antes deste campo (elas usam o ID salvo).
    #[serde(default)]
    pub client_id: String,
}

// ── Ids compostos ─────────────────────────────────────────────────────────────

/// `"<provedor>:<conta>:<id da mensagem no provedor>"`.
pub fn id_composto(p: Provedor, conta: &str, id: &str) -> String {
    format!("{}:{conta}:{id}", p.prefixo())
}

pub fn separar_id(s: &str) -> Option<(Provedor, &str, &str)> {
    let mut it = s.splitn(3, ':');
    let p = match it.next()? {
        "ms" => Provedor::Outlook,
        "gm" => Provedor::Gmail,
        _ => return None,
    };
    let conta = it
        .next()
        .filter(|c| c.len() == 16 && c.bytes().all(|b| b.is_ascii_hexdigit()))?;
    let id = it.next().filter(|i| !i.is_empty())?;
    Some((p, conta, id))
}

/// Uma mensagem (ou um id) que veio das contas conectadas.
pub fn e_nativo(entry_id: &str) -> bool {
    separar_id(entry_id).is_some()
}

// ── Datas ─────────────────────────────────────────────────────────────────────

pub fn iso_para_ms(s: &str) -> Option<i64> {
    let s = s.trim();
    if s.len() < 19 {
        return None;
    }
    let y: i64 = s.get(0..4)?.parse().ok()?;
    let m: u32 = s.get(5..7)?.parse().ok()?;
    let d: u32 = s.get(8..10)?.parse().ok()?;
    let hh: i64 = s.get(11..13)?.parse().ok()?;
    let mm: i64 = s.get(14..16)?.parse().ok()?;
    let ss: i64 = s.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) || hh > 23 || mm > 59 || ss > 60 {
        return None;
    }
    Some((days_from_civil(y, m as i64, d as i64) * 86_400 + hh * 3600 + mm * 60 + ss) * 1000)
}

/// "2026-12-11 23:15" no fuso do dono, para a IA e o cartão.
pub fn hora_local(ms: i64, offset_min: i64) -> String {
    if ms <= 0 {
        return String::new();
    }
    let secs = ms / 1000 + offset_min * 60;
    let (y, m, d) = civil_from_days(secs.div_euclid(86_400));
    let s = secs.rem_euclid(86_400);
    format!(
        "{y:04}-{m:02}-{d:02} {:02}:{:02}",
        s / 3600,
        (s % 3600) / 60
    )
}

fn offset() -> i64 {
    effective_offset_minutes(TODO_TIME_ZONE)
}

// ── Contas (em disco, sem token) ──────────────────────────────────────────────

fn contas_path() -> PathBuf {
    crate::platform::config_dir()
        .join("mail")
        .join("contas.json")
}

pub fn contas() -> Vec<Conta> {
    let _g = CONTAS.lock().unwrap_or_else(|e| e.into_inner());
    std::fs::read(contas_path())
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn salvar_contas(lista: &[Conta]) -> Result<(), String> {
    let _g = CONTAS.lock().unwrap_or_else(|e| e.into_inner());
    let path = contas_path();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let bytes = serde_json::to_vec_pretty(lista).map_err(|e| e.to_string())?;
    crate::tasks::store::write_atomic(&path, &bytes)
}

fn conta(id: &str) -> Result<Conta, String> {
    contas()
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| "Esta conta não está mais conectada ao Lumen.".to_string())
}

fn novo_id_conta() -> Result<String, String> {
    use ring::rand::{SecureRandom, SystemRandom};
    let mut b = [0u8; 8];
    SystemRandom::new()
        .fill(&mut b)
        .map_err(|_| "Não foi possível gerar o id da conta.".to_string())?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

fn chave(conta: &str, tipo: &str) -> String {
    format!("mail-conta-{conta}-{tipo}")
}

fn guardar_tokens(conta: &str, t: &oauth::Tokens) -> Result<(), String> {
    set_internal(&chave(conta, "access"), &t.access_token)?;
    if let Some(r) = t.refresh_token.as_deref().filter(|r| !r.is_empty()) {
        set_internal(&chave(conta, "refresh"), r)?;
    }
    let expira = now_utc_ms() + t.expires_in.unwrap_or(3600).max(60) * 1000;
    set_internal(&chave(conta, "expira"), &expira.to_string())
}

fn apagar_tokens(conta: &str) {
    for tipo in ["access", "refresh", "expira"] {
        let _ = clear_internal(&chave(conta, tipo));
    }
}

fn ms_client_id() -> Result<String, String> {
    read_internal(KEY_MS_CLIENT)?
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Falta o ID do aplicativo da Microsoft. Veja o passo a passo em E-mail → Contas conectadas.".to_string())
}

/// Um token de acesso válido, renovado quando falta pouco para vencer. O do Gmail é o do login
/// Google (`google.rs`), que cuida da própria renovação.
async fn token(c: &Conta) -> Result<String, String> {
    token_com_refresh(c, false).await
}

async fn token_com_refresh(c: &Conta, forcar_refresh: bool) -> Result<String, String> {
    if c.provedor == Provedor::Gmail {
        return if forcar_refresh {
            crate::google::gmail_refresh_access_token().await
        } else {
            crate::google::gmail_access_token().await
        };
    }
    let _g = RENOVANDO.lock().await;
    if forcar_refresh {
        let _ = clear_internal(&chave(&c.id, "access"));
        let _ = clear_internal(&chave(&c.id, "expira"));
    } else {
        let atual = read_internal(&chave(&c.id, "access"))?.filter(|s| !s.is_empty());
        let expira: i64 = read_internal(&chave(&c.id, "expira"))?
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        if let Some(a) = atual {
            if expira - now_utc_ms() > RENOVAR_ANTES_MS {
                return Ok(a);
            }
        }
    }
    let refresh = read_internal(&chave(&c.id, "refresh"))?
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("O login de {} venceu. Conecte a conta de novo.", c.email))?;
    let client_id = if c.client_id.is_empty() {
        ms_client_id()?
    } else {
        c.client_id.clone()
    };
    let t = oauth::renovar(&client_id, &refresh)
        .await
        .map_err(|e| format!("{}: {e} Conecte a conta de novo.", c.email))?;
    guardar_tokens(&c.id, &t)?;
    Ok(t.access_token)
}

fn e_erro_401(err: &str) -> bool {
    err == graph::ERRO_401 || err == gmail::ERRO_401
}

async fn executar_com_retry_401<T, FT, FutT, FE, FutE>(
    obter_token: FT,
    executar: FE,
) -> Result<T, String>
where
    FT: Fn(bool) -> FutT,
    FutT: Future<Output = Result<String, String>>,
    FE: Fn(String) -> FutE,
    FutE: Future<Output = Result<T, String>>,
{
    let tok = obter_token(false).await?;
    match executar(tok).await {
        Ok(v) => Ok(v),
        Err(e) if e_erro_401(&e) => {
            let novo_tok = obter_token(true).await?;
            executar(novo_tok).await
        }
        Err(e) => Err(e),
    }
}

async fn chamar(c: &Conta, ch: &graph::Chamada) -> Result<Value, String> {
    executar_com_retry_401(
        |forcar| async move { token_com_refresh(c, forcar).await },
        |tok| async move {
            match c.provedor {
                Provedor::Outlook => graph::executar(&tok, ch).await,
                Provedor::Gmail => gmail::executar(&tok, ch).await,
            }
        },
    )
    .await
}

/// As mensagens da Entrada do Gmail: a lista só traz ids, então os cabeçalhos vêm em lotes de 10
/// pedidos ao mesmo tempo. Retém `List-Unsubscribe` / `List-Unsubscribe-Post` já retornados sem
/// chamadas extras.
async fn listar_gmail(
    c: &Conta,
    limite: usize,
    busca: &str,
    off: i64,
) -> Result<
    (
        Vec<super::outlook::Message>,
        Vec<super::unsubscribe::SenderMessage>,
    ),
    String,
> {
    let ids = gmail::ids(&chamar(c, &gmail::listar_ids(limite, busca)).await?);
    let tok = token(c).await?;
    let mut out = Vec::with_capacity(ids.len());
    let mut descadastros = Vec::with_capacity(ids.len());
    for lote in ids.chunks(10) {
        let mut tarefas = tokio::task::JoinSet::new();
        for id in lote {
            let (tok, ch) = (tok.clone(), gmail::cabecalhos(id));
            tarefas.spawn(async move { gmail::executar(&tok, &ch).await });
        }
        while let Some(r) = tarefas.join_next().await {
            if let Ok(Ok(v)) = r {
                if let Some(message) = gmail::mensagem(&v, &c.id, &c.email, off) {
                    descadastros.push(super::unsubscribe::SenderMessage {
                        message: message.clone(),
                        unsubscribe: gmail::unsubscribe_de(&v),
                    });
                    out.push(message);
                }
            }
        }
    }
    Ok((out, descadastros))
}

fn alvo(entry_id: &str) -> Result<(Conta, String), String> {
    let (_, conta_id, id) =
        separar_id(entry_id).ok_or_else(|| format!("Id de mensagem inválido: `{entry_id}`"))?;
    Ok((conta(conta_id)?, id.to_string()))
}

// ── A mesma forma das funções do MailCraft ────────────────────────────────────

/// Termos de busca em KQL (`from:`, `subject:`), que a Graph entende.
fn kql(raw: &str) -> String {
    let q = Query::parse(raw);
    let mut partes: Vec<String> = q.words.clone();
    partes.extend(q.from.iter().map(|f| format!("from:{f}")));
    partes.extend(q.subject.iter().map(|s| format!("subject:{s}")));
    partes.join(" ")
}

struct LeituraConta {
    mensagens: Vec<super::outlook::Message>,
    descadastros: Vec<super::unsubscribe::SenderMessage>,
    nao_lidas: i64,
    total_reportado: usize,
}

async fn listar_contas_com<FL, FutL>(
    lista: &[Conta],
    limite: usize,
    filtro: Filter,
    agora_ms: i64,
    offset_min: i64,
    ler_conta: FL,
) -> Result<InboxListing, String>
where
    FL: Fn(Conta, i64, graph::Recorte) -> FutL,
    FutL: Future<Output = Result<LeituraConta, String>> + Send + 'static,
{
    if lista.is_empty() {
        return Err(
            "Nenhuma conta conectada. Conecte o Outlook ou Gmail em E-mail → Contas conectadas."
                .into(),
        );
    }
    let limite = limite.clamp(1, 200);
    let mut out = InboxListing::default();
    let mut erros: Vec<String> = Vec::new();
    let mut nao_lidas = 0i64;
    // O recorte vai na própria Graph (`$filter`), então as N mensagens já são do recorte. Com busca
    // o `$filter` não entra (a Graph não combina os dois), e o mesmo recorte é aplicado aqui.
    // "Hoje" usa meia-noite no fuso local (não UTC).
    let corte = graph::meia_noite_local(agora_ms, offset_min);
    let recorte = match filtro {
        Filter::All => graph::Recorte::Tudo,
        Filter::Unread => graph::Recorte::NaoLidas,
        Filter::Flagged => graph::Recorte::Sinalizadas,
        Filter::Today => graph::Recorte::DesdeHoje(graph::desde_utc(corte)),
    };
    out.accounts.reserve(lista.len());
    for c in lista {
        out.accounts.push((c.nome.clone(), c.email.clone()));
    }

    let sem = Arc::new(Semaphore::new(CONTAS_CONCORRENCIA));
    let mut tarefas = tokio::task::JoinSet::new();
    let mut por_tarefa: HashMap<tokio::task::Id, usize> = HashMap::with_capacity(lista.len());
    for (idx, c) in lista.iter().enumerate() {
        let sem = Arc::clone(&sem);
        let fut = ler_conta(c.clone(), corte, recorte.clone());
        let handle = tarefas.spawn(async move {
            let _permit = match sem.acquire_owned().await {
                Ok(p) => p,
                Err(_) => return (idx, Err("Semáforo de contas encerrado.".to_string())),
            };
            (idx, fut.await)
        });
        por_tarefa.insert(handle.id(), idx);
    }

    let mut resultados: Vec<Option<Result<LeituraConta, String>>> =
        (0..lista.len()).map(|_| None).collect();
    let mut erros_extras: Vec<String> = Vec::new();
    while let Some(res) = tarefas.join_next().await {
        match res {
            Ok((idx, leitura)) => {
                resultados[idx] = Some(leitura);
            }
            Err(e) => {
                if let Some(&idx) = por_tarefa.get(&e.id()) {
                    resultados[idx] = Some(Err(format!("Falha interna ao ler conta: {e}")));
                } else {
                    erros_extras.push(format!("Falha interna ao ler conta: {e}"));
                }
            }
        }
    }

    let mut todos_descadastros: Vec<super::unsubscribe::SenderMessage> = Vec::new();
    for (c, resultado) in lista.iter().zip(resultados) {
        let leitura = match resultado
            .unwrap_or_else(|| Err("Leitura da conta não retornou resultado.".into()))
        {
            Ok(l) => l,
            Err(e) => {
                crate::log::line(format!("[mail] conta conectada: {e}"));
                let msg = if e.contains(&c.email) {
                    e
                } else {
                    format!("{}: {e}", c.email)
                };
                erros.push(msg);
                continue;
            }
        };
        nao_lidas += leitura.nao_lidas;
        out.total_reported += leitura.total_reportado.max(leitura.mensagens.len());
        out.messages.extend(leitura.mensagens);
        todos_descadastros.extend(leitura.descadastros);
    }
    erros.extend(erros_extras);
    if !erros.is_empty() {
        return Err(erros.join(" | "));
    }
    if matches!(filtro, Filter::All) && !todos_descadastros.is_empty() {
        super::cache_newsletter_messages(todos_descadastros);
    }
    match filtro {
        Filter::Unread => out.messages.retain(|m| m.unread),
        Filter::Flagged => out.messages.retain(|m| m.flagged),
        Filter::Today => out.messages.retain(|m| m.date >= corte),
        _ => {}
    }
    out.messages.sort_by_key(|a| std::cmp::Reverse(a.date));
    out.messages.truncate(limite);
    out.unread = nao_lidas;
    out.total_reported = out.total_reported.max(out.messages.len());
    Ok(out)
}

#[derive(Clone)]
enum Transporte {
    Producao,
    #[cfg(test)]
    Mock {
        http: reqwest::Client,
        graph_base: Arc<str>,
        gmail_base: Arc<str>,
    },
}

impl Transporte {
    async fn chamar(&self, c: &Conta, ch: &graph::Chamada) -> Result<Value, String> {
        match self {
            Transporte::Producao => chamar(c, ch).await,
            #[cfg(test)]
            Transporte::Mock {
                http,
                graph_base,
                gmail_base,
            } => match c.provedor {
                Provedor::Outlook => graph::executar_em(http, graph_base, "tok", ch).await,
                Provedor::Gmail => gmail::executar_em(http, gmail_base, "tok", ch).await,
            },
        }
    }

    async fn listar_gmail(
        &self,
        c: &Conta,
        limite: usize,
        busca: &str,
        off: i64,
    ) -> Result<
        (
            Vec<super::outlook::Message>,
            Vec<super::unsubscribe::SenderMessage>,
        ),
        String,
    > {
        match self {
            Transporte::Producao => listar_gmail(c, limite, busca, off).await,
            #[cfg(test)]
            Transporte::Mock {
                http, gmail_base, ..
            } => {
                let ids = gmail::ids(
                    &gmail::executar_em(http, gmail_base, "tok", &gmail::listar_ids(limite, busca))
                        .await?,
                );
                let mut out = Vec::with_capacity(ids.len());
                let mut descadastros = Vec::with_capacity(ids.len());
                for lote in ids.chunks(10) {
                    let mut tarefas = tokio::task::JoinSet::new();
                    for id in lote {
                        let http = http.clone();
                        let gmail_base = Arc::clone(gmail_base);
                        let ch = gmail::cabecalhos(id);
                        tarefas.spawn(async move {
                            gmail::executar_em(&http, &gmail_base, "tok", &ch).await
                        });
                    }
                    while let Some(r) = tarefas.join_next().await {
                        if let Ok(Ok(v)) = r {
                            if let Some(message) = gmail::mensagem(&v, &c.id, &c.email, off) {
                                descadastros.push(super::unsubscribe::SenderMessage {
                                    message: message.clone(),
                                    unsubscribe: gmail::unsubscribe_de(&v),
                                });
                                out.push(message);
                            }
                        }
                    }
                }
                Ok((out, descadastros))
            }
        }
    }
}

async fn listar_com_opcoes_em(
    lista: &[Conta],
    limite: usize,
    busca: &str,
    filtro: Filter,
    incluir_contagem: bool,
    tempo: (i64, i64),
    transporte: Transporte,
) -> Result<InboxListing, String> {
    let (agora_ms, offset_min) = tempo;
    let limite = limite.clamp(1, 200);
    let termos = kql(busca);
    listar_contas_com(
        lista,
        limite,
        filtro,
        agora_ms,
        offset_min,
        |c, corte, recorte| {
            let termos = termos.clone();
            let busca = busca.to_string();
            let transporte = transporte.clone();
            async move {
                let listar_fut = async {
                    match c.provedor {
                        Provedor::Outlook => transporte
                            .chamar(
                                &c,
                                &graph::listar_entrada(limite.min(100), &termos, &recorte),
                            )
                            .await
                            .map(|v| {
                                let desc = graph::mensagens_com_descadastro(
                                    &v, &c.id, &c.email, offset_min,
                                );
                                let msgs = desc.iter().map(|sm| sm.message.clone()).collect();
                                (msgs, desc)
                            }),
                        // O Gmail entende a busca como o dono escreveu (`from:`, `subject:`), com o recorte junto.
                        Provedor::Gmail => {
                            transporte
                                .listar_gmail(
                                    &c,
                                    limite.min(100),
                                    &gmail::busca_com_recorte(&busca, filtro, corte),
                                    offset_min,
                                )
                                .await
                        }
                    }
                };
                let contagem_fut = async {
                    if incluir_contagem && termos.is_empty() {
                        let pedido = match c.provedor {
                            Provedor::Outlook => graph::contagem_entrada(),
                            Provedor::Gmail => gmail::contagem_entrada(),
                        };
                        transporte.chamar(&c, &pedido).await.ok()
                    } else {
                        None
                    }
                };
                let (msgs_e_desc, contagem) = tokio::join!(listar_fut, contagem_fut);
                let (msgs, descadastros) = msgs_e_desc?;
                let n = contagem
                    .as_ref()
                    .map(|v| match c.provedor {
                        Provedor::Outlook => graph::nao_lidas(v),
                        Provedor::Gmail => gmail::nao_lidas(v),
                    })
                    .filter(|&n| n >= 0);
                let nao_lidas =
                    n.unwrap_or_else(|| msgs.iter().filter(|m| m.unread).count() as i64);
                let total = contagem
                    .as_ref()
                    .and_then(|v| v.get("totalItemCount").or_else(|| v.get("messagesTotal")))
                    .and_then(Value::as_u64)
                    .map(|n| n as usize);
                Ok(LeituraConta {
                    total_reportado: total.unwrap_or(msgs.len()).max(msgs.len()),
                    nao_lidas,
                    mensagens: msgs,
                    descadastros: if busca.trim().is_empty() {
                        descadastros
                    } else {
                        Vec::new()
                    },
                })
            }
        },
    )
    .await
}

async fn listar_com_opcoes(
    limite: usize,
    busca: &str,
    filtro: Filter,
    incluir_contagem: bool,
) -> Result<InboxListing, String> {
    let lista = contas();
    listar_com_opcoes_em(
        &lista,
        limite,
        busca,
        filtro,
        incluir_contagem,
        (now_utc_ms(), offset()),
        Transporte::Producao,
    )
    .await
}

pub async fn listar(limite: usize, busca: &str, filtro: Filter) -> Result<InboxListing, String> {
    listar_com_opcoes(limite, busca, filtro, true).await
}

pub async fn buscar(limite: usize, busca: &str, filtro: Filter) -> Result<InboxListing, String> {
    listar_com_opcoes(limite, busca, filtro, false).await
}

/// Lê as mensagens recentes da Entrada de todas as contas conectadas (Gmail e Outlook Graph)
/// acompanhadas dos cabeçalhos `List-Unsubscribe` e `List-Unsubscribe-Post` já analisados.
/// Somente leitura: nunca dispara POST externo nem abre URLs.
pub async fn listar_com_descadastro(
    limite: usize,
) -> Result<Vec<super::unsubscribe::SenderMessage>, String> {
    let lista = contas();
    if lista.is_empty() {
        return Err(
            "Nenhuma conta conectada. Conecte o Outlook ou Gmail em E-mail → Contas conectadas."
                .into(),
        );
    }
    let limite = limite.clamp(1, 100);
    let off = offset();
    let mut out = Vec::new();
    let mut erros = Vec::new();

    for c in &lista {
        let res: Result<Vec<super::unsubscribe::SenderMessage>, String> = match c.provedor {
            Provedor::Outlook => {
                chamar(c, &graph::listar_entrada(limite, "", &graph::Recorte::Tudo))
                    .await
                    .map(|v| graph::mensagens_com_descadastro(&v, &c.id, &c.email, off))
            }
            Provedor::Gmail => {
                async {
                    let ids = gmail::ids(&chamar(c, &gmail::listar_ids(limite, "")).await?);
                    let tok = token(c).await?;
                    let mut itens = Vec::with_capacity(ids.len());
                    for lote in ids.chunks(10) {
                        let mut tarefas = tokio::task::JoinSet::new();
                        for id in lote {
                            let (tok, ch) = (tok.clone(), gmail::cabecalhos(id));
                            tarefas.spawn(async move { gmail::executar(&tok, &ch).await });
                        }
                        while let Some(r) = tarefas.join_next().await {
                            if let Ok(Ok(v)) = r {
                                if let Some(message) = gmail::mensagem(&v, &c.id, &c.email, off) {
                                    itens.push(super::unsubscribe::SenderMessage {
                                        message,
                                        unsubscribe: gmail::unsubscribe_de(&v),
                                    });
                                }
                            }
                        }
                    }
                    Ok(itens)
                }
                .await
            }
        };
        match res {
            Ok(msgs) => out.extend(msgs),
            Err(e) => {
                crate::log::line(format!("[mail] newsletters conta conectada: {e}"));
                let msg = if e.contains(&c.email) {
                    e
                } else {
                    format!("{}: {e}", c.email)
                };
                erros.push(msg);
            }
        }
    }
    if out.is_empty() && !erros.is_empty() {
        return Err(erros.join(" | "));
    }
    Ok(out)
}

async fn detalhe_com_token_em(
    c: &Conta,
    tok: &str,
    id: &str,
    max_chars: usize,
    http: Option<&reqwest::Client>,
    graph_base: &str,
    gmail_base: &str,
) -> Result<DetailData, String> {
    if c.provedor == Provedor::Gmail {
        let corpo = match http {
            Some(client) => gmail::executar_em(client, gmail_base, tok, &gmail::ler(id)).await?,
            None => gmail::executar(tok, &gmail::ler(id)).await?,
        };
        return Ok(gmail::detalhe(&corpo, max_chars));
    }
    let corpo = match http {
        Some(client) => graph::executar_em(client, graph_base, tok, &graph::ler(id)).await?,
        None => graph::executar(tok, &graph::ler(id)).await?,
    };
    let tem_anexo = corpo
        .get("hasAttachments")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let anexos = if tem_anexo {
        match http {
            Some(client) => graph::executar_em(client, graph_base, tok, &graph::anexos(id)).await,
            None => graph::executar(tok, &graph::anexos(id)).await,
        }
        .unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    Ok(graph::detalhe(&corpo, &anexos, max_chars))
}

async fn detalhe_com_token(
    c: &Conta,
    tok: &str,
    id: &str,
    max_chars: usize,
) -> Result<DetailData, String> {
    detalhe_com_token_em(c, tok, id, max_chars, None, graph::GRAPH, gmail::GMAIL).await
}

pub async fn detalhe(entry_id: &str, max_chars: usize) -> Result<DetailData, String> {
    let (c, id) = alvo(entry_id)?;
    executar_com_retry_401(
        |forcar| {
            let c = c.clone();
            async move { token_com_refresh(&c, forcar).await }
        },
        |tok| {
            let c = c.clone();
            let id = id.clone();
            async move { detalhe_com_token(&c, &tok, &id, max_chars).await }
        },
    )
    .await
}

async fn detalhes_com<FC, FT, Fut>(
    ids: &[String],
    max_chars: usize,
    carregar_contas: FC,
    resolver_token: FT,
    http: Option<reqwest::Client>,
    graph_base: &str,
    gmail_base: &str,
) -> HashMap<String, DetailData>
where
    FC: FnOnce() -> Vec<Conta>,
    FT: Fn(Conta) -> Fut,
    Fut: Future<Output = Result<String, String>>,
{
    let mut vistos = HashSet::with_capacity(ids.len());
    let mut por_conta: HashMap<String, Vec<(String, String)>> = HashMap::new();
    for entry_id in ids {
        if !vistos.insert(entry_id.as_str()) {
            continue;
        }
        let Some((_, conta_id, msg_id)) = separar_id(entry_id) else {
            continue;
        };
        por_conta
            .entry(conta_id.to_string())
            .or_default()
            .push((entry_id.clone(), msg_id.to_string()));
    }
    if por_conta.is_empty() {
        return HashMap::new();
    }

    let contas_por_id: HashMap<String, Conta> = carregar_contas()
        .into_iter()
        .map(|c| (c.id.clone(), c))
        .collect();

    let mut itens: Vec<(Conta, Arc<str>, String, String)> = Vec::new();
    for (conta_id, mensagens) in por_conta {
        let Some(conta) = contas_por_id.get(&conta_id) else {
            continue;
        };
        let Ok(tok) = resolver_token(conta.clone()).await else {
            continue;
        };
        let tok: Arc<str> = Arc::from(tok);
        for (entry_id, msg_id) in mensagens {
            itens.push((conta.clone(), Arc::clone(&tok), entry_id, msg_id));
        }
    }

    if itens.is_empty() {
        return HashMap::new();
    }

    let total = itens.len();
    let sem = Arc::new(Semaphore::new(DETALHES_CONCORRENCIA));
    let graph_base: Arc<str> = Arc::from(graph_base);
    let gmail_base: Arc<str> = Arc::from(gmail_base);
    let mut tarefas = tokio::task::JoinSet::new();

    for (conta, tok, entry_id, msg_id) in itens {
        let sem = Arc::clone(&sem);
        let http = http.clone();
        let graph_base = Arc::clone(&graph_base);
        let gmail_base = Arc::clone(&gmail_base);
        tarefas.spawn(async move {
            let Ok(_permit) = sem.acquire_owned().await else {
                return None;
            };
            detalhe_com_token_em(
                &conta,
                &tok,
                &msg_id,
                max_chars,
                http.as_ref(),
                &graph_base,
                &gmail_base,
            )
            .await
            .ok()
            .map(|d| (entry_id, d))
        });
    }

    let mut out = HashMap::with_capacity(total);
    while let Some(res) = tarefas.join_next().await {
        if let Ok(Some((entry_id, d))) = res {
            out.insert(entry_id, d);
        }
    }
    out
}

pub async fn detalhes(ids: &[String], max_chars: usize) -> HashMap<String, DetailData> {
    detalhes_com(
        ids,
        max_chars,
        contas,
        |c| async move { token(&c).await },
        None,
        graph::GRAPH,
        gmail::GMAIL,
    )
    .await
}

pub async fn acao(entry_id: &str, a: &Action) -> Result<(), String> {
    let (c, id) = alvo(entry_id)?;
    let gm = c.provedor == Provedor::Gmail;
    let ch = match a {
        Action::MarkRead if gm => gmail::rotulos(&id, &[], &["UNREAD"]),
        Action::Important if gm => gmail::rotulos(&id, &["STARRED"], &[]),
        Action::MarkRead => graph::marcar_lida(&id, true),
        Action::Important => graph::sinalizar(&id, true),
        _ => return Err("Esta ação de triagem automática só existe no Outlook clássico.".into()),
    };
    chamar(&c, &ch).await.map(|_| ())
}

pub async fn tirar_sinal(entry_id: &str) -> Result<(), String> {
    let (c, id) = alvo(entry_id)?;
    let ch = match c.provedor {
        Provedor::Outlook => graph::sinalizar(&id, false),
        Provedor::Gmail => gmail::rotulos(&id, &[], &["STARRED"]),
    };
    chamar(&c, &ch).await.map(|_| ())
}

fn gmail_esta_na_lixeira(resp: &Value) -> bool {
    resp.get("labelIds")
        .and_then(Value::as_array)
        .is_some_and(|labels| labels.iter().any(|l| l.as_str() == Some("TRASH")))
}

async fn restaurar_gmail_entrada<F, Fut>(id: &str, mut exec: F) -> Result<(), String>
where
    F: FnMut(graph::Chamada) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let resp = exec(gmail::rotulos(id, &["INBOX"], &["SPAM"])).await?;
    if gmail_esta_na_lixeira(&resp) {
        let _ = exec(gmail::tirar_da_lixeira(id)).await;
    }
    Ok(())
}

pub async fn mover(entry_id: &str, pasta: graph::Pasta) -> Result<(), String> {
    use graph::Pasta;
    let (c, id) = alvo(entry_id)?;
    if c.provedor == Provedor::Outlook {
        return chamar(&c, &graph::mover(&id, pasta)).await.map(|_| ());
    }
    // Gmail: pastas são rótulos; Excluídos é a Lixeira (30 dias para voltar).
    match pasta {
        Pasta::Excluidos => chamar(&c, &gmail::lixeira(&id)).await.map(|_| ()),
        Pasta::Spam => chamar(&c, &gmail::rotulos(&id, &["SPAM"], &["INBOX"]))
            .await
            .map(|_| ()),
        Pasta::Arquivo => chamar(&c, &gmail::rotulos(&id, &[], &["INBOX"]))
            .await
            .map(|_| ()),
        Pasta::Entrada => {
            // Volta de onde estiver: remove SPAM e adiciona INBOX; só chama `untrash` se o Gmail
            // informar que a mensagem ainda tem o rótulo `TRASH`, evitando 1 POST extra por arquivada.
            restaurar_gmail_entrada(&id, |ch| {
                let conta = c.clone();
                async move { chamar(&conta, &ch).await }
            })
            .await
        }
    }
}

/// "Abrir": a mensagem no Outlook na web, pelo `webLink` que a própria Graph devolve.
pub async fn revelar(entry_id: &str) -> Result<(), String> {
    let (c, id) = alvo(entry_id)?;
    if c.provedor == Provedor::Gmail {
        crate::platform::open_url(&gmail::link(&c.email, &id));
        return Ok(());
    }
    let v = chamar(&c, &graph::link(&id)).await?;
    let link = v.get("webLink").and_then(Value::as_str).unwrap_or("");
    if !link_seguro(link) {
        return Err("A Microsoft não devolveu um link do Outlook para esta mensagem.".into());
    }
    crate::platform::open_url(link);
    Ok(())
}

fn link_seguro(link: &str) -> bool {
    [
        "https://outlook.live.com/",
        "https://outlook.office.com/",
        "https://outlook.office365.com/",
    ]
    .iter()
    .any(|p| link.starts_with(p))
}

pub fn url_rascunho_segura(url: &str) -> bool {
    link_seguro(url) || url.starts_with("https://mail.google.com/mail/")
}

fn url_do_rascunho(
    c: &Conta,
    resposta_api: &Value,
    thread_fallback: Option<&str>,
) -> Option<String> {
    match c.provedor {
        Provedor::Outlook => resposta_api
            .get("webLink")
            .and_then(Value::as_str)
            .filter(|u| link_seguro(u))
            .map(str::to_string),
        Provedor::Gmail => {
            let thread_id = resposta_api
                .pointer("/message/threadId")
                .and_then(Value::as_str)
                .or(thread_fallback);
            let message_id = resposta_api.pointer("/message/id").and_then(Value::as_str);
            Some(gmail::link_rascunho(&c.email, thread_id, message_id))
        }
    }
}

pub async fn rascunho(req: &DraftRequest) -> Result<DraftResult, String> {
    let resposta = req
        .reply_to_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (c, ch, thread_fallback) = match resposta {
        Some(rid) => {
            let (c, id) = alvo(rid)?;
            let (ch, thread_id) = match c.provedor {
                Provedor::Outlook => (graph::rascunho_resposta(&id, &req.body), None),
                Provedor::Gmail => rascunho_resposta_gmail(&c, &id, req).await?,
            };
            (c, ch, thread_id)
        }
        None => {
            let c = contas()
                .into_iter()
                .next()
                .ok_or("Nenhuma conta conectada para salvar o rascunho.")?;
            let ch = match c.provedor {
                Provedor::Outlook => graph::rascunho_novo(&req.to, &req.subject, &req.body),
                Provedor::Gmail => gmail::rascunho(
                    &gmail::montar_rfc822(&req.to, &req.subject, &req.body, None),
                    None,
                ),
            };
            (c, ch, None)
        }
    };
    let criado = chamar(&c, &ch).await?;
    let mut web_url = url_do_rascunho(&c, &criado, thread_fallback.as_deref());
    if web_url.is_none() && c.provedor == Provedor::Outlook {
        if let Some(draft_id) = criado
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            if let Ok(v) = chamar(&c, &graph::link(draft_id)).await {
                web_url = v
                    .get("webLink")
                    .and_then(Value::as_str)
                    .filter(|u| link_seguro(u))
                    .map(str::to_string);
            }
        }
        if web_url.is_none() {
            web_url = Some("https://outlook.live.com/mail/0/drafts".to_string());
        }
    }
    Ok(DraftResult {
        saved: true,
        provider: STORE.into(),
        compose_id: None,
        opened_window: false,
        note: format!(
            "Rascunho salvo em Rascunhos de {} para você revisar. Nada foi enviado.",
            c.email
        ),
        web_url,
    })
}

pub fn mime_do_arquivo(nome: &str) -> &'static str {
    let ext = std::path::Path::new(nome)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("pdf") => "application/pdf",
        Some("txt") => "text/plain",
        Some("csv") => "text/csv",
        Some("json") => "application/json",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("zip") => "application/zip",
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("xlsx") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        _ => "application/octet-stream",
    }
}

async fn rascunho_com_anexo_com<FC, FT, Fut>(
    arquivo: &std::path::Path,
    assunto: &str,
    carregar_contas: FC,
    resolver_token: FT,
    http: Option<&reqwest::Client>,
    graph_base: &str,
    gmail_base: &str,
) -> Result<DraftResult, String>
where
    FC: FnOnce() -> Vec<Conta>,
    FT: FnOnce(Conta) -> Fut,
    Fut: Future<Output = Result<String, String>>,
{
    let meta = std::fs::metadata(arquivo)
        .map_err(|e| format!("Não foi possível ler o arquivo para anexar: {e}"))?;
    if meta.len() > MAX_ANEXO_RASCUNHO as u64 {
        return Err(
            "O arquivo passa de 3 MB (limite de anexo para rascunho direto). Anexe direto no Outlook ou Gmail."
                .into(),
        );
    }
    let bytes = std::fs::read(arquivo)
        .map_err(|e| format!("Não foi possível ler o arquivo para anexar: {e}"))?;
    if bytes.len() > MAX_ANEXO_RASCUNHO {
        return Err(
            "O arquivo passa de 3 MB (limite de anexo para rascunho direto). Anexe direto no Outlook ou Gmail."
                .into(),
        );
    }
    let nome_anexo = arquivo
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "anexo".into());
    let mime = mime_do_arquivo(&nome_anexo);

    let c = carregar_contas().into_iter().next().ok_or_else(|| {
        "Nenhuma conta conectada para salvar o rascunho. Conecte o Outlook ou Gmail em E-mail → Contas conectadas."
            .to_string()
    })?;
    let ch = match c.provedor {
        Provedor::Outlook => {
            graph::rascunho_novo_com_anexo("", assunto, "", &nome_anexo, mime, &bytes)
        }
        Provedor::Gmail => {
            let raw = gmail::montar_rfc822_com_anexo("", assunto, "", &nome_anexo, mime, &bytes);
            gmail::rascunho(&raw, None)
        }
    };
    let tok = resolver_token(c.clone()).await?;
    match (c.provedor, http) {
        (Provedor::Outlook, Some(client)) => {
            graph::executar_em(client, graph_base, &tok, &ch).await?
        }
        (Provedor::Outlook, None) => graph::executar(&tok, &ch).await?,
        (Provedor::Gmail, Some(client)) => {
            gmail::executar_em(client, gmail_base, &tok, &ch).await?
        }
        (Provedor::Gmail, None) => gmail::executar(&tok, &ch).await?,
    };
    Ok(DraftResult {
        saved: true,
        provider: STORE.into(),
        compose_id: None,
        opened_window: false,
        web_url: None,
        note: format!(
            "Rascunho com anexo salvo em Rascunhos de {} para você revisar. Nada foi enviado.",
            c.email
        ),
    })
}

/// Cria um rascunho com um arquivo anexado na primeira conta conectada (Outlook ou Gmail). Nunca envia.
pub async fn rascunho_com_anexo(
    arquivo: &std::path::Path,
    assunto: &str,
) -> Result<DraftResult, String> {
    rascunho_com_anexo_com(
        arquivo,
        assunto,
        contas,
        |c| async move { token(&c).await },
        None,
        graph::GRAPH,
        gmail::GMAIL,
    )
    .await
}

/// Resposta no Gmail: mesma conversa (`threadId`), `In-Reply-To` e "Re:" no assunto do original.
async fn rascunho_resposta_gmail(
    c: &Conta,
    id: &str,
    req: &DraftRequest,
) -> Result<(graph::Chamada, Option<String>), String> {
    let orig = chamar(c, &gmail::cabecalhos(id)).await?;
    let thread = orig
        .get("threadId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let de = gmail::cabecalho(&orig, "From")
        .map(|f| gmail::remetente(f).1)
        .unwrap_or_default();
    let para = if req.to.trim().is_empty() {
        de
    } else {
        req.to.clone()
    };
    let assunto_orig =
        gmail::decodificar_cabecalho(gmail::cabecalho(&orig, "Subject").unwrap_or(""));
    let assunto = if !req.subject.trim().is_empty() {
        req.subject.clone()
    } else if assunto_orig.to_ascii_lowercase().starts_with("re:") {
        assunto_orig.to_string()
    } else {
        format!("Re: {assunto_orig}")
    };
    let raw = gmail::montar_rfc822(
        &para,
        &assunto,
        &req.body,
        gmail::cabecalho(&orig, "Message-ID"),
    );
    Ok((gmail::rascunho(&raw, thread.as_deref()), thread))
}

pub async fn status() -> MailCraftStatus {
    let lista = contas();
    let mut erro = None;
    for c in &lista {
        if let Err(e) = token(c).await {
            erro = Some(e);
        }
    }
    MailCraftStatus {
        connected: !lista.is_empty() && erro.is_none(),
        mode: STORE.into(),
        endpoint: "Microsoft Graph e Gmail API".into(),
        key_found: !lista.is_empty(),
        key_path: None,
        accounts: lista.len(),
        mailbox_state: if lista.is_empty() {
            "sem contas".into()
        } else {
            "ok".into()
        },
        error: if lista.is_empty() {
            Some("Nenhuma conta conectada.".into())
        } else {
            erro
        },
    }
}

// ── Comandos do Hub ───────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EstadoContas {
    pub contas: Vec<Conta>,
    /// O ID do aplicativo da Microsoft já foi informado (não é segredo; não vai inteiro para a tela).
    pub ms_client_id: Option<String>,
}

fn previa(id: &str) -> String {
    format!("{}…", id.chars().take(8).collect::<String>())
}

#[tauri::command]
pub fn mail_contas() -> EstadoContas {
    EstadoContas {
        contas: contas(),
        ms_client_id: read_internal(KEY_MS_CLIENT)
            .ok()
            .flatten()
            .map(|s| previa(&s)),
    }
}

/// Só um login que deu certo pode mudar o ID do aplicativo salvo: login cancelado ou com erro sai
/// aqui, antes de `gravar` rodar.
fn ao_concluir_login<T, R>(
    entrou: Result<T, String>,
    gravar: impl FnOnce(T) -> Result<R, String>,
) -> Result<R, String> {
    gravar(entrou?)
}

/// Contas de antes do ID por conta não têm o campo: herdam o ID que estava salvo quando entraram.
fn herdar_id_antigo(lista: &mut [Conta], anterior: Option<&str>) {
    let Some(anterior) = anterior else { return };
    for c in lista
        .iter_mut()
        .filter(|c| c.provedor == Provedor::Outlook && c.client_id.is_empty())
    {
        c.client_id = anterior.to_string();
    }
}

/// Abre o login da Microsoft no navegador e, ao voltar, guarda a conta. `client_id` vazio usa o já salvo.
#[tauri::command]
pub async fn mail_conectar_outlook(client_id: Option<String>) -> Result<Conta, String> {
    let client_id = match client_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => oauth::validar_client_id(raw)?,
        None => ms_client_id()?,
    };
    let entrada = async {
        let t = oauth::entrar(&client_id, crate::platform::open_url).await?;
        let eu = graph::executar(&t.access_token, &graph::eu()).await?;
        Ok::<_, String>((t, eu))
    }
    .await;
    ao_concluir_login(entrada, |(t, eu)| {
        let email = graph::email_de(&eu).ok_or("A Microsoft não informou o e-mail da conta.")?;
        let nome = eu
            .get("displayName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let mut lista = contas();
        let anterior = read_internal(KEY_MS_CLIENT)?.filter(|s| !s.is_empty());
        herdar_id_antigo(&mut lista, anterior.as_deref());
        let existente = lista
            .iter()
            .position(|c| c.provedor == Provedor::Outlook && c.email.eq_ignore_ascii_case(&email));
        let id = match existente {
            Some(i) => lista[i].id.clone(),
            None => novo_id_conta()?,
        };
        guardar_tokens(&id, &t)?;
        let conta = Conta {
            id,
            provedor: Provedor::Outlook,
            email,
            nome,
            conectada_em: now_utc_ms(),
            client_id: client_id.clone(),
        };
        match existente {
            Some(i) => lista[i] = conta.clone(),
            None => lista.push(conta.clone()),
        }
        salvar_contas(&lista)?;
        // Só agora o ID vira o salvo (o que o formulário mostra e o que contas sem ID herdam).
        set_internal(KEY_MS_CLIENT, &client_id)?;
        Ok(conta)
    })
}

/// Liga o Gmail: o login Google de sempre, pedindo também o Gmail. O Client ID é o mesmo da Agenda.
#[tauri::command]
pub async fn mail_conectar_gmail(app: tauri::AppHandle) -> Result<Conta, String> {
    let email = crate::google::sign_in_gmail().await?;
    let mut lista = contas();
    let existente = lista
        .iter()
        .position(|c| c.provedor == Provedor::Gmail && c.email.eq_ignore_ascii_case(&email));
    let id = match existente {
        Some(i) => lista[i].id.clone(),
        None => novo_id_conta()?,
    };
    let conta = Conta {
        id,
        provedor: Provedor::Gmail,
        email,
        nome: String::new(),
        conectada_em: now_utc_ms(),
        client_id: String::new(),
    };
    match existente {
        Some(i) => lista[i] = conta.clone(),
        None => lista.push(conta.clone()),
    }
    salvar_contas(&lista)?;
    crate::google::notify_agenda_changed(&app);
    Ok(conta)
}

/// Esquece a conta: apaga os tokens do Credential Manager e tira da lista. A conta em si não muda.
/// No Gmail o login Google continua (a Agenda e o backup usam o mesmo); só o Lumen para de ler a caixa.
#[tauri::command]
pub fn mail_desconectar(id: String) -> Result<EstadoContas, String> {
    let mut lista = contas();
    let antes = lista.len();
    lista.retain(|c| c.id != id);
    if lista.len() == antes {
        return Err("Conta não encontrada.".into());
    }
    apagar_tokens(&id);
    salvar_contas(&lista)?;
    Ok(mail_contas())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn id_composto_ida_e_volta() {
        let gm = id_composto(Provedor::Gmail, "0123456789abcdef", "18c2a");
        assert_eq!(
            separar_id(&gm),
            Some((Provedor::Gmail, "0123456789abcdef", "18c2a"))
        );
        let id = id_composto(Provedor::Outlook, "0123456789abcdef", "AAk/x:=");
        assert_eq!(id, "ms:0123456789abcdef:AAk/x:=");
        assert_eq!(
            separar_id(&id),
            Some((Provedor::Outlook, "0123456789abcdef", "AAk/x:="))
        );
        assert!(e_nativo(&id));
    }

    #[test]
    fn ids_do_mailcraft_e_do_outlook_classico_nao_sao_nativos() {
        for id in [
            "123",
            "00000000ABCDEF",
            "ms:curto:x",
            "ms:0123456789abcdef:",
            "gx:0123456789abcdef:x",
        ] {
            assert!(!e_nativo(id), "{id}");
        }
    }

    #[test]
    fn datas() {
        let ms = iso_para_ms("2026-12-12T02:15:25Z").unwrap();
        assert_eq!(hora_local(ms, -180), "2026-12-11 23:15");
        assert_eq!(hora_local(ms, 0), "2026-12-12 02:15");
        assert!(iso_para_ms("2026-13-01T00:00:00Z").is_none());
        assert_eq!(hora_local(0, 0), "");
    }

    #[test]
    fn busca_vira_kql() {
        assert_eq!(kql(""), "");
        let k = kql("from:ana boleto");
        assert!(k.contains("from:ana") && k.contains("boleto"), "{k}");
    }

    fn conta_teste(client_id: &str) -> Conta {
        Conta {
            id: "0123456789abcdef".into(),
            provedor: Provedor::Outlook,
            email: "eu@sintetico.test".into(),
            nome: String::new(),
            conectada_em: 0,
            client_id: client_id.into(),
        }
    }

    #[test]
    fn login_cancelado_nao_troca_o_id_em_uso() {
        let mut gravou = false;
        let cancelado = ao_concluir_login::<(), ()>(Err("Login cancelado.".into()), |_| {
            gravou = true;
            Ok(())
        });
        assert!(cancelado.is_err());
        assert!(
            !gravou,
            "login cancelado não pode gravar o ID do aplicativo"
        );

        let ok = ao_concluir_login(Ok(7), |x| {
            gravou = true;
            Ok(x)
        });
        assert_eq!(ok, Ok(7));
        assert!(gravou);
    }

    #[test]
    fn conta_antiga_herda_o_id_salvo_e_as_novas_mantem_o_proprio() {
        let mut lista = vec![conta_teste(""), conta_teste("outro-id-0000")];
        herdar_id_antigo(&mut lista, Some("id-antigo-0000"));
        assert_eq!(lista[0].client_id, "id-antigo-0000");
        assert_eq!(lista[1].client_id, "outro-id-0000");
        herdar_id_antigo(&mut lista, None);
        assert_eq!(lista[0].client_id, "id-antigo-0000");
    }

    #[test]
    fn conta_de_antes_carrega_sem_o_campo() {
        let antiga =
            br#"{"id":"0123456789abcdef","provedor":"outlook","email":"eu@sintetico.test"}"#;
        let c: Conta = serde_json::from_slice(antiga).unwrap();
        assert_eq!(c.client_id, "");
    }

    #[test]
    fn so_abre_link_do_outlook() {
        assert!(link_seguro("https://outlook.live.com/owa/?ItemID=x"));
        assert!(!link_seguro("https://exemplo.test/owa"));
        assert!(!link_seguro("javascript:alert(1)"));
        assert!(url_rascunho_segura(
            "https://mail.google.com/mail/u/eu%40gmail.test/#all/t1"
        ));
        assert!(url_rascunho_segura(
            "https://outlook.live.com/mail/0/drafts"
        ));
        assert!(!url_rascunho_segura("https://exemplo.test/mail"));
    }

    #[test]
    fn url_do_rascunho_para_outlook_e_gmail() {
        let outlook = conta_provedor("0123456789abcdef", Provedor::Outlook, "eu@outlook.test");
        let resp_ms = serde_json::json!({
            "id": "draft1",
            "webLink": "https://outlook.live.com/owa/?ItemID=draft1"
        });
        assert_eq!(
            url_do_rascunho(&outlook, &resp_ms, None).as_deref(),
            Some("https://outlook.live.com/owa/?ItemID=draft1")
        );
        // Link de domínio desconhecido é rejeitado.
        let resp_ms_inseguro = serde_json::json!({
            "id": "draft1",
            "webLink": "https://evil.test/draft1"
        });
        assert_eq!(url_do_rascunho(&outlook, &resp_ms_inseguro, None), None);

        let gmail = conta_provedor("fedcba9876543210", Provedor::Gmail, "eu@gmail.test");
        let resp_gm = serde_json::json!({
            "id": "r1",
            "message": { "id": "m1", "threadId": "t99" }
        });
        assert_eq!(
            url_do_rascunho(&gmail, &resp_gm, None).as_deref(),
            Some("https://mail.google.com/mail/u/eu%40gmail.test/#all/t99")
        );
        // Sem threadId (rascunho novo), abre em #drafts/{message.id}.
        let resp_gm_novo = serde_json::json!({
            "id": "r2",
            "message": { "id": "m2" }
        });
        assert_eq!(
            url_do_rascunho(&gmail, &resp_gm_novo, None).as_deref(),
            Some("https://mail.google.com/mail/u/eu%40gmail.test/#drafts/m2")
        );
    }

    #[tokio::test]
    async fn retry_401_invalida_cache_forca_refresh_uma_vez_e_nao_repete_em_500() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        // 1. 401 no token em cache -> força refresh -> 2ª tentativa usa token novo e dá Ok.
        let refresh_calls = Arc::new(AtomicUsize::new(0));
        let exec_calls = Arc::new(AtomicUsize::new(0));
        let rc = Arc::clone(&refresh_calls);
        let ec = Arc::clone(&exec_calls);
        let res = executar_com_retry_401(
            move |forcar| {
                let rc = Arc::clone(&rc);
                async move {
                    if forcar {
                        rc.fetch_add(1, Ordering::SeqCst);
                        Ok("tok-novo".to_string())
                    } else {
                        Ok("tok-velho".to_string())
                    }
                }
            },
            move |tok| {
                let ec = Arc::clone(&ec);
                async move {
                    ec.fetch_add(1, Ordering::SeqCst);
                    if tok == "tok-velho" {
                        Err(graph::ERRO_401.to_string())
                    } else {
                        Ok(format!("ok:{tok}"))
                    }
                }
            },
        )
        .await;
        assert_eq!(res, Ok("ok:tok-novo".to_string()));
        assert_eq!(refresh_calls.load(Ordering::SeqCst), 1);
        assert_eq!(exec_calls.load(Ordering::SeqCst), 2);

        // 2. 401 persistente (Gmail) -> tenta refresh só 1 vez e devolve erro sem loop.
        let refresh_calls = Arc::new(AtomicUsize::new(0));
        let exec_calls = Arc::new(AtomicUsize::new(0));
        let rc = Arc::clone(&refresh_calls);
        let ec = Arc::clone(&exec_calls);
        let res = executar_com_retry_401(
            move |forcar| {
                let rc = Arc::clone(&rc);
                async move {
                    if forcar {
                        rc.fetch_add(1, Ordering::SeqCst);
                    }
                    Ok("tok".to_string())
                }
            },
            move |_| {
                let ec = Arc::clone(&ec);
                async move {
                    ec.fetch_add(1, Ordering::SeqCst);
                    Err::<(), String>(gmail::ERRO_401.to_string())
                }
            },
        )
        .await;
        assert!(res.is_err());
        assert_eq!(refresh_calls.load(Ordering::SeqCst), 1);
        assert_eq!(exec_calls.load(Ordering::SeqCst), 2);

        // 3. Erro 500 não dispara refresh.
        let refresh_calls = Arc::new(AtomicUsize::new(0));
        let rc = Arc::clone(&refresh_calls);
        let res = executar_com_retry_401(
            move |forcar| {
                let rc = Arc::clone(&rc);
                async move {
                    if forcar {
                        rc.fetch_add(1, Ordering::SeqCst);
                    }
                    Ok("tok".to_string())
                }
            },
            |_| async move { Err::<(), String>("Microsoft Graph (500): erro interno".into()) },
        )
        .await;
        assert!(res.is_err());
        assert_eq!(refresh_calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn listar_propaga_erro_parcial_quando_outlook_ou_gmail_falha() {
        let contas_lista = vec![
            conta_provedor("0123456789abcdef", Provedor::Outlook, "eu@outlook.test"),
            conta_provedor("fedcba9876543210", Provedor::Gmail, "eu@gmail.test"),
        ];
        // Outlook ok, Gmail falha -> deve retornar Err indicando a conta que falhou.
        let res = listar_contas_com(
            &contas_lista,
            20,
            Filter::All,
            1_797_041_725_000,
            -180,
            |c, _, _| {
                let provedor = c.provedor;
                async move {
                    if provedor == Provedor::Gmail {
                        Err("O Google recusou o acesso ao Gmail.".into())
                    } else {
                        Ok(LeituraConta {
                            mensagens: vec![],
                            nao_lidas: 1,
                            total_reportado: 1,
                            descadastros: Vec::new(),
                        })
                    }
                }
            },
        )
        .await;
        let err = res.expect_err("falha parcial do Gmail não pode virar Ok");
        assert!(err.contains("eu@gmail.test"), "{err}");

        // Gmail ok, Outlook falha -> também deve retornar Err.
        let res2 = listar_contas_com(
            &contas_lista,
            20,
            Filter::All,
            1_797_041_725_000,
            -180,
            |c, _, _| {
                let provedor = c.provedor;
                async move {
                    if provedor == Provedor::Outlook {
                        Err("O login de eu@outlook.test venceu.".into())
                    } else {
                        Ok(LeituraConta {
                            mensagens: vec![],
                            nao_lidas: 2,
                            total_reportado: 2,
                            descadastros: Vec::new(),
                        })
                    }
                }
            },
        )
        .await;
        let err2 = res2.expect_err("falha parcial do Outlook não pode virar Ok");
        assert!(err2.contains("eu@outlook.test"), "{err2}");
    }

    #[tokio::test]
    async fn listar_filtro_hoje_usa_meia_noite_do_fuso_local() {
        // 2026-12-12T02:15:25Z == 2026-12-11 23:15:25 em Brasília (UTC-3, offset -180).
        // Meia-noite local é 2026-12-11T03:00:00Z (1_796_958_000_000 ms).
        let agora_utc = iso_para_ms("2026-12-12T02:15:25Z").unwrap();
        let esperado_corte = iso_para_ms("2026-12-11T03:00:00Z").unwrap();
        let contas_lista = vec![conta_provedor(
            "0123456789abcdef",
            Provedor::Outlook,
            "eu@outlook.test",
        )];
        let visto_recorte = Arc::new(std::sync::Mutex::new(None::<graph::Recorte>));
        let vr = Arc::clone(&visto_recorte);
        let msg_ontem_local = super::super::outlook::Message {
            entry_id: "ms:0123456789abcdef:ontem".into(),
            store_id: STORE.into(),
            account: "eu@outlook.test".into(),
            sender_name: "Ana".into(),
            address: "ana@sintetico.test".into(),
            subject: "Ontem 23h50 local".into(),
            date: iso_para_ms("2026-12-11T02:50:00Z").unwrap(),
            unread: true,
            flagged: false,
            local: String::new(),
        };
        let msg_hoje_local = super::super::outlook::Message {
            entry_id: "ms:0123456789abcdef:hoje".into(),
            store_id: STORE.into(),
            account: "eu@outlook.test".into(),
            sender_name: "Beto".into(),
            address: "beto@sintetico.test".into(),
            subject: "Hoje 00h10 local".into(),
            date: iso_para_ms("2026-12-11T03:10:00Z").unwrap(),
            unread: true,
            flagged: false,
            local: String::new(),
        };
        let listing = listar_contas_com(
            &contas_lista,
            20,
            Filter::Today,
            agora_utc,
            -180,
            move |_, corte, recorte| {
                assert_eq!(corte, esperado_corte);
                *vr.lock().unwrap() = Some(recorte.clone());
                let msgs = vec![msg_ontem_local.clone(), msg_hoje_local.clone()];
                async move {
                    Ok(LeituraConta {
                        mensagens: msgs,
                        nao_lidas: 2,
                        total_reportado: 2,
                        descadastros: Vec::new(),
                    })
                }
            },
        )
        .await
        .unwrap();
        assert_eq!(
            *visto_recorte.lock().unwrap(),
            Some(graph::Recorte::DesdeHoje(
                "2026-12-11T03:00:00Z".to_string()
            ))
        );
        assert_eq!(listing.messages.len(), 1);
        assert_eq!(listing.messages[0].entry_id, "ms:0123456789abcdef:hoje");
    }

    struct MockStats {
        tcp_connections: std::sync::atomic::AtomicUsize,
        total_requests: std::sync::atomic::AtomicUsize,
        count_requests: std::sync::atomic::AtomicUsize,
        in_flight: std::sync::atomic::AtomicUsize,
        peak_in_flight: std::sync::atomic::AtomicUsize,
    }

    impl MockStats {
        fn new() -> Self {
            Self {
                tcp_connections: std::sync::atomic::AtomicUsize::new(0),
                total_requests: std::sync::atomic::AtomicUsize::new(0),
                count_requests: std::sync::atomic::AtomicUsize::new(0),
                in_flight: std::sync::atomic::AtomicUsize::new(0),
                peak_in_flight: std::sync::atomic::AtomicUsize::new(0),
            }
        }
    }

    async fn iniciar_mock_http(
        latencia: std::time::Duration,
    ) -> (String, Arc<MockStats>, tokio::task::JoinHandle<()>) {
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use base64::Engine;
        use std::sync::atomic::Ordering;
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("local_addr");
        let stats = Arc::new(MockStats::new());
        let stats_srv = Arc::clone(&stats);

        let handle = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                stats_srv.tcp_connections.fetch_add(1, Ordering::SeqCst);
                let stats_conn = Arc::clone(&stats_srv);
                tokio::spawn(async move {
                    let mut reader = BufReader::new(stream);
                    loop {
                        let mut req_line = String::new();
                        match reader.read_line(&mut req_line).await {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {}
                        }
                        let path = req_line.split_whitespace().nth(1).unwrap_or("").to_string();
                        let mut content_len = 0usize;
                        let mut close = false;
                        loop {
                            let mut line = String::new();
                            match reader.read_line(&mut line).await {
                                Ok(0) | Err(_) => {
                                    close = true;
                                    break;
                                }
                                Ok(_) => {
                                    if line == "\r\n" || line == "\n" {
                                        break;
                                    }
                                    if let Some((k, v)) = line.split_once(':') {
                                        if k.eq_ignore_ascii_case("content-length") {
                                            content_len = v.trim().parse().unwrap_or(0);
                                        } else if k.eq_ignore_ascii_case("connection")
                                            && v.trim().eq_ignore_ascii_case("close")
                                        {
                                            close = true;
                                        }
                                    }
                                }
                            }
                        }
                        if content_len > 0 {
                            let mut body_buf = vec![0u8; content_len];
                            if reader.read_exact(&mut body_buf).await.is_err() {
                                break;
                            }
                        }

                        let ativos = stats_conn.in_flight.fetch_add(1, Ordering::SeqCst) + 1;
                        stats_conn
                            .peak_in_flight
                            .fetch_max(ativos, Ordering::SeqCst);
                        stats_conn.total_requests.fetch_add(1, Ordering::SeqCst);

                        if !latencia.is_zero() {
                            tokio::time::sleep(latencia).await;
                        }

                        stats_conn.in_flight.fetch_sub(1, Ordering::SeqCst);

                        let rota = path.split('?').next().unwrap_or(&path);
                        let (status, body) = if rota == "/me/mailFolders/inbox/messages" {
                            (
                                "200 OK",
                                serde_json::json!({
                                    "value": [
                                        {
                                            "id": "ms1",
                                            "subject": "Assunto Outlook 1",
                                            "from": {
                                                "emailAddress": {
                                                    "name": "Ana",
                                                    "address": "ana@sintetico.test"
                                                }
                                            },
                                            "receivedDateTime": "2026-12-12T12:00:00Z",
                                            "isRead": false,
                                            "flag": { "flagStatus": "notFlagged" }
                                        },
                                        {
                                            "id": "ms2",
                                            "subject": "Assunto Outlook 2",
                                            "from": {
                                                "emailAddress": {
                                                    "name": "Beto",
                                                    "address": "beto@sintetico.test"
                                                }
                                            },
                                            "receivedDateTime": "2026-12-12T11:00:00Z",
                                            "isRead": true,
                                            "flag": { "flagStatus": "flagged" }
                                        }
                                    ]
                                })
                                .to_string(),
                            )
                        } else if rota == "/me/mailFolders/inbox" {
                            stats_conn.count_requests.fetch_add(1, Ordering::SeqCst);
                            (
                                "200 OK",
                                serde_json::json!({
                                    "unreadItemCount": 5,
                                    "totalItemCount": 42
                                })
                                .to_string(),
                            )
                        } else if rota == "/users/me/messages" {
                            (
                                "200 OK",
                                serde_json::json!({
                                    "messages": [
                                        { "id": "gm1" },
                                        { "id": "gm2" }
                                    ]
                                })
                                .to_string(),
                            )
                        } else if rota == "/users/me/labels/INBOX" {
                            stats_conn.count_requests.fetch_add(1, Ordering::SeqCst);
                            (
                                "200 OK",
                                serde_json::json!({
                                    "messagesUnread": 7,
                                    "messagesTotal": 55
                                })
                                .to_string(),
                            )
                        } else if let Some(rest) = rota.strip_prefix("/me/messages/") {
                            if let Some(id) = rest.strip_suffix("/attachments") {
                                if id.contains("anexo-erro") {
                                    (
                                        "500 Internal Server Error",
                                        r#"{"error":{"message":"falha anexo"}}"#.to_string(),
                                    )
                                } else {
                                    (
                                        "200 OK",
                                        format!(
                                            r#"{{"value":[{{"name":"fatura-{id}.pdf"}},{{"name":"recibo.txt"}}]}}"#
                                        ),
                                    )
                                }
                            } else if rest.contains("erro-500") {
                                (
                                    "500 Internal Server Error",
                                    r#"{"error":{"message":"falha outlook"}}"#.to_string(),
                                )
                            } else {
                                let tem_anexo =
                                    rest.contains("com-anexo") || rest.contains("anexo-erro");
                                (
                                    "200 OK",
                                    serde_json::json!({
                                        "body": { "content": format!("Corpo Outlook {rest}") },
                                        "hasAttachments": tem_anexo
                                    })
                                    .to_string(),
                                )
                            }
                        } else if let Some(id) = rota.strip_prefix("/users/me/messages/") {
                            if id.contains("erro500") {
                                (
                                    "500 Internal Server Error",
                                    r#"{"error":{"message":"falha gmail"}}"#.to_string(),
                                )
                            } else if path.contains("format=metadata") {
                                (
                                    "200 OK",
                                    serde_json::json!({
                                        "id": id,
                                        "labelIds": ["INBOX", "UNREAD"],
                                        "internalDate": "1797073200000",
                                        "payload": {
                                            "headers": [
                                                { "name": "From", "value": "Clara <clara@sintetico.test>" },
                                                { "name": "Subject", "value": format!("Assunto Gmail {id}") }
                                            ]
                                        }
                                    })
                                    .to_string(),
                                )
                            } else {
                                let texto = format!("Corpo Gmail {id}");
                                let b64 = URL_SAFE_NO_PAD.encode(texto.as_bytes());
                                (
                                    "200 OK",
                                    serde_json::json!({
                                        "payload": {
                                            "mimeType": "text/plain",
                                            "body": { "data": b64 }
                                        }
                                    })
                                    .to_string(),
                                )
                            }
                        } else {
                            (
                                "404 Not Found",
                                r#"{"error":{"message":"nao encontrado"}}"#.to_string(),
                            )
                        };

                        let resp = format!(
                            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{body}",
                            body.len()
                        );
                        if reader.get_mut().write_all(resp.as_bytes()).await.is_err() {
                            break;
                        }
                        if close {
                            break;
                        }
                    }
                });
            }
        });

        (format!("http://{addr}"), stats, handle)
    }

    fn conta_provedor(id: &str, provedor: Provedor, email: &str) -> Conta {
        Conta {
            id: id.into(),
            provedor,
            email: email.into(),
            nome: String::new(),
            conectada_em: 0,
            client_id: String::new(),
        }
    }

    #[tokio::test]
    async fn detalhes_agrupa_contas_reusa_conexoes_e_limita_concorrencia() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::time::Duration;

        let (base_url, stats, server) = iniciar_mock_http(Duration::from_millis(15)).await;
        let url = reqwest::Url::parse(&base_url).unwrap();
        let http = crate::net::client(&url, Duration::from_secs(10)).unwrap();

        let ms_id = "0123456789abcdef";
        let gm_id = "fedcba9876543210";
        let falha_tok_id = "aaaaaaaaaaaaaaaa";
        let contas_lista = vec![
            conta_provedor(ms_id, Provedor::Outlook, "ms@sintetico.test"),
            conta_provedor(gm_id, Provedor::Gmail, "gm@sintetico.test"),
            conta_provedor(falha_tok_id, Provedor::Outlook, "vencida@sintetico.test"),
        ];

        let mut ids = Vec::new();
        for i in 0..12 {
            let msg = if i % 4 == 0 {
                format!("m{i}-com-anexo")
            } else {
                format!("m{i}")
            };
            ids.push(id_composto(Provedor::Outlook, ms_id, &msg));
        }
        for i in 0..12 {
            ids.push(id_composto(Provedor::Gmail, gm_id, &format!("g{i}")));
        }
        // Duplicatas não devem gerar pedidos HTTP extras.
        ids.push(id_composto(Provedor::Outlook, ms_id, "m0-com-anexo"));
        ids.push(id_composto(Provedor::Gmail, gm_id, "g0"));
        // Casos de borda: anexo falha (volta corpo), mensagem 500, id inválido, conta desconectada, token falha.
        let id_anexo_erro = id_composto(Provedor::Outlook, ms_id, "m-anexo-erro");
        let id_ms_500 = id_composto(Provedor::Outlook, ms_id, "m-erro-500");
        let id_gm_500 = id_composto(Provedor::Gmail, gm_id, "gerro500");
        let id_invalido = "nao-e-nativo".to_string();
        let id_desconectada = id_composto(Provedor::Outlook, "1111111111111111", "x1");
        let id_token_falha = id_composto(Provedor::Outlook, falha_tok_id, "x2");
        ids.extend([
            id_anexo_erro.clone(),
            id_ms_500.clone(),
            id_gm_500.clone(),
            id_invalido.clone(),
            id_desconectada.clone(),
            id_token_falha.clone(),
        ]);

        let contas_chamadas = Arc::new(AtomicUsize::new(0));
        let tokens_por_conta: Arc<std::sync::Mutex<HashMap<String, usize>>> =
            Arc::new(std::sync::Mutex::new(HashMap::new()));

        let cc = Arc::clone(&contas_chamadas);
        let tc = Arc::clone(&tokens_por_conta);
        let res = detalhes_com(
            &ids,
            4000,
            move || {
                cc.fetch_add(1, Ordering::SeqCst);
                contas_lista
            },
            move |c| {
                let tc = Arc::clone(&tc);
                async move {
                    *tc.lock().unwrap().entry(c.id.clone()).or_insert(0) += 1;
                    if c.id == falha_tok_id {
                        Err("token expirado".into())
                    } else {
                        Ok(format!("tok-{}", c.id))
                    }
                }
            },
            Some(http),
            &base_url,
            &base_url,
        )
        .await;

        server.abort();

        // 12 Outlook + 12 Gmail + 1 Outlook com falha de anexo = 25 resultados válidos.
        assert_eq!(res.len(), 25);
        assert_eq!(contas_chamadas.load(Ordering::SeqCst), 1);

        let token_counts = tokens_por_conta.lock().unwrap();
        assert_eq!(token_counts.get(ms_id).copied(), Some(1));
        assert_eq!(token_counts.get(gm_id).copied(), Some(1));
        assert_eq!(token_counts.get(falha_tok_id).copied(), Some(1));

        // Outlook com hasAttachments: true popula anexos.
        let com_anexo = res
            .get(&id_composto(Provedor::Outlook, ms_id, "m0-com-anexo"))
            .expect("m0-com-anexo");
        assert_eq!(com_anexo.text, "Corpo Outlook m0-com-anexo");
        assert_eq!(
            com_anexo.attachments,
            vec!["fatura-m0-com-anexo.pdf", "recibo.txt"]
        );

        // Falha ao ler anexos cai em Value::Null e devolve o texto.
        let anexo_erro = res.get(&id_anexo_erro).expect("anexo-erro");
        assert_eq!(anexo_erro.text, "Corpo Outlook m-anexo-erro");
        assert!(anexo_erro.attachments.is_empty());

        // Mensagens com erro/inválidas/desconectadas/sem token são puladas sem abortar as demais.
        assert!(!res.contains_key(&id_ms_500));
        assert!(!res.contains_key(&id_gm_500));
        assert!(!res.contains_key(&id_invalido));
        assert!(!res.contains_key(&id_desconectada));
        assert!(!res.contains_key(&id_token_falha));

        // Concorrência limitada entre 2 e DETALHES_CONCORRENCIA.
        let pico = stats.peak_in_flight.load(Ordering::SeqCst);
        assert!(
            (2..=DETALHES_CONCORRENCIA).contains(&pico),
            "pico de requisições simultâneas fora do intervalo esperado: {pico}"
        );

        // Deduplicação: 12 ms + 3 anexos ms + 1 anexo-erro (2 req) + 1 ms-500 + 12 gm + 1 gm-500 = 31 pedidos.
        let total_reqs = stats.total_requests.load(Ordering::SeqCst);
        assert_eq!(total_reqs, 31);

        // Reuso de conexões TCP pelo pool do reqwest::Client.
        let conns = stats.tcp_connections.load(Ordering::SeqCst);
        assert!(
            conns <= DETALHES_CONCORRENCIA && conns < total_reqs,
            "conexões TCP não foram reutilizadas: {conns} conexões para {total_reqs} pedidos"
        );
    }

    #[tokio::test]
    async fn executar_em_mantem_trava_somente_leitura() {
        let http = reqwest::Client::new();
        let bloqueada_ms = graph::Chamada {
            metodo: reqwest::Method::POST,
            caminho: "/me/sendMail".into(),
            corpo: Some(serde_json::json!({})),
            texto_puro: false,
        };
        assert!(
            graph::executar_em(&http, "http://127.0.0.1:1", "tok", &bloqueada_ms)
                .await
                .is_err()
        );

        let bloqueada_gm = graph::Chamada {
            metodo: reqwest::Method::POST,
            caminho: "/users/me/messages/send".into(),
            corpo: Some(serde_json::json!({})),
            texto_puro: false,
        };
        assert!(
            gmail::executar_em(&http, "http://127.0.0.1:1", "tok", &bloqueada_gm)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn benchmark_detalhes_200_mensagens_antes_e_depois() {
        use std::sync::atomic::Ordering;
        use std::time::{Duration, Instant};

        let latencia = Duration::from_millis(2);
        let ms_id = "0123456789abcdef";
        let gm_id = "fedcba9876543210";
        let conta_ms = conta_provedor(ms_id, Provedor::Outlook, "ms@sintetico.test");
        let conta_gm = conta_provedor(gm_id, Provedor::Gmail, "gm@sintetico.test");

        let mut ids = Vec::with_capacity(200);
        for i in 0..100 {
            let msg = if i % 5 == 0 {
                format!("o{i}-com-anexo")
            } else {
                format!("o{i}")
            };
            ids.push(id_composto(Provedor::Outlook, ms_id, &msg));
        }
        for i in 0..100 {
            ids.push(id_composto(Provedor::Gmail, gm_id, &format!("g{i}")));
        }

        // Baseline: loop sequencial criando um reqwest::Client novo por pedido (como antes).
        let (base_url_antes, stats_antes, srv_antes) = iniciar_mock_http(latencia).await;
        let url_antes = reqwest::Url::parse(&base_url_antes).unwrap();
        let t0 = Instant::now();
        let mut out_antes = HashMap::with_capacity(ids.len());
        for entry_id in &ids {
            let (_, conta_id, msg_id) = separar_id(entry_id).unwrap();
            let c = if conta_id == ms_id {
                &conta_ms
            } else {
                &conta_gm
            };
            let http = crate::net::client(&url_antes, Duration::from_secs(10)).unwrap();
            let d = if c.provedor == Provedor::Gmail {
                let corpo = gmail::executar_em(&http, &base_url_antes, "tok", &gmail::ler(msg_id))
                    .await
                    .unwrap();
                gmail::detalhe(&corpo, 4000)
            } else {
                let corpo = graph::executar_em(&http, &base_url_antes, "tok", &graph::ler(msg_id))
                    .await
                    .unwrap();
                let tem_anexo = corpo
                    .get("hasAttachments")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let anexos = if tem_anexo {
                    let http2 = crate::net::client(&url_antes, Duration::from_secs(10)).unwrap();
                    graph::executar_em(&http2, &base_url_antes, "tok", &graph::anexos(msg_id))
                        .await
                        .unwrap_or(Value::Null)
                } else {
                    Value::Null
                };
                graph::detalhe(&corpo, &anexos, 4000)
            };
            out_antes.insert(entry_id.clone(), d);
        }
        let tempo_antes = t0.elapsed();
        let conns_antes = stats_antes.tcp_connections.load(Ordering::SeqCst);
        let reqs_antes = stats_antes.total_requests.load(Ordering::SeqCst);
        srv_antes.abort();

        // Pós-correção: pool compartilhado + contas/tokens resolvidos 1x + concorrência limitada.
        let (base_url_depois, stats_depois, srv_depois) = iniciar_mock_http(latencia).await;
        let url_depois = reqwest::Url::parse(&base_url_depois).unwrap();
        let http_pool = crate::net::client(&url_depois, Duration::from_secs(10)).unwrap();
        let contas_depois = vec![conta_ms, conta_gm];
        let t1 = Instant::now();
        let out_depois = detalhes_com(
            &ids,
            4000,
            move || contas_depois,
            |c| async move { Ok(format!("tok-{}", c.id)) },
            Some(http_pool),
            &base_url_depois,
            &base_url_depois,
        )
        .await;
        let tempo_depois = t1.elapsed();
        let conns_depois = stats_depois.tcp_connections.load(Ordering::SeqCst);
        let reqs_depois = stats_depois.total_requests.load(Ordering::SeqCst);
        let pico_depois = stats_depois.peak_in_flight.load(Ordering::SeqCst);
        srv_depois.abort();

        println!(
            "[bench nativo::detalhes 200 msgs] antes: {:?} ({} reqs, {} conexoes TCP) | depois: {:?} ({} reqs, {} conexoes TCP, pico {} em voo)",
            tempo_antes, reqs_antes, conns_antes, tempo_depois, reqs_depois, conns_depois, pico_depois
        );

        assert_eq!(out_antes.len(), 200);
        assert_eq!(out_depois.len(), 200);
        assert_eq!(reqs_antes, 220);
        assert_eq!(reqs_depois, 220);
        assert!(
            conns_depois <= DETALHES_CONCORRENCIA && conns_depois * 10 < conns_antes,
            "pool deveria reduzir conexões TCP: antes={conns_antes}, depois={conns_depois}"
        );
        assert!(
            tempo_depois < tempo_antes,
            "lote concorrente deveria ser mais rápido: antes={tempo_antes:?}, depois={tempo_depois:?}"
        );
    }

    async fn iniciar_mock_rascunho() -> (
        String,
        Arc<std::sync::Mutex<Vec<(String, String, String)>>>,
        tokio::task::JoinHandle<()>,
    ) {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("local_addr");
        let recebidos: Arc<std::sync::Mutex<Vec<(String, String, String)>>> =
            Arc::new(std::sync::Mutex::new(Vec::new()));
        let rec_srv = Arc::clone(&recebidos);

        let handle = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let rec = Arc::clone(&rec_srv);
                tokio::spawn(async move {
                    let mut reader = BufReader::new(stream);
                    let mut req_line = String::new();
                    if reader.read_line(&mut req_line).await.unwrap_or(0) == 0 {
                        return;
                    }
                    let mut parts = req_line.split_whitespace();
                    let method = parts.next().unwrap_or("").to_string();
                    let path = parts.next().unwrap_or("").to_string();
                    let mut content_len = 0usize;
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).await.unwrap_or(0) == 0
                            || line == "\r\n"
                            || line == "\n"
                        {
                            break;
                        }
                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("content-length") {
                                content_len = v.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                    let mut body_buf = vec![0u8; content_len];
                    if content_len > 0 && reader.read_exact(&mut body_buf).await.is_err() {
                        return;
                    }
                    let body_str = String::from_utf8_lossy(&body_buf).into_owned();
                    rec.lock().unwrap().push((method, path, body_str));

                    let resp_body = r#"{"id":"draft-1"}"#;
                    let resp = format!(
                        "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                        resp_body.len()
                    );
                    let _ = reader.get_mut().write_all(resp.as_bytes()).await;
                });
            }
        });

        (format!("http://{addr}"), recebidos, handle)
    }

    #[tokio::test]
    async fn rascunho_com_anexo_cria_draft_no_outlook_e_no_gmail_sem_enviar() {
        use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
        use base64::Engine;
        use std::time::Duration;

        let dir = std::env::temp_dir().join(format!(
            "lumen-nativo-draft-{}-{}",
            std::process::id(),
            now_utc_ms()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let arquivo = dir.join("contrato.pdf");
        std::fs::write(&arquivo, b"%PDF-1.7-sintetico").unwrap();

        let (base_url, recebidos, server) = iniciar_mock_rascunho().await;
        let url = reqwest::Url::parse(&base_url).unwrap();
        let http = crate::net::client(&url, Duration::from_secs(10)).unwrap();

        // 1. Outlook (Microsoft Graph POST /me/messages com fileAttachment)
        let conta_ms = conta_provedor("0123456789abcdef", Provedor::Outlook, "eu@outlook.test");
        let res_ms = rascunho_com_anexo_com(
            &arquivo,
            "contrato.pdf",
            move || vec![conta_ms],
            |_| async { Ok("tok-ms".into()) },
            Some(&http),
            &base_url,
            &base_url,
        )
        .await
        .expect("rascunho outlook");
        assert!(res_ms.saved);
        assert_eq!(res_ms.provider, STORE);
        assert!(res_ms.note.contains("eu@outlook.test"));

        // 2. Gmail (Gmail API POST /users/me/drafts com multipart/mixed base64url)
        let conta_gm = conta_provedor("fedcba9876543210", Provedor::Gmail, "eu@gmail.test");
        let res_gm = rascunho_com_anexo_com(
            &arquivo,
            "contrato.pdf",
            move || vec![conta_gm],
            |_| async { Ok("tok-gm".into()) },
            Some(&http),
            &base_url,
            &base_url,
        )
        .await
        .expect("rascunho gmail");
        assert!(res_gm.saved);
        assert_eq!(res_gm.provider, STORE);
        assert!(res_gm.note.contains("eu@gmail.test"));

        // 3. Sem contas conectadas retorna erro claro
        let sem_conta = rascunho_com_anexo_com(
            &arquivo,
            "contrato.pdf",
            Vec::new,
            |_| async { Ok("tok".into()) },
            Some(&http),
            &base_url,
            &base_url,
        )
        .await;
        assert!(sem_conta.is_err());
        assert!(sem_conta.unwrap_err().contains("Nenhuma conta conectada"));

        // 4. Arquivo acima do limite (3 MB) é recusado antes de chamar a API
        let grande = dir.join("grande.bin");
        std::fs::write(&grande, vec![0u8; MAX_ANEXO_RASCUNHO + 1]).unwrap();
        let conta_ms2 = conta_provedor("0123456789abcdef", Provedor::Outlook, "eu@outlook.test");
        let err_grande = rascunho_com_anexo_com(
            &grande,
            "grande.bin",
            move || vec![conta_ms2],
            |_| async { Ok("tok".into()) },
            Some(&http),
            &base_url,
            &base_url,
        )
        .await;
        assert!(err_grande.is_err());
        assert!(err_grande.unwrap_err().contains("3 MB"));

        server.abort();
        let _ = std::fs::remove_dir_all(&dir);

        let log = recebidos.lock().unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].0, "POST");
        assert_eq!(log[0].1, "/me/messages");
        let body_ms: Value = serde_json::from_str(&log[0].2).unwrap();
        assert_eq!(body_ms["subject"], "contrato.pdf");
        assert_eq!(body_ms["attachments"][0]["name"], "contrato.pdf");
        assert_eq!(body_ms["attachments"][0]["contentType"], "application/pdf");
        assert_eq!(
            body_ms["attachments"][0]["contentBytes"],
            STANDARD.encode(b"%PDF-1.7-sintetico")
        );

        assert_eq!(log[1].0, "POST");
        assert_eq!(log[1].1, "/users/me/drafts");
        let body_gm: Value = serde_json::from_str(&log[1].2).unwrap();
        let raw_b64 = body_gm["message"]["raw"].as_str().unwrap();
        let raw = String::from_utf8(URL_SAFE_NO_PAD.decode(raw_b64).unwrap()).unwrap();
        assert!(raw.contains("Subject: contrato.pdf\r\n"));
        assert!(raw.contains("Content-Type: application/pdf; name=\"contrato.pdf\""));
        assert!(raw.contains(&STANDARD.encode(b"%PDF-1.7-sintetico")));
    }

    #[tokio::test]
    async fn listar_contas_com_executa_em_paralelo_com_limite_de_concorrencia() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::time::{Duration, Instant};

        let contas_lista: Vec<Conta> = (0..6)
            .map(|i| {
                let mut c = conta_provedor(
                    &format!("000000000000000{i}"),
                    if i % 2 == 0 {
                        Provedor::Outlook
                    } else {
                        Provedor::Gmail
                    },
                    &format!("conta{i}@sintetico.test"),
                );
                c.nome = format!("Conta {i}");
                c
            })
            .collect();

        let em_voo = Arc::new(AtomicUsize::new(0));
        let pico = Arc::new(AtomicUsize::new(0));
        let atraso = Duration::from_millis(35);

        let t0 = Instant::now();
        let ev = Arc::clone(&em_voo);
        let pk = Arc::clone(&pico);
        let res = listar_contas_com(
            &contas_lista,
            50,
            Filter::All,
            1_797_041_725_000,
            -180,
            move |_, _, _| {
                let ev = Arc::clone(&ev);
                let pk = Arc::clone(&pk);
                async move {
                    let atual = ev.fetch_add(1, Ordering::SeqCst) + 1;
                    pk.fetch_max(atual, Ordering::SeqCst);
                    tokio::time::sleep(atraso).await;
                    ev.fetch_sub(1, Ordering::SeqCst);
                    Ok(LeituraConta {
                        mensagens: vec![],
                        nao_lidas: 1,
                        total_reportado: 1,
                        descadastros: Vec::new(),
                    })
                }
            },
        )
        .await
        .expect("listagem paralela");
        let duracao = t0.elapsed();

        let pico_visto = pico.load(Ordering::SeqCst);
        assert!(
            (2..=CONTAS_CONCORRENCIA).contains(&pico_visto),
            "pico de contas em voo fora do intervalo esperado (2..={CONTAS_CONCORRENCIA}): {pico_visto}"
        );
        assert!(
            duracao < atraso * 5,
            "6 contas com limite {CONTAS_CONCORRENCIA} deveriam terminar em ~2 ondas, levou {duracao:?}"
        );
        assert_eq!(res.unread, 6);
        assert_eq!(res.accounts.len(), 6);
    }

    #[tokio::test]
    async fn listar_contas_com_preserva_ordem_e_propaga_erros_e_panico() {
        use std::time::Duration;

        let mut c0 = conta_provedor("0000000000000000", Provedor::Outlook, "a0@sintetico.test");
        c0.nome = "Primeira".into();
        let mut c1 = conta_provedor("0000000000000001", Provedor::Gmail, "a1@sintetico.test");
        c1.nome = "Segunda".into();
        let mut c2 = conta_provedor("0000000000000002", Provedor::Outlook, "a2@sintetico.test");
        c2.nome = "Terceira".into();
        let contas_lista = vec![c0, c1, c2];

        // 1. Contas posteriores terminam primeiro; out.accounts e agregação permanecem na ordem de lista.
        let ok = listar_contas_com(
            &contas_lista,
            20,
            Filter::All,
            1_797_041_725_000,
            -180,
            |c, _, _| async move {
                let (atraso_ms, data_ms, nao_lidas) = match c.email.as_str() {
                    "a0@sintetico.test" => (45, 1_797_041_000_000, 3),
                    "a1@sintetico.test" => (20, 1_797_042_000_000, 4),
                    _ => (5, 1_797_043_000_000, 5),
                };
                tokio::time::sleep(Duration::from_millis(atraso_ms)).await;
                Ok(LeituraConta {
                    mensagens: vec![super::super::outlook::Message {
                        entry_id: id_composto(c.provedor, &c.id, "m1"),
                        store_id: STORE.into(),
                        account: c.email.clone(),
                        sender_name: "Remetente".into(),
                        address: "r@sintetico.test".into(),
                        subject: c.nome.clone(),
                        date: data_ms,
                        unread: true,
                        flagged: false,
                        local: String::new(),
                    }],
                    nao_lidas,
                    total_reportado: 10,
                    descadastros: Vec::new(),
                })
            },
        )
        .await
        .expect("sucesso fora de ordem");

        assert_eq!(
            ok.accounts,
            vec![
                ("Primeira".to_string(), "a0@sintetico.test".to_string()),
                ("Segunda".to_string(), "a1@sintetico.test".to_string()),
                ("Terceira".to_string(), "a2@sintetico.test".to_string()),
            ]
        );
        assert_eq!(ok.unread, 12);
        assert_eq!(ok.total_reported, 30);
        assert_eq!(
            ok.messages
                .iter()
                .map(|m| m.account.as_str())
                .collect::<Vec<_>>(),
            vec![
                "a2@sintetico.test",
                "a1@sintetico.test",
                "a0@sintetico.test"
            ]
        );

        // 2. Falha parcial com a2 falhando antes de a0: erros são unidos na ordem de lista.
        let err = listar_contas_com(
            &contas_lista,
            20,
            Filter::All,
            1_797_041_725_000,
            -180,
            |c, _, _| async move {
                match c.email.as_str() {
                    "a0@sintetico.test" => {
                        tokio::time::sleep(Duration::from_millis(35)).await;
                        Err("falha lenta".into())
                    }
                    "a1@sintetico.test" => {
                        tokio::time::sleep(Duration::from_millis(15)).await;
                        Ok(LeituraConta {
                            mensagens: vec![],
                            nao_lidas: 1,
                            total_reportado: 1,
                            descadastros: Vec::new(),
                        })
                    }
                    _ => {
                        tokio::time::sleep(Duration::from_millis(5)).await;
                        Err("falha rapida".into())
                    }
                }
            },
        )
        .await
        .expect_err("falha parcial deve retornar Err");

        assert_eq!(
            err,
            "a0@sintetico.test: falha lenta | a2@sintetico.test: falha rapida"
        );

        // 3. Pânico em uma tarefa é convertido em erro da conta (nunca descartado em silêncio).
        let err_panico = listar_contas_com(
            &contas_lista,
            20,
            Filter::All,
            1_797_041_725_000,
            -180,
            |c, _, _| async move {
                if c.email == "a1@sintetico.test" {
                    panic!("falha simulada na tarefa");
                }
                Ok(LeituraConta {
                    mensagens: vec![],
                    nao_lidas: 0,
                    total_reportado: 0,
                    descadastros: Vec::new(),
                })
            },
        )
        .await
        .expect_err("pânico em tarefa deve retornar Err");

        assert!(
            err_panico.contains("a1@sintetico.test"),
            "erro de pânico deveria identificar a conta: {err_panico}"
        );
    }

    #[tokio::test]
    async fn listar_sobrepoe_contagem_e_buscar_pula_contagem_em_filtro() {
        use std::sync::atomic::Ordering;
        use std::time::Duration;

        let latencia = Duration::from_millis(25);
        let conta_ms = conta_provedor("0123456789abcdef", Provedor::Outlook, "ms@sintetico.test");

        // 1. listar (incluir_contagem = true) sobrepõe listagem e contagem_entrada numa mesma conta.
        let (base_url, stats, server) = iniciar_mock_http(latencia).await;
        let url = reqwest::Url::parse(&base_url).unwrap();
        let http = crate::net::client(&url, Duration::from_secs(10)).unwrap();
        let transporte = Transporte::Mock {
            http,
            graph_base: Arc::from(base_url.as_str()),
            gmail_base: Arc::from(base_url.as_str()),
        };

        let listing = listar_com_opcoes_em(
            std::slice::from_ref(&conta_ms),
            20,
            "",
            Filter::All,
            true,
            (1_797_076_800_000, -180),
            transporte.clone(),
        )
        .await
        .expect("listar com contagem");
        server.abort();

        assert_eq!(listing.messages.len(), 2);
        assert_eq!(listing.unread, 5);
        assert_eq!(listing.total_reported, 42);
        assert_eq!(stats.total_requests.load(Ordering::SeqCst), 2);
        assert_eq!(stats.count_requests.load(Ordering::SeqCst), 1);
        assert!(
            stats.peak_in_flight.load(Ordering::SeqCst) >= 2,
            "listar deveria sobrepor listagem e contagem_entrada (pico={})",
            stats.peak_in_flight.load(Ordering::SeqCst)
        );

        // 2. buscar (incluir_contagem = false) pula contagem_entrada mesmo sem termo de texto (só filtro).
        let (base_url_busca, stats_busca, server_busca) = iniciar_mock_http(latencia).await;
        let url_busca = reqwest::Url::parse(&base_url_busca).unwrap();
        let http_busca = crate::net::client(&url_busca, Duration::from_secs(10)).unwrap();
        let transporte_busca = Transporte::Mock {
            http: http_busca,
            graph_base: Arc::from(base_url_busca.as_str()),
            gmail_base: Arc::from(base_url_busca.as_str()),
        };

        let busca = listar_com_opcoes_em(
            std::slice::from_ref(&conta_ms),
            20,
            "",
            Filter::Unread,
            false,
            (1_797_076_800_000, -180),
            transporte_busca,
        )
        .await
        .expect("buscar sem contagem");
        server_busca.abort();

        assert_eq!(busca.messages.len(), 1);
        assert_eq!(busca.unread, 1);
        assert_eq!(stats_busca.total_requests.load(Ordering::SeqCst), 1);
        assert_eq!(stats_busca.count_requests.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn benchmark_listar_multiplas_contas_antes_e_depois() {
        use std::sync::atomic::Ordering;
        use std::time::{Duration, Instant};

        let latencia = Duration::from_millis(12);
        let contas_lista = vec![
            conta_provedor("0123456789abcdef", Provedor::Outlook, "ms1@sintetico.test"),
            conta_provedor("fedcba9876543210", Provedor::Gmail, "gm1@sintetico.test"),
            conta_provedor("1111111111111111", Provedor::Outlook, "ms2@sintetico.test"),
            conta_provedor("2222222222222222", Provedor::Gmail, "gm2@sintetico.test"),
        ];
        let agora_ms = 1_797_076_800_000;
        let off = -180;

        // Baseline: contas em sequência + contagem_entrada após terminar a listagem de cada conta.
        let (base_antes, stats_antes, srv_antes) = iniciar_mock_http(latencia).await;
        let url_antes = reqwest::Url::parse(&base_antes).unwrap();
        let http_antes = crate::net::client(&url_antes, Duration::from_secs(10)).unwrap();
        let t0 = Instant::now();
        let mut total_msgs_antes = 0usize;
        let mut nao_lidas_antes = 0i64;
        for c in &contas_lista {
            let msgs = match c.provedor {
                Provedor::Outlook => {
                    let v = graph::executar_em(
                        &http_antes,
                        &base_antes,
                        "tok",
                        &graph::listar_entrada(20, "", &graph::Recorte::Tudo),
                    )
                    .await
                    .unwrap();
                    graph::mensagens(&v, &c.id, &c.email, off)
                }
                Provedor::Gmail => {
                    let ids = gmail::ids(
                        &gmail::executar_em(
                            &http_antes,
                            &base_antes,
                            "tok",
                            &gmail::listar_ids(20, ""),
                        )
                        .await
                        .unwrap(),
                    );
                    let mut out = Vec::with_capacity(ids.len());
                    let mut tarefas = tokio::task::JoinSet::new();
                    for id in ids {
                        let http = http_antes.clone();
                        let base = base_antes.clone();
                        let ch = gmail::cabecalhos(&id);
                        tarefas.spawn(
                            async move { gmail::executar_em(&http, &base, "tok", &ch).await },
                        );
                    }
                    while let Some(r) = tarefas.join_next().await {
                        if let Ok(Ok(v)) = r {
                            out.extend(gmail::mensagem(&v, &c.id, &c.email, off));
                        }
                    }
                    out
                }
            };
            let pedido = match c.provedor {
                Provedor::Outlook => graph::contagem_entrada(),
                Provedor::Gmail => gmail::contagem_entrada(),
            };
            let contagem = match c.provedor {
                Provedor::Outlook => graph::executar_em(&http_antes, &base_antes, "tok", &pedido)
                    .await
                    .ok(),
                Provedor::Gmail => gmail::executar_em(&http_antes, &base_antes, "tok", &pedido)
                    .await
                    .ok(),
            };
            let n = contagem
                .as_ref()
                .map(|v| match c.provedor {
                    Provedor::Outlook => graph::nao_lidas(v),
                    Provedor::Gmail => gmail::nao_lidas(v),
                })
                .filter(|&n| n >= 0)
                .unwrap_or_else(|| msgs.iter().filter(|m| m.unread).count() as i64);
            nao_lidas_antes += n;
            total_msgs_antes += msgs.len();
        }
        let tempo_antes = t0.elapsed();
        let reqs_antes = stats_antes.total_requests.load(Ordering::SeqCst);
        let contagens_antes = stats_antes.count_requests.load(Ordering::SeqCst);
        srv_antes.abort();

        // Pós-correção (listar): contas em paralelo + listagem e contagem sobrepostas.
        let (base_depois, stats_depois, srv_depois) = iniciar_mock_http(latencia).await;
        let url_depois = reqwest::Url::parse(&base_depois).unwrap();
        let http_depois = crate::net::client(&url_depois, Duration::from_secs(10)).unwrap();
        let t1 = Instant::now();
        let out_depois = listar_com_opcoes_em(
            &contas_lista,
            20,
            "",
            Filter::All,
            true,
            (agora_ms, off),
            Transporte::Mock {
                http: http_depois,
                graph_base: Arc::from(base_depois.as_str()),
                gmail_base: Arc::from(base_depois.as_str()),
            },
        )
        .await
        .unwrap();
        let tempo_depois = t1.elapsed();
        let reqs_depois = stats_depois.total_requests.load(Ordering::SeqCst);
        let contagens_depois = stats_depois.count_requests.load(Ordering::SeqCst);
        let pico_depois = stats_depois.peak_in_flight.load(Ordering::SeqCst);
        srv_depois.abort();

        // Pós-correção (buscar por filtro sem termo): pula contagem_entrada em todas as contas.
        let (base_busca, stats_busca, srv_busca) = iniciar_mock_http(latencia).await;
        let url_busca = reqwest::Url::parse(&base_busca).unwrap();
        let http_busca = crate::net::client(&url_busca, Duration::from_secs(10)).unwrap();
        let t2 = Instant::now();
        let out_busca = listar_com_opcoes_em(
            &contas_lista,
            20,
            "",
            Filter::Unread,
            false,
            (agora_ms, off),
            Transporte::Mock {
                http: http_busca,
                graph_base: Arc::from(base_busca.as_str()),
                gmail_base: Arc::from(base_busca.as_str()),
            },
        )
        .await
        .unwrap();
        let tempo_busca = t2.elapsed();
        let reqs_busca = stats_busca.total_requests.load(Ordering::SeqCst);
        let contagens_busca = stats_busca.count_requests.load(Ordering::SeqCst);
        srv_busca.abort();

        println!(
            "[bench nativo::listar 4 contas] antes: {:?} ({} reqs, {} contagens) | depois listar: {:?} ({} reqs, {} contagens, pico {} em voo) | depois buscar filtro: {:?} ({} reqs, {} contagens)",
            tempo_antes,
            reqs_antes,
            contagens_antes,
            tempo_depois,
            reqs_depois,
            contagens_depois,
            pico_depois,
            tempo_busca,
            reqs_busca,
            contagens_busca
        );

        assert_eq!(total_msgs_antes, 8);
        assert_eq!(out_depois.messages.len(), 8);
        assert_eq!(nao_lidas_antes, 24);
        assert_eq!(out_depois.unread, 24);
        assert_eq!(reqs_antes, 12);
        assert_eq!(reqs_depois, 12);
        assert_eq!(contagens_antes, 4);
        assert_eq!(contagens_depois, 4);
        assert_eq!(reqs_busca, 8);
        assert_eq!(contagens_busca, 0);
        assert_eq!(out_busca.messages.len(), 6);
        assert!(
            tempo_depois < tempo_antes,
            "listar paralelo deveria ser mais rápido: antes={tempo_antes:?}, depois={tempo_depois:?}"
        );
        assert!(
            tempo_busca < tempo_antes,
            "buscar paralelo sem contagem deveria ser mais rápido: antes={tempo_antes:?}, busca={tempo_busca:?}"
        );
    }
}
