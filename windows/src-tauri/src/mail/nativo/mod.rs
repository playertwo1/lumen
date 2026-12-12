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

pub mod gmail;
pub mod graph;
pub mod oauth;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex as AsyncMutex;

use super::mailcraft::{DetailData, DraftRequest, DraftResult, InboxListing, MailCraftStatus};
use super::triage::{Action, Filter, Query};
use crate::secrets::{clear_internal, read_internal, set_internal};
use crate::tasks::model::{
    civil_from_days, days_from_civil, effective_offset_minutes, now_utc_ms, TODO_TIME_ZONE,
};

/// `store_id` das mensagens lidas daqui.
pub const STORE: &str = "nativo";
const KEY_MS_CLIENT: &str = "mail-ms-client-id";
const RENOVAR_ANTES_MS: i64 = 120_000;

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
    if c.provedor == Provedor::Gmail {
        return crate::google::gmail_access_token().await;
    }
    let _g = RENOVANDO.lock().await;
    let atual = read_internal(&chave(&c.id, "access"))?.filter(|s| !s.is_empty());
    let expira: i64 = read_internal(&chave(&c.id, "expira"))?
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    if let Some(a) = atual {
        if expira - now_utc_ms() > RENOVAR_ANTES_MS {
            return Ok(a);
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

async fn chamar(c: &Conta, ch: &graph::Chamada) -> Result<Value, String> {
    let tok = token(c).await?;
    match c.provedor {
        Provedor::Outlook => graph::executar(&tok, ch).await,
        Provedor::Gmail => gmail::executar(&tok, ch).await,
    }
}

/// As mensagens da Entrada do Gmail: a lista só traz ids, então os cabeçalhos vêm em lotes de 10
/// pedidos ao mesmo tempo.
async fn listar_gmail(
    c: &Conta,
    limite: usize,
    busca: &str,
    off: i64,
) -> Result<Vec<super::outlook::Message>, String> {
    let ids = gmail::ids(&chamar(c, &gmail::listar_ids(limite, busca)).await?);
    let tok = token(c).await?;
    let mut out = Vec::with_capacity(ids.len());
    for lote in ids.chunks(10) {
        let mut tarefas = tokio::task::JoinSet::new();
        for id in lote {
            let (tok, ch) = (tok.clone(), gmail::cabecalhos(id));
            tarefas.spawn(async move { gmail::executar(&tok, &ch).await });
        }
        while let Some(r) = tarefas.join_next().await {
            if let Ok(Ok(v)) = r {
                out.extend(gmail::mensagem(&v, &c.id, &c.email, off));
            }
        }
    }
    Ok(out)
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

pub async fn listar(limite: usize, busca: &str, filtro: Filter) -> Result<InboxListing, String> {
    let lista = contas();
    if lista.is_empty() {
        return Err(
            "Nenhuma conta conectada. Conecte o Outlook em E-mail → Contas conectadas.".into(),
        );
    }
    let limite = limite.clamp(1, 200);
    let termos = kql(busca);
    let off = offset();
    let mut out = InboxListing::default();
    let mut erro = None;
    let mut alguma = false;
    let mut nao_lidas = 0i64;
    // O recorte vai na própria Graph (`$filter`), então as N mensagens já são do recorte. Com busca
    // o `$filter` não entra (a Graph não combina os dois), e o mesmo recorte é aplicado aqui.
    let corte = graph::meia_noite_utc(now_utc_ms());
    let recorte = match filtro {
        Filter::All => graph::Recorte::Tudo,
        Filter::Unread => graph::Recorte::NaoLidas,
        Filter::Flagged => graph::Recorte::Sinalizadas,
        Filter::Today => graph::Recorte::DesdeHoje(graph::desde_utc(corte)),
    };
    for c in &lista {
        out.accounts.push((c.nome.clone(), c.email.clone()));
        let lido = match c.provedor {
            Provedor::Outlook => chamar(
                c,
                &graph::listar_entrada(limite.min(100), &termos, &recorte),
            )
            .await
            .map(|v| graph::mensagens(&v, &c.id, &c.email, off)),
            // O Gmail entende a busca como o dono escreveu (`from:`, `subject:`), com o recorte junto.
            Provedor::Gmail => {
                listar_gmail(
                    c,
                    limite.min(100),
                    &gmail::busca_com_recorte(busca, filtro, corte),
                    off,
                )
                .await
            }
        };
        let msgs = match lido {
            Ok(m) => m,
            Err(e) => {
                crate::log::line(format!("[mail] conta conectada: {e}"));
                erro = Some(e);
                continue;
            }
        };
        alguma = true;
        let pedido = match c.provedor {
            Provedor::Outlook => graph::contagem_entrada(),
            Provedor::Gmail => gmail::contagem_entrada(),
        };
        let contagem = if termos.is_empty() {
            chamar(c, &pedido).await.ok()
        } else {
            None
        };
        let n = contagem
            .as_ref()
            .map(|v| match c.provedor {
                Provedor::Outlook => graph::nao_lidas(v),
                Provedor::Gmail => gmail::nao_lidas(v),
            })
            .filter(|&n| n >= 0);
        nao_lidas += n.unwrap_or_else(|| msgs.iter().filter(|m| m.unread).count() as i64);
        let total = contagem
            .as_ref()
            .and_then(|v| v.get("totalItemCount").or_else(|| v.get("messagesTotal")))
            .and_then(Value::as_u64)
            .map(|n| n as usize);
        out.total_reported += total.unwrap_or(msgs.len()).max(msgs.len());
        out.messages.extend(msgs);
    }
    if !alguma {
        return Err(erro.unwrap_or_else(|| "Não consegui ler as contas conectadas.".into()));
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

pub async fn detalhe(entry_id: &str, max_chars: usize) -> Result<DetailData, String> {
    let (c, id) = alvo(entry_id)?;
    if c.provedor == Provedor::Gmail {
        return Ok(gmail::detalhe(
            &chamar(&c, &gmail::ler(&id)).await?,
            max_chars,
        ));
    }
    let corpo = chamar(&c, &graph::ler(&id)).await?;
    let tem_anexo = corpo
        .get("hasAttachments")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let anexos = if tem_anexo {
        chamar(&c, &graph::anexos(&id)).await.unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    Ok(graph::detalhe(&corpo, &anexos, max_chars))
}

pub async fn detalhes(ids: &[String], max_chars: usize) -> HashMap<String, DetailData> {
    let mut out = HashMap::with_capacity(ids.len());
    for id in ids {
        if let Ok(d) = detalhe(id, max_chars).await {
            out.insert(id.clone(), d);
        }
    }
    out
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
            // Volta de onde estiver: tira da Lixeira (sem efeito se não estava) e do Spam.
            let _ = chamar(&c, &gmail::tirar_da_lixeira(&id)).await;
            chamar(&c, &gmail::rotulos(&id, &["INBOX"], &["SPAM"]))
                .await
                .map(|_| ())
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

pub async fn rascunho(req: &DraftRequest) -> Result<DraftResult, String> {
    let resposta = req
        .reply_to_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (c, ch) = match resposta {
        Some(rid) => {
            let (c, id) = alvo(rid)?;
            let ch = match c.provedor {
                Provedor::Outlook => graph::rascunho_resposta(&id, &req.body),
                Provedor::Gmail => rascunho_resposta_gmail(&c, &id, req).await?,
            };
            (c, ch)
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
            (c, ch)
        }
    };
    chamar(&c, &ch).await?;
    Ok(DraftResult {
        saved: true,
        provider: STORE.into(),
        compose_id: None,
        opened_window: false,
        note: format!(
            "Rascunho salvo em Rascunhos de {} para você revisar. Nada foi enviado.",
            c.email
        ),
    })
}

/// Resposta no Gmail: mesma conversa (`threadId`), `In-Reply-To` e "Re:" no assunto do original.
async fn rascunho_resposta_gmail(
    c: &Conta,
    id: &str,
    req: &DraftRequest,
) -> Result<graph::Chamada, String> {
    let orig = chamar(c, &gmail::cabecalhos(id)).await?;
    let thread = orig.get("threadId").and_then(Value::as_str);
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
    Ok(gmail::rascunho(&raw, thread))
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
pub async fn mail_conectar_gmail() -> Result<Conta, String> {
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
    }
}
