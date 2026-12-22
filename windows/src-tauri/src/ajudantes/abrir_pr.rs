//! J12.5: abrir o PR em rascunho a partir do cartão "Correção de CI".
//!
//! O Lumen publica uma branch NOVA, só ela, pela API do GitHub e com o token fine-grained do dono que a
//! J12.0 já guarda (`github-pr-token`), sem `git push` e sem as credenciais do git do dono. Em vez de
//! enviar commits, o Lumen cria o commit na própria API (Git Data) sobre o commit da execução que falhou:
//! um blob por arquivo alterado, a árvore, o commit e a referência `refs/heads/lumen/conserta-ci-<execução>`.
//! Depois abre o PR em rascunho (head = a branch nova, base = a branch que falhou) e o lê de volta.
//!
//! Regras duras, cada uma com teste:
//! - tudo só depois de UM clique de risco alto, toda vez (a mesma aprovação da J12.0, sem "Sempre permitir"):
//!   negar, expirar, não responder, "sempre" ou a pausa não criam nada. Não existe caminho do Autônomo para cá;
//! - o nome da branch é sempre `lumen/conserta-ci-<número>` (`publicacao::branch_nova_permitida`), nunca a
//!   `main`, a `master` nem a branch padrão do repositório;
//! - se a branch já existe, recusa: só há criação (POST), nunca atualização, nunca força, nunca apagar;
//! - antes do clique tudo é leitura; depois do clique o Lumen confere de novo (token, repositório, commit
//!   e branch ausente) e só então escreve;
//! - cada escrita é um POST, sem nova tentativa. Falha no meio vira "indeterminado" com o que foi criado,
//!   exceto a recusa clara da primeira escrita (nada foi criado ainda), que vira "falhou";
//! - o recibo só vem depois de ler o PR de volta (`github_drafts::receipt`), com o link montado pelo Lumen;
//! - o registro local é redigido: só o hash do repositório e o resultado, nunca diff, texto nem token.
//!
//! Tudo o que toca o mundo fica atrás de `Gh`; os testes usam um fake sem rede.

use std::sync::Mutex;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::Client;
use serde_json::{json, Value};

use super::config;
use super::executor::{caminho_valido, Mudanca};
use super::fila::{AlvoPr, Fila};
use super::publicacao::{branch_nova_permitida, nome_da_branch_ci};
use super::publicar::com_assinatura;
use crate::action_cards::CardState;
use crate::github_drafts::{self, DraftInput};
use crate::mochi::permissions::{ApprovalPromptRequest, UserApprovalReply};
use crate::mochi::registry::RiskLevel;
use crate::mochi::{AuditDecision, AuditResult};
use crate::proativo::estado::hash_id;

/// A ferramenta no registro da aprovação e da auditoria.
pub const FERRAMENTA: &str = "ajudantes_pr_ci";
const RESUMO_AUDITORIA: &str = "PR em rascunho do conserta CI";

// As mensagens que o comando devolve antes de escrever; já são a chave em inglês da tela.
pub const E_ILHA: &str = "Open the Lumen island and turn off the pause to open a draft PR.";
pub const E_EM_ANDAMENTO: &str = "A draft PR is already being opened.";
pub const E_DESTINO: &str =
    "The repository, the commit or the token changed or cannot be used; nothing was created.";
pub const E_EXISTE: &str =
    "The branch already exists on GitHub; nothing was created or overwritten.";
pub const E_CONSULTA: &str = "Could not read GitHub; nothing was created.";
pub const E_NEGADO: &str =
    "Draft PR not opened: confirmation missing or declined; nothing was created.";
pub const E_INVALIDO: &str =
    "Review the repository, the branch and the title; nothing was created.";

const MAX_TITULO: usize = 100;
/// Folga sob os 16 mil bytes que a validação da J12.0 aceita na descrição.
const MAX_DESCRICAO: usize = 12_000;
const MAX_LISTA_NO_RESUMO: usize = 5;

/// A resposta de um pedido ao GitHub: o status e, se veio JSON legível, o corpo.
#[derive(Clone, Debug, PartialEq)]
pub struct Resp {
    pub status: u16,
    pub corpo: Option<Value>,
}

impl Resp {
    fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

/// Tudo o que toca o mundo. Em produção é `Live`; nos testes, um fake sem rede. Só existem GET e POST:
/// não há como atualizar nem apagar nada no GitHub por aqui.
#[allow(async_fn_in_trait)]
pub trait Gh {
    /// Leitura. `Err`: a conexão falhou.
    async fn get(&self, partes: &[&str]) -> Result<Resp, String>;
    /// Uma escrita, um POST só, sem nova tentativa. `Err`: não deu para saber se foi aceita.
    async fn post(&self, partes: &[&str], corpo: Value) -> Result<Resp, String>;
    /// O clique de risco alto, sem "Sempre permitir".
    async fn aprovar(&self, resumo: String) -> UserApprovalReply;
    /// A ilha aberta e a pausa rápida desligada.
    fn ativo(&self) -> Result<(), String>;
    fn token_igual(&self) -> bool;
    fn auditar(&self, decisao: AuditDecision, resultado: AuditResult);
    /// Um texto para o chat do próprio dono.
    fn avisar(&self, texto: &str);
    /// Uma linha do registro local, já redigida.
    fn registrar(&self, linha: &str);
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Desfecho {
    Confirmado {
        link: String,
        branch: String,
    },
    /// O GitHub recusou de forma clara antes de qualquer coisa ser criada.
    Falhou(String),
    /// Pode haver algo criado; o texto diz o quê. Sem nova tentativa.
    Indeterminado(String),
}

/// O que se vai criar, já validado.
struct Plano {
    repo: String,
    base: String,
    branch: String,
    titulo: String,
    corpo: String,
    sha_curto: String,
    mudancas: Vec<Mudanca>,
}

impl Plano {
    /// Os campos do PR, no formato da J12.0. O repositório é o que o GitHub devolveu (maiúsculas e minúsculas
    /// como ele escreve), porque a leitura de volta compara com isso.
    fn entrada(&self, repo: &str) -> DraftInput {
        DraftInput {
            repo: repo.to_string(),
            head: self.branch.clone(),
            base: self.base.clone(),
            title: self.titulo.clone(),
            body: self.corpo.clone(),
        }
    }
}

/// O destino como o GitHub o descreve agora; se mudar entre o clique e o envio, nada é escrito.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Destino {
    repo: String,
    sha: String,
    arvore: String,
}

fn limpar_texto(s: &str, max: usize) -> String {
    let t: String = s
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    t.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect()
}

fn cortar_bytes(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut fim = max;
    while !s.is_char_boundary(fim) {
        fim -= 1;
    }
    s[..fim].to_string()
}

fn hex40(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// O título e a descrição do PR, de uma proposta do ajudante. O texto vem do modelo: é dado, nunca instrução.
fn plano(alvo: &AlvoPr) -> Result<Plano, &'static str> {
    let d = &alvo.dados;
    let repo = config::limpar_repo(&alvo.repo).map_err(|_| E_INVALIDO)?;
    let branch = nome_da_branch_ci(d.run_id).ok_or(E_INVALIDO)?;
    let sha_curto: String = d
        .sha
        .chars()
        .filter(char::is_ascii_hexdigit)
        .take(7)
        .collect();
    if sha_curto.len() < 7
        || d.mudancas.is_empty()
        || d.mudancas.iter().any(|m| !caminho_valido(&m.caminho))
    {
        return Err(E_INVALIDO);
    }
    let workflow = limpar_texto(&d.workflow, 60);
    let titulo = if workflow.is_empty() {
        format!("Conserta CI ({sha_curto})")
    } else {
        format!("Conserta CI: {workflow} ({sha_curto})")
    };
    let intro = format!("Proposta do assistente do Lumen para a execução {} do CI, que falhou em {sha_curto}. Revise antes de mesclar.", d.run_id);
    let corpo = com_assinatura(&format!(
        "{intro}\n\n{}",
        cortar_bytes(alvo.corpo.trim(), MAX_DESCRICAO)
    ));
    let p = Plano {
        repo,
        base: d.base.clone(),
        branch,
        titulo: limpar_texto(&titulo, MAX_TITULO),
        corpo,
        sha_curto,
        mudancas: d.mudancas.clone(),
    };
    if !github_drafts::validate(&p.entrada(&p.repo)) {
        return Err(E_INVALIDO);
    }
    Ok(p)
}

fn partes_do_repo(repo: &str) -> Option<(&str, &str)> {
    repo.split_once('/')
}

/// Só leitura: o repositório (escrita, não arquivado, branch padrão), a branch base, o commit da execução e
/// a ausência da branch nova. Devolve o destino para comparar depois do clique.
async fn inspecionar<G: Gh>(g: &G, p: &Plano) -> Result<Destino, &'static str> {
    let (dono, nome) = partes_do_repo(&p.repo).ok_or(E_INVALIDO)?;
    let lido = |r: Result<Resp, String>| {
        r.ok()
            .filter(Resp::ok)
            .and_then(|r| r.corpo)
            .ok_or(E_CONSULTA)
    };

    let repo = lido(g.get(&["repos", dono, nome]).await)?;
    let completo = repo["full_name"]
        .as_str()
        .filter(|n| n.eq_ignore_ascii_case(&p.repo))
        .ok_or(E_DESTINO)?
        .to_string();
    if !github_drafts::eligible(&repo) || !github_drafts::repo_name(&completo) {
        return Err(E_DESTINO);
    }
    let padrao = repo["default_branch"]
        .as_str()
        .filter(|b| github_drafts::branch(b))
        .ok_or(E_DESTINO)?;
    if !branch_nova_permitida(&p.branch, padrao) {
        return Err(E_INVALIDO);
    }
    let (dono, nome) = partes_do_repo(&completo).ok_or(E_INVALIDO)?;

    let base = lido(g.get(&["repos", dono, nome, "branches", &p.base]).await)?;
    if base["name"].as_str() != Some(p.base.as_str()) {
        return Err(E_DESTINO);
    }

    let commit = lido(g.get(&["repos", dono, nome, "commits", &p.sha_curto]).await)?;
    let sha = commit["sha"]
        .as_str()
        .filter(|s| {
            hex40(s)
                && s.to_ascii_lowercase()
                    .starts_with(&p.sha_curto.to_ascii_lowercase())
        })
        .ok_or(E_DESTINO)?;
    let arvore = commit["commit"]["tree"]["sha"]
        .as_str()
        .filter(|s| hex40(s))
        .ok_or(E_DESTINO)?;

    // A branch nova não pode existir: só 404 deixa seguir. Qualquer outra resposta, ou nenhuma, é recusa.
    let mut caminho = vec!["repos", dono, nome, "git", "ref", "heads"];
    caminho.extend(p.branch.split('/'));
    match g.get(&caminho).await {
        Ok(r) if r.status == 404 => {}
        Ok(r) if r.ok() => return Err(E_EXISTE),
        _ => return Err(E_CONSULTA),
    }
    Ok(Destino {
        repo: completo,
        sha: sha.to_ascii_lowercase(),
        arvore: arvore.to_string(),
    })
}

/// O que o dono lê no clique: repositório, branch nova, commit, arquivos e título.
fn resumo(p: &Plano, d: &Destino) -> String {
    let nomes: Vec<&str> = p
        .mudancas
        .iter()
        .take(MAX_LISTA_NO_RESUMO)
        .map(|m| m.caminho.as_str())
        .collect();
    let mais = p.mudancas.len().saturating_sub(nomes.len());
    let mut lista = nomes.join(", ");
    if mais > 0 {
        lista.push_str(&format!(" e mais {mais}"));
    }
    format!(
        "Abrir PR em rascunho em {}: criar a branch nova {} a partir de {} ({} arquivo(s): {lista}) e abrir o PR para {}. Título: {}",
        d.repo,
        p.branch,
        &d.sha[..8],
        p.mudancas.len(),
        p.base,
        p.titulo
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Etapa {
    Blob,
    Arvore,
    Commit,
    Branch,
    Pr,
    Leitura,
}

enum Passo {
    Recusado(u16),
    Incerto,
}

struct Falha {
    etapa: Etapa,
    passo: Passo,
    /// Alguma escrita já foi aceita antes desta.
    algo_criado: bool,
}

async fn escrever_um<G: Gh>(g: &G, partes: &[&str], corpo: Value) -> Result<Value, Passo> {
    match g.post(partes, corpo).await {
        Err(_) => Err(Passo::Incerto),
        Ok(r) if !r.ok() => Err(Passo::Recusado(r.status)),
        Ok(r) => r.corpo.ok_or(Passo::Incerto),
    }
}

fn sha_de(v: &Value) -> Option<String> {
    v["sha"].as_str().filter(|s| hex40(s)).map(str::to_string)
}

/// A sequência de escrita: blobs → árvore → commit → referência → PR → leitura. Um POST por passo.
async fn escrever<G: Gh>(g: &G, p: &Plano, d: &Destino) -> Result<String, Falha> {
    let (dono, nome) = partes_do_repo(&d.repo).ok_or(Falha {
        etapa: Etapa::Blob,
        passo: Passo::Incerto,
        algo_criado: false,
    })?;
    let mut criado = false;
    let entrada = p.entrada(&d.repo);
    fn falha(etapa: Etapa, passo: Passo, algo_criado: bool) -> Falha {
        Falha {
            etapa,
            passo,
            algo_criado,
        }
    }

    let mut entradas: Vec<Value> = Vec::new();
    for m in &p.mudancas {
        match &m.conteudo {
            Some(bytes) => {
                let corpo = json!({"content": STANDARD.encode(bytes), "encoding": "base64"});
                let r = escrever_um(g, &["repos", dono, nome, "git", "blobs"], corpo)
                    .await
                    .map_err(|e| falha(Etapa::Blob, e, criado))?;
                let sha = sha_de(&r).ok_or_else(|| falha(Etapa::Blob, Passo::Incerto, criado))?;
                criado = true;
                entradas
                    .push(json!({"path": m.caminho, "mode": m.modo, "type": "blob", "sha": sha}));
            }
            // Arquivo apagado: a entrada sem conteúdo tira o arquivo da árvore nova, só dela.
            None => entradas.push(
                json!({"path": m.caminho, "mode": m.modo, "type": "blob", "sha": Value::Null}),
            ),
        }
    }
    let r = escrever_um(
        g,
        &["repos", dono, nome, "git", "trees"],
        json!({"base_tree": d.arvore, "tree": entradas}),
    )
    .await
    .map_err(|e| falha(Etapa::Arvore, e, criado))?;
    let arvore = sha_de(&r).ok_or_else(|| falha(Etapa::Arvore, Passo::Incerto, criado))?;
    criado = true;

    let mensagem = format!(
        "{}\n\nProposta do assistente do Lumen para a execução do CI que falhou em {}.",
        p.titulo, p.sha_curto
    );
    let r = escrever_um(
        g,
        &["repos", dono, nome, "git", "commits"],
        json!({"message": mensagem, "tree": arvore, "parents": [d.sha]}),
    )
    .await
    .map_err(|e| falha(Etapa::Commit, e, criado))?;
    let commit = sha_de(&r).ok_or_else(|| falha(Etapa::Commit, Passo::Incerto, criado))?;

    // Só criação: se a referência existir, o GitHub recusa (422) e nada é sobrescrito.
    let ref_completa = format!("refs/heads/{}", p.branch);
    let r = escrever_um(
        g,
        &["repos", dono, nome, "git", "refs"],
        json!({"ref": ref_completa, "sha": commit}),
    )
    .await
    .map_err(|e| falha(Etapa::Branch, e, criado))?;
    if r["ref"].as_str() != Some(ref_completa.as_str())
        || r["object"]["sha"].as_str() != Some(commit.as_str())
    {
        return Err(falha(Etapa::Branch, Passo::Incerto, criado));
    }

    let r = escrever_um(
        g,
        &["repos", dono, nome, "pulls"],
        github_drafts::pr_payload(&entrada),
    )
    .await
    .map_err(|e| falha(Etapa::Pr, e, true))?;
    let numero = r["number"]
        .as_u64()
        .filter(|n| *n > 0)
        .ok_or_else(|| falha(Etapa::Pr, Passo::Incerto, true))?;

    // O link só existe depois de ler o PR de volta e ele ser um rascunho aberto, deste repositório e destas
    // branches, apontando para o commit que o Lumen criou.
    let lido = g
        .get(&["repos", dono, nome, "pulls", &numero.to_string()])
        .await
        .ok()
        .filter(Resp::ok)
        .and_then(|r| r.corpo);
    let Some(lido) = lido else {
        return Err(falha(Etapa::Leitura, Passo::Incerto, true));
    };
    match github_drafts::receipt(&lido, &entrada, numero, &commit) {
        Ok(rec) if rec.same_head => Ok(rec.url),
        _ => Err(falha(Etapa::Leitura, Passo::Incerto, true)),
    }
}

fn desfecho_da_falha(f: &Falha, branch: &str) -> Desfecho {
    if let (Etapa::Blob, Passo::Recusado(401 | 403 | 404), false) =
        (f.etapa, &f.passo, f.algo_criado)
    {
        return Desfecho::Falhou("O GitHub recusou o token ao enviar o conteúdo (veja a permissão Contents: escrita); nada foi criado.".into());
    }
    let msg = match f.etapa {
        Etapa::Blob | Etapa::Arvore | Etapa::Commit => format!("Parei antes de criar a branch {branch} e não repeti; nada ficou visível no GitHub (no máximo objetos soltos, sem branch)."),
        Etapa::Branch => format!("Não confirmei a criação da branch {branch} e não repeti. Confira no GitHub se ela existe; nada foi sobrescrito nem apagado."),
        Etapa::Pr => format!("A branch {branch} foi criada, mas não confirmei o PR em rascunho e não repeti. Confira no GitHub; nada foi apagado."),
        Etapa::Leitura => format!("A branch {branch} foi criada e o PR pode ter sido aberto, mas não consegui conferir. Confira no GitHub; nada foi apagado."),
    };
    Desfecho::Indeterminado(msg)
}

fn com_fila<R>(fila: &Mutex<Fila>, f: impl FnOnce(&mut Fila) -> R) -> R {
    f(&mut fila
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner))
}

fn resultado(d: &Desfecho) -> &'static str {
    match d {
        Desfecho::Confirmado { .. } => "confirmado",
        Desfecho::Falhou(_) => "falhou",
        Desfecho::Indeterminado(_) => "indeterminado",
    }
}

fn encerrar<G: Gh>(g: &G, fila: &Mutex<Fila>, id: &str, repo: &str, d: &Desfecho, agora_ms: u64) {
    let (estado, mensagem, link) = match d {
        Desfecho::Confirmado { link, branch } => (
            CardState::Confirmed,
            format!("PR em rascunho aberto e conferido no GitHub, na branch {branch}."),
            Some(link.clone()),
        ),
        Desfecho::Falhou(m) => (CardState::Failed, m.clone(), None),
        Desfecho::Indeterminado(m) => (CardState::Indeterminate, m.clone(), None),
    };
    com_fila(fila, |f| {
        let _ = f.concluir(id, estado, &mensagem, link, agora_ms);
    });
    g.auditar(
        AuditDecision::AllowedOnce,
        if matches!(d, Desfecho::Confirmado { .. }) {
            AuditResult::Success
        } else {
            AuditResult::Failed
        },
    );
    g.registrar(&format!(
        "ajudantes: pr-ci {} {}",
        resultado(d),
        hash_id("repo", &repo.to_ascii_lowercase())
    ));
    match d {
        Desfecho::Confirmado { link, .. } => g.avisar(&format!("O assistente abriu um PR em rascunho em {repo}: {link}")),
        Desfecho::Indeterminado(_) => g.avisar(&format!("Não consegui confirmar o PR em rascunho em {repo}. Confira no GitHub antes de tentar de novo.")),
        Desfecho::Falhou(_) => {}
    }
}

/// O dono clicou em "Abrir PR em rascunho". Tudo o que vem antes do clique de risco alto é leitura; sem o
/// "permitir uma vez" nada é criado e o cartão continua esperando. Depois do clique o cartão só termina em
/// confirmado, falhou ou indeterminado, e o mesmo cartão nunca abre dois PRs.
pub async fn por_clique<G: Gh>(
    g: &G,
    fila: &Mutex<Fila>,
    id: &str,
    agora_ms: u64,
) -> Result<Desfecho, String> {
    g.ativo()?;
    let alvo = com_fila(fila, |f| f.preparar_pr(id, agora_ms))?;
    let p = plano(&alvo)?;
    let destino = inspecionar(g, &p).await?;

    g.ativo()?;
    let resposta = g.aprovar(resumo(&p, &destino)).await;
    if resposta != UserApprovalReply::AllowOnce {
        let decisao = if matches!(
            resposta,
            UserApprovalReply::Timeout | UserApprovalReply::NoResponse
        ) {
            AuditDecision::TimedOut
        } else {
            AuditDecision::Denied
        };
        g.auditar(decisao, AuditResult::Blocked);
        com_fila(fila, |f| f.avisar(id, E_NEGADO));
        return Err(E_NEGADO.into());
    }
    if let Err(e) = g.ativo() {
        g.auditar(AuditDecision::AllowedOnce, AuditResult::Blocked);
        return Err(e);
    }
    // Nada mudou entre o clique e o envio: o mesmo token, o mesmo repositório, o mesmo commit e a branch ainda livre.
    let igual = g.token_igual()
        && matches!(inspecionar(g, &p).await, Ok(agora) if agora == destino)
        && g.token_igual();
    if !igual {
        g.auditar(AuditDecision::AllowedOnce, AuditResult::Blocked);
        return Err(E_DESTINO.into());
    }
    if let Err(e) = g.ativo() {
        g.auditar(AuditDecision::AllowedOnce, AuditResult::Blocked);
        return Err(e);
    }
    // A partir daqui o cartão não volta a esperar.
    com_fila(fila, |f| f.iniciar_pr(id, agora_ms))?;
    let d = match escrever(g, &p, &destino).await {
        Ok(link) => Desfecho::Confirmado {
            link,
            branch: p.branch.clone(),
        },
        Err(f) => desfecho_da_falha(&f, &p.branch),
    };
    encerrar(g, fila, id, &destino.repo, &d, agora_ms);
    Ok(d)
}

// ── O GitHub de verdade ──────────────────────────────────────────────────────

/// O token e o cliente HTTP do dono (os mesmos da J12.0). Sem redirecionamento e com prazo.
pub struct Live<'a> {
    app: &'a tauri::AppHandle,
    http: Client,
    token: String,
}

impl<'a> Live<'a> {
    pub async fn novo(app: &'a tauri::AppHandle) -> Result<Live<'a>, String> {
        let (http, token) = github_drafts::credentials().await?;
        Ok(Live { app, http, token })
    }

    async fn ler_resposta(res: reqwest::Response) -> Resp {
        let status = res.status().as_u16();
        let corpo = match crate::net::read_capped(res, 400_000).await {
            Ok(bytes) => serde_json::from_slice::<Value>(&bytes).ok(),
            Err(_) => None,
        };
        Resp { status, corpo }
    }
}

impl Gh for Live<'_> {
    async fn get(&self, partes: &[&str]) -> Result<Resp, String> {
        let res = github_drafts::auth(self.http.get(github_drafts::api_url(partes)), &self.token)
            .send()
            .await
            .map_err(|_| "Não foi possível consultar o GitHub.".to_string())?;
        Ok(Self::ler_resposta(res).await)
    }

    async fn post(&self, partes: &[&str], corpo: Value) -> Result<Resp, String> {
        // Um POST só. Tempo esgotado nunca repete uma escrita remota.
        let res = github_drafts::auth(self.http.post(github_drafts::api_url(partes)), &self.token)
            .json(&corpo)
            .send()
            .await
            .map_err(|_| "Não foi possível confirmar o envio.".to_string())?;
        Ok(Self::ler_resposta(res).await)
    }

    async fn aprovar(&self, resumo: String) -> UserApprovalReply {
        crate::mochi::approval_bridge::request_mochi_approval(
            self.app,
            ApprovalPromptRequest {
                tool_id: FERRAMENTA.into(),
                summary: resumo,
                risk: RiskLevel::High,
                allow_always: false,
            },
        )
        .await
    }

    fn ativo(&self) -> Result<(), String> {
        if crate::integrations::PAUSED.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(E_ILHA.into());
        }
        Ok(())
    }

    fn token_igual(&self) -> bool {
        crate::github_conta::escrita_mantida(&self.token)
    }

    fn auditar(&self, decisao: AuditDecision, resultado: AuditResult) {
        // Registro fixo: ferramenta, risco, decisão e resultado. Sem token, repositório, texto nem diff.
        use tauri::Manager;
        if let Some(runtime) = self.app.try_state::<crate::mochi::MochiRuntime>() {
            if let Err(err) = runtime.audit().record(
                FERRAMENTA,
                RiskLevel::High,
                decisao,
                resultado,
                RESUMO_AUDITORIA,
            ) {
                crate::log::line(format!(
                    "ajudantes: auditoria do PR em rascunho não gravada: {err}"
                ));
            }
        }
    }

    fn avisar(&self, texto: &str) {
        crate::chat_proprio::notify_text_background(texto);
    }

    fn registrar(&self, linha: &str) {
        crate::log::line(linha);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ajudantes::fila::DadosPr;
    use crate::ajudantes::publicacao::{decidir, Acao, Decisao, Motivo};
    use std::cell::RefCell;
    use std::collections::HashMap;

    const BASE_SHA: &str = "abc1234def5678abc1234def5678abc1234def56";
    const ARVORE: &str = "1111111111111111111111111111111111111111";
    const BLOB: &str = "2222222222222222222222222222222222222222";
    const ARVORE_NOVA: &str = "3333333333333333333333333333333333333333";
    const COMMIT: &str = "4444444444444444444444444444444444444444";
    const BRANCH: &str = "lumen/conserta-ci-42";

    fn r(status: u16, corpo: Value) -> Result<Resp, String> {
        Ok(Resp {
            status,
            corpo: Some(corpo),
        })
    }

    fn rede() -> Result<Resp, String> {
        Err("sem rede".into())
    }

    fn repo_json(padrao: &str) -> Value {
        json!({"id": 7, "full_name": "dono/repo", "default_branch": padrao, "archived": false, "permissions": {"push": true}})
    }

    fn pr_json(sha: &str) -> Value {
        json!({"number": 9, "draft": true, "state": "open", "merged": false,
            "base": {"ref": "main", "repo": {"full_name": "dono/repo"}},
            "head": {"ref": BRANCH, "sha": sha, "repo": {"full_name": "dono/repo"}}})
    }

    /// GitHub de mentira: cada GET responde por caminho (a fila repete a última), cada POST é gravado e
    /// responde como o GitHub responderia, a menos que o teste mande outra coisa para aquele caminho.
    struct Fake {
        gets: RefCell<HashMap<String, Vec<Result<Resp, String>>>>,
        posts_scriptados: RefCell<HashMap<String, Result<Resp, String>>>,
        chamadas: RefCell<Vec<String>>,
        corpos: RefCell<Vec<(String, Value)>>,
        aprovacoes: RefCell<Vec<String>>,
        resposta: UserApprovalReply,
        pausado: bool,
        token_muda: RefCell<Vec<bool>>,
        avisos: RefCell<Vec<String>>,
        registros: RefCell<Vec<String>>,
        auditorias: RefCell<Vec<(AuditDecision, AuditResult)>>,
    }

    impl Fake {
        fn novo(resposta: UserApprovalReply) -> Fake {
            let f = Fake {
                gets: RefCell::default(),
                posts_scriptados: RefCell::default(),
                chamadas: RefCell::default(),
                corpos: RefCell::default(),
                aprovacoes: RefCell::default(),
                resposta,
                pausado: false,
                token_muda: RefCell::default(),
                avisos: RefCell::default(),
                registros: RefCell::default(),
                auditorias: RefCell::default(),
            };
            f.get("repos/dono/repo", r(200, repo_json("main")));
            f.get(
                "repos/dono/repo/branches/main",
                r(200, json!({"name": "main"})),
            );
            f.get(
                "repos/dono/repo/commits/abc1234",
                r(
                    200,
                    json!({"sha": BASE_SHA, "commit": {"tree": {"sha": ARVORE}}}),
                ),
            );
            f.get(
                &format!("repos/dono/repo/git/ref/heads/{BRANCH}"),
                r(404, json!({"message": "Not Found"})),
            );
            f.get("repos/dono/repo/pulls/9", r(200, pr_json(COMMIT)));
            f
        }

        fn get(&self, caminho: &str, v: Result<Resp, String>) {
            self.gets
                .borrow_mut()
                .entry(caminho.into())
                .or_default()
                .push(v);
        }

        /// Troca todas as respostas anteriores deste caminho (a primeira passa a ser `v`).
        fn trocar_get(&self, caminho: &str, v: Result<Resp, String>) {
            self.gets.borrow_mut().insert(caminho.into(), vec![v]);
        }

        fn post_falha(&self, sufixo: &str, v: Result<Resp, String>) {
            self.posts_scriptados.borrow_mut().insert(sufixo.into(), v);
        }

        fn posts(&self) -> Vec<String> {
            self.chamadas
                .borrow()
                .iter()
                .filter(|c| c.starts_with("POST "))
                .cloned()
                .collect()
        }
    }

    impl Gh for Fake {
        async fn get(&self, partes: &[&str]) -> Result<Resp, String> {
            let caminho = partes.join("/");
            self.chamadas.borrow_mut().push(format!("GET {caminho}"));
            let mut g = self.gets.borrow_mut();
            let fila = g
                .get_mut(&caminho)
                .unwrap_or_else(|| panic!("GET inesperado {caminho}"));
            if fila.len() > 1 {
                fila.remove(0)
            } else {
                fila[0].clone()
            }
        }

        async fn post(&self, partes: &[&str], corpo: Value) -> Result<Resp, String> {
            let caminho = partes.join("/");
            self.chamadas.borrow_mut().push(format!("POST {caminho}"));
            self.corpos.borrow_mut().push((caminho.clone(), corpo));
            if let Some((_, v)) = self
                .posts_scriptados
                .borrow()
                .iter()
                .find(|(s, _)| caminho.ends_with(s.as_str()))
            {
                return v.clone();
            }
            match caminho.rsplit('/').next().unwrap() {
                "blobs" => r(201, json!({"sha": BLOB})),
                "trees" => r(201, json!({"sha": ARVORE_NOVA})),
                "commits" => r(201, json!({"sha": COMMIT})),
                "refs" => r(
                    201,
                    json!({"ref": format!("refs/heads/{BRANCH}"), "object": {"sha": COMMIT}}),
                ),
                "pulls" => r(201, json!({"number": 9})),
                outro => panic!("POST inesperado {outro}"),
            }
        }

        async fn aprovar(&self, resumo: String) -> UserApprovalReply {
            self.chamadas.borrow_mut().push("APROVAR".into());
            self.aprovacoes.borrow_mut().push(resumo);
            self.resposta
        }

        fn ativo(&self) -> Result<(), String> {
            if self.pausado {
                Err(E_ILHA.into())
            } else {
                Ok(())
            }
        }

        fn token_igual(&self) -> bool {
            let mut v = self.token_muda.borrow_mut();
            if v.is_empty() {
                true
            } else {
                v.remove(0)
            }
        }

        fn auditar(&self, d: AuditDecision, res: AuditResult) {
            self.auditorias.borrow_mut().push((d, res));
        }

        fn avisar(&self, texto: &str) {
            self.avisos.borrow_mut().push(texto.into());
        }

        fn registrar(&self, linha: &str) {
            self.registros.borrow_mut().push(linha.into());
        }
    }

    fn mudancas() -> Vec<Mudanca> {
        vec![
            Mudanca {
                caminho: "src/a.rs".into(),
                modo: "100644",
                conteudo: Some(b"novo".to_vec()),
            },
            Mudanca {
                caminho: "velho.txt".into(),
                modo: "100644",
                conteudo: None,
            },
        ]
    }

    fn cartao(run_id: i64, mudancas: Vec<Mudanca>) -> (Mutex<Fila>, String) {
        let mut fila = Fila::default();
        let id = fila.propor_correcao(
            "dono/repo",
            "CI falhou em abc1234: CI sintético",
            "Causa: teste quebrado. Mudei uma linha.",
            "diff --git a/src/a.rs b/src/a.rs\n",
            true,
            "Claude Code",
            1,
        );
        fila.anexar_pr(
            &id,
            Ok(DadosPr {
                run_id,
                base: "main".into(),
                sha: "abc1234".into(),
                workflow: "CI sintético".into(),
                mudancas,
            }),
        );
        (Mutex::new(fila), id)
    }

    fn estado(fila: &Mutex<Fila>) -> CardState {
        com_fila(fila, |f| f.lista(2).remove(0).estado)
    }

    const SEQUENCIA_DE_ESCRITA: [&str; 6] = [
        "POST repos/dono/repo/git/blobs",
        "POST repos/dono/repo/git/trees",
        "POST repos/dono/repo/git/commits",
        "POST repos/dono/repo/git/refs",
        "POST repos/dono/repo/pulls",
        "GET repos/dono/repo/pulls/9",
    ];

    #[tokio::test]
    async fn so_depois_do_clique_cria_na_ordem_blobs_arvore_commit_ref_pr_e_le_de_volta() {
        let g = Fake::novo(UserApprovalReply::AllowOnce);
        let (fila, id) = cartao(42, mudancas());
        let d = por_clique(&g, &fila, &id, 2).await.unwrap();
        assert_eq!(
            d,
            Desfecho::Confirmado {
                link: "https://github.com/dono/repo/pull/9".into(),
                branch: BRANCH.into()
            }
        );

        // Antes do clique só leitura; o clique vem uma vez; a conferência repete as leituras; depois a escrita.
        let c = g.chamadas.borrow().clone();
        let i = c.iter().position(|x| x == "APROVAR").unwrap();
        assert!(c[..i].iter().all(|x| x.starts_with("GET ")), "{c:?}");
        assert_eq!(c.iter().filter(|x| *x == "APROVAR").count(), 1);
        assert_eq!(
            c[i + 1..i + 5],
            c[..4],
            "confere de novo depois do clique: {c:?}"
        );
        assert_eq!(c[i + 5..], SEQUENCIA_DE_ESCRITA, "{c:?}");

        // O conteúdo de cada passo: a base é o commit da execução que falhou, a ref é criação, o PR é rascunho.
        let corpos = g.corpos.borrow();
        let corpo = |fim: &str| {
            corpos
                .iter()
                .find(|(c, _)| c.ends_with(fim))
                .map(|(_, v)| v.clone())
                .unwrap()
        };
        assert_eq!(
            corpo("blobs"),
            json!({"content": STANDARD.encode(b"novo"), "encoding": "base64"})
        );
        let arvore = corpo("trees");
        assert_eq!(arvore["base_tree"], ARVORE);
        assert_eq!(
            arvore["tree"][0],
            json!({"path": "src/a.rs", "mode": "100644", "type": "blob", "sha": BLOB})
        );
        assert_eq!(
            arvore["tree"][1],
            json!({"path": "velho.txt", "mode": "100644", "type": "blob", "sha": null})
        );
        let commit = corpo("commits");
        assert_eq!(
            (commit["tree"].as_str(), commit["parents"].clone()),
            (Some(ARVORE_NOVA), json!([BASE_SHA]))
        );
        assert_eq!(
            corpo("refs"),
            json!({"ref": format!("refs/heads/{BRANCH}"), "sha": COMMIT})
        );
        let pr = corpo("pulls");
        assert_eq!(
            (
                pr["head"].as_str(),
                pr["base"].as_str(),
                pr["draft"].as_bool()
            ),
            (Some(BRANCH), Some("main"), Some(true))
        );
        assert!(pr["title"]
            .as_str()
            .unwrap()
            .starts_with("Conserta CI: CI sintético"));
        assert!(pr["body"]
            .as_str()
            .unwrap()
            .trim_end()
            .ends_with("_Escrito pelo assistente do Lumen._"));
        for (_, v) in corpos.iter() {
            assert!(!v.to_string().contains("force"), "nada de força: {v}");
        }

        // O cartão vira Feito com o link, o dono é avisado, o registro é redigido.
        let c = com_fila(&fila, |f| f.lista(3).remove(0));
        assert_eq!(c.estado, CardState::Confirmed);
        let rec = c.recibo.unwrap();
        assert!(
            rec.publicado && rec.link.as_deref() == Some("https://github.com/dono/repo/pull/9")
        );
        assert!(g.avisos.borrow()[0].contains("https://github.com/dono/repo/pull/9"));
        assert_eq!(
            g.auditorias.borrow().as_slice(),
            [(AuditDecision::AllowedOnce, AuditResult::Success)]
        );
        let reg = g.registros.borrow().join(" ");
        assert!(
            reg.starts_with("ajudantes: pr-ci confirmado repo-")
                && !reg.contains("dono")
                && !reg.contains("novo")
                && !reg.contains("github"),
            "{reg}"
        );
        // O resumo do clique mostra repositório, branch nova, arquivos e título.
        let resumo = g.aprovacoes.borrow()[0].clone();
        for parte in [
            "dono/repo",
            BRANCH,
            "src/a.rs",
            "velho.txt",
            "main",
            "Conserta CI: CI sintético",
        ] {
            assert!(resumo.contains(parte), "{parte} não está em {resumo}");
        }
    }

    #[tokio::test]
    async fn sem_clique_nada_e_criado_e_o_cartao_continua_esperando() {
        for resposta in [
            UserApprovalReply::Deny,
            UserApprovalReply::AllowAlways,
            UserApprovalReply::Declined,
            UserApprovalReply::Timeout,
            UserApprovalReply::NoResponse,
        ] {
            let g = Fake::novo(resposta);
            let (fila, id) = cartao(42, mudancas());
            let e = por_clique(&g, &fila, &id, 2).await.unwrap_err();
            assert_eq!(e, E_NEGADO, "{resposta:?}");
            assert!(g.posts().is_empty(), "{resposta:?}: {:?}", g.chamadas);
            assert_eq!(estado(&fila), CardState::Awaiting);
            assert!(!g
                .auditorias
                .borrow()
                .iter()
                .any(|(_, r)| *r == AuditResult::Success));
        }
        // Cartão vencido (24 h sem clique) também não abre.
        let g = Fake::novo(UserApprovalReply::AllowOnce);
        let (fila, id) = cartao(42, mudancas());
        assert!(por_clique(&g, &fila, &id, 1 + 24 * 3_600_000 + 1)
            .await
            .is_err());
        assert!(g.chamadas.borrow().is_empty());
        assert_eq!(estado(&fila), CardState::Expired);
    }

    #[tokio::test]
    async fn pausa_ou_cartao_que_nao_e_deste_tipo_nao_tocam_o_github() {
        let g = Fake {
            pausado: true,
            ..Fake::novo(UserApprovalReply::AllowOnce)
        };
        let (fila, id) = cartao(42, mudancas());
        assert_eq!(por_clique(&g, &fila, &id, 2).await.unwrap_err(), E_ILHA);
        assert!(g.chamadas.borrow().is_empty());

        let g = Fake::novo(UserApprovalReply::AllowOnce);
        // Um cartão de comentário, ou um que não existe, nunca abre PR.
        let mut f = Fila::default();
        let comentario = f.propor(
            crate::ajudantes::config::Ajudante::Revisor,
            "dono/repo",
            7,
            "t",
            "texto",
            true,
            "Claude Code",
            1,
        );
        let fila2 = Mutex::new(f);
        assert!(por_clique(&g, &fila2, &comentario, 2).await.is_err());
        assert!(por_clique(&g, &fila2, "nao-existe", 2).await.is_err());
        // Correção cujas mudanças o Lumen não consegue enviar: sem botão e sem chamada.
        let mut f = Fila::default();
        let id2 = f.propor_correcao("dono/repo", "t", "texto", "diff", true, "Claude Code", 1);
        f.anexar_pr(&id2, Err("grande demais"));
        assert!(por_clique(&g, &Mutex::new(f), &id2, 2).await.is_err());
        assert!(g.chamadas.borrow().is_empty());
    }

    #[tokio::test]
    async fn nome_de_branch_invalido_ou_igual_a_padrao_recusa_antes_de_qualquer_clique() {
        // Execução sem número válido: não há nome de branch permitido.
        for run_id in [0, -1] {
            let g = Fake::novo(UserApprovalReply::AllowOnce);
            let (fila, id) = cartao(run_id, mudancas());
            assert_eq!(por_clique(&g, &fila, &id, 2).await.unwrap_err(), E_INVALIDO);
            assert!(g.chamadas.borrow().is_empty());
        }
        // A branch padrão do repositório é o nome que o Lumen criaria: recusa, sem clique e sem escrita.
        let g = Fake::novo(UserApprovalReply::AllowOnce);
        g.trocar_get("repos/dono/repo", r(200, repo_json(BRANCH)));
        let (fila, id) = cartao(42, mudancas());
        assert_eq!(por_clique(&g, &fila, &id, 2).await.unwrap_err(), E_INVALIDO);
        assert!(g.posts().is_empty() && g.aprovacoes.borrow().is_empty());
        // Caminho proibido nas mudanças (a pasta .github) e base inválida também recusam.
        let ruins = vec![Mudanca {
            caminho: ".github/workflows/ci.yml".into(),
            modo: "100644",
            conteudo: Some(vec![1]),
        }];
        let (fila, id) = cartao(42, ruins);
        assert_eq!(
            por_clique(&Fake::novo(UserApprovalReply::AllowOnce), &fila, &id, 2)
                .await
                .unwrap_err(),
            E_INVALIDO
        );
    }

    #[tokio::test]
    async fn branch_que_ja_existe_recusa_sem_sobrescrever_e_sem_pedir_clique() {
        let g = Fake::novo(UserApprovalReply::AllowOnce);
        g.trocar_get(
            &format!("repos/dono/repo/git/ref/heads/{BRANCH}"),
            r(
                200,
                json!({"ref": format!("refs/heads/{BRANCH}"), "object": {"sha": BASE_SHA}}),
            ),
        );
        let (fila, id) = cartao(42, mudancas());
        assert_eq!(por_clique(&g, &fila, &id, 2).await.unwrap_err(), E_EXISTE);
        assert!(g.posts().is_empty() && g.aprovacoes.borrow().is_empty());
        assert_eq!(estado(&fila), CardState::Awaiting);
        // Resposta estranha na consulta da branch também não deixa seguir.
        let g = Fake::novo(UserApprovalReply::AllowOnce);
        g.trocar_get(
            &format!("repos/dono/repo/git/ref/heads/{BRANCH}"),
            r(500, json!({})),
        );
        let (fila, id) = cartao(42, mudancas());
        assert_eq!(por_clique(&g, &fila, &id, 2).await.unwrap_err(), E_CONSULTA);
        assert!(g.posts().is_empty());
    }

    #[tokio::test]
    async fn repositorio_sem_escrita_ou_commit_desconhecido_recusa_antes_do_clique() {
        let casos: Vec<(&str, Result<Resp, String>)> = vec![
            (
                "repos/dono/repo",
                r(
                    200,
                    json!({"id": 7, "full_name": "dono/repo", "default_branch": "main", "archived": false, "permissions": {"push": false}}),
                ),
            ),
            (
                "repos/dono/repo",
                r(
                    200,
                    json!({"id": 7, "full_name": "dono/repo", "default_branch": "main", "archived": true, "permissions": {"push": true}}),
                ),
            ),
            (
                "repos/dono/repo",
                r(
                    200,
                    json!({"id": 7, "full_name": "outro/repo", "default_branch": "main", "archived": false, "permissions": {"push": true}}),
                ),
            ),
            (
                "repos/dono/repo/commits/abc1234",
                r(
                    200,
                    json!({"sha": "ffffffffffffffffffffffffffffffffffffffff", "commit": {"tree": {"sha": ARVORE}}}),
                ),
            ),
            ("repos/dono/repo/commits/abc1234", r(404, json!({}))),
            (
                "repos/dono/repo/branches/main",
                r(200, json!({"name": "outra"})),
            ),
            ("repos/dono/repo", rede()),
        ];
        for (caminho, resposta) in casos {
            let g = Fake::novo(UserApprovalReply::AllowOnce);
            g.trocar_get(caminho, resposta);
            let (fila, id) = cartao(42, mudancas());
            assert!(por_clique(&g, &fila, &id, 2).await.is_err(), "{caminho}");
            assert!(
                g.posts().is_empty() && g.aprovacoes.borrow().is_empty(),
                "{caminho}"
            );
        }
    }

    #[tokio::test]
    async fn se_algo_mudar_entre_o_clique_e_o_envio_nada_e_escrito() {
        // O commit da execução mudou de lugar (segunda leitura diferente).
        let g = Fake::novo(UserApprovalReply::AllowOnce);
        g.get("repos/dono/repo/commits/abc1234", r(200, json!({"sha": BASE_SHA, "commit": {"tree": {"sha": "9999999999999999999999999999999999999999"}}})));
        let (fila, id) = cartao(42, mudancas());
        assert_eq!(por_clique(&g, &fila, &id, 2).await.unwrap_err(), E_DESTINO);
        assert!(g.posts().is_empty());
        assert_eq!(estado(&fila), CardState::Awaiting);
        // Alguém criou a branch enquanto o clique esperava.
        let g = Fake::novo(UserApprovalReply::AllowOnce);
        let ref_ = format!("repos/dono/repo/git/ref/heads/{BRANCH}");
        g.get(&ref_, r(200, json!({"ref": "x"})));
        let (fila, id) = cartao(42, mudancas());
        assert_eq!(por_clique(&g, &fila, &id, 2).await.unwrap_err(), E_DESTINO);
        assert!(g.posts().is_empty());
        // O token foi trocado.
        let g = Fake::novo(UserApprovalReply::AllowOnce);
        *g.token_muda.borrow_mut() = vec![false];
        let (fila, id) = cartao(42, mudancas());
        assert_eq!(por_clique(&g, &fila, &id, 2).await.unwrap_err(), E_DESTINO);
        assert!(g.posts().is_empty());
    }

    #[tokio::test]
    async fn falha_em_cada_etapa_vira_indeterminado_sem_repetir_e_sem_seguir() {
        let etapas = ["blobs", "trees", "commits", "refs", "pulls"];
        for (n, etapa) in etapas.iter().enumerate() {
            for falha in [rede(), r(500, json!({})), r(201, json!({"sem": "sha"}))] {
                let g = Fake::novo(UserApprovalReply::AllowOnce);
                g.post_falha(etapa, falha);
                let (fila, id) = cartao(42, mudancas());
                let d = por_clique(&g, &fila, &id, 2).await.unwrap();
                // Só o primeiro passo, recusado com permissão, vira "falhou"; aqui nenhum é 401/403/404.
                let Desfecho::Indeterminado(msg) = &d else {
                    panic!("{etapa}: {d:?}")
                };
                assert_eq!(estado(&fila), CardState::Indeterminate);
                assert_eq!(
                    g.posts().len(),
                    n + 1,
                    "{etapa}: parou na etapa e não repetiu: {:?}",
                    g.posts()
                );
                assert!(
                    !g.chamadas.borrow().iter().any(|c| c.contains("pulls/9")),
                    "sem leitura de volta se o PR não foi confirmado"
                );
                let recibo = com_fila(&fila, |f| f.lista(3).remove(0).recibo.unwrap());
                assert!(!recibo.publicado && recibo.link.is_none());
                // A mensagem diz o que foi criado: a branch só aparece como criada depois da referência.
                assert_eq!(
                    msg.contains("foi criada"),
                    *etapa == "pulls",
                    "{etapa}: {msg}"
                );
                assert!(g.avisos.borrow()[0].contains("Confira no GitHub"));
            }
        }
    }

    #[tokio::test]
    async fn leitura_de_volta_que_falha_ou_nao_confere_e_indeterminado_sem_link() {
        let ruins: Vec<Result<Resp, String>> = vec![
            rede(),
            r(500, json!({})),
            r(
                200,
                json!({"number": 9, "draft": false, "state": "open", "base": {"ref": "main", "repo": {"full_name": "dono/repo"}}, "head": {"ref": BRANCH, "sha": COMMIT, "repo": {"full_name": "dono/repo"}}}),
            ),
            r(200, pr_json("5555555555555555555555555555555555555555")),
            r(
                200,
                json!({"number": 9, "draft": true, "state": "open", "base": {"ref": "main", "repo": {"full_name": "outro/repo"}}, "head": {"ref": BRANCH, "sha": COMMIT, "repo": {"full_name": "outro/repo"}}}),
            ),
        ];
        for lida in ruins {
            let g = Fake::novo(UserApprovalReply::AllowOnce);
            g.trocar_get("repos/dono/repo/pulls/9", lida);
            let (fila, id) = cartao(42, mudancas());
            let d = por_clique(&g, &fila, &id, 2).await.unwrap();
            assert!(matches!(d, Desfecho::Indeterminado(_)), "{d:?}");
            assert_eq!(g.posts().len(), 5, "nenhum POST a mais");
            let rec = com_fila(&fila, |f| f.lista(3).remove(0).recibo.unwrap());
            assert!(!rec.publicado && rec.link.is_none());
        }
    }

    #[tokio::test]
    async fn recusa_clara_da_primeira_escrita_e_falhou_e_so_ela() {
        for codigo in [401, 403, 404] {
            let g = Fake::novo(UserApprovalReply::AllowOnce);
            g.post_falha(
                "blobs",
                r(codigo, json!({"message": "Resource not accessible"})),
            );
            let (fila, id) = cartao(42, mudancas());
            let d = por_clique(&g, &fila, &id, 2).await.unwrap();
            let Desfecho::Falhou(msg) = &d else {
                panic!("{d:?}")
            };
            assert!(
                msg.contains("Contents") && msg.contains("nada foi criado"),
                "{msg}"
            );
            assert_eq!(estado(&fila), CardState::Failed);
            assert_eq!(g.posts().len(), 1);
        }
        // Só apagar arquivos: a primeira escrita é a árvore, e a mesma recusa depois dela não é "falhou".
        let g = Fake::novo(UserApprovalReply::AllowOnce);
        g.post_falha("trees", r(403, json!({})));
        let (fila, id) = cartao(
            42,
            vec![Mudanca {
                caminho: "velho.txt".into(),
                modo: "100644",
                conteudo: None,
            }],
        );
        assert!(matches!(
            por_clique(&g, &fila, &id, 2).await.unwrap(),
            Desfecho::Indeterminado(_)
        ));
        assert_eq!(g.posts().len(), 1);
    }

    #[tokio::test]
    async fn o_mesmo_cartao_nunca_abre_dois_prs() {
        let g = Fake::novo(UserApprovalReply::AllowOnce);
        let (fila, id) = cartao(42, mudancas());
        assert!(matches!(
            por_clique(&g, &fila, &id, 2).await.unwrap(),
            Desfecho::Confirmado { .. }
        ));
        let antes = g.chamadas.borrow().len();
        assert!(por_clique(&g, &fila, &id, 3).await.is_err());
        assert_eq!(
            g.chamadas.borrow().len(),
            antes,
            "o segundo clique não chama o GitHub"
        );
        // Indeterminado também é final: sem nova tentativa automática nem pelo cartão.
        let g = Fake::novo(UserApprovalReply::AllowOnce);
        g.post_falha("pulls", rede());
        let (fila, id) = cartao(42, mudancas());
        assert!(matches!(
            por_clique(&g, &fila, &id, 2).await.unwrap(),
            Desfecho::Indeterminado(_)
        ));
        let n = g.posts().len();
        assert!(por_clique(&g, &fila, &id, 3).await.is_err());
        assert_eq!(g.posts().len(), n);
    }

    /// O GitHub do Autônomo (J12.6): qualquer chamada dele num cartão de PR em rascunho é um erro do teste.
    struct GhDoAutonomo;

    impl crate::ajudantes::publicar::Gh for GhDoAutonomo {
        async fn postar(&self, _: &str, _: u64, _: &str) -> crate::ajudantes::publicar::Postagem {
            panic!("o Autônomo não publica PR em rascunho")
        }
        async fn ler(&self, _: &str, _: u64) -> Result<Value, String> {
            panic!("o Autônomo não lê nada daqui")
        }
        fn ativo(&self) -> Result<(), String> {
            Ok(())
        }
        fn avisar(&self, _: &str) {
            panic!("o Autônomo não avisa de PR")
        }
        fn registrar(&self, _: &str) {}
    }

    #[tokio::test]
    async fn o_autonomo_nunca_abre_pr() {
        // A regra pura: PR em rascunho pede clique mesmo com o Autônomo ligado.
        assert_eq!(
            decidir(true, Acao::PrRascunho, 0),
            Decisao::Rascunho(Motivo::ExigeClique)
        );
        // E o caminho do Autônomo para um cartão de conserta CI não publica nem toca o GitHub.
        let (fila, id) = cartao(42, mudancas());
        let dir = std::env::temp_dir().join(format!("lumen-j125-{}", std::process::id()));
        let a = crate::ajudantes::publicar::automatico(
            &GhDoAutonomo,
            &fila,
            &dir,
            true,
            "2026-12-06",
            &id,
            2,
        )
        .await;
        assert_eq!(
            a,
            crate::ajudantes::publicar::Automatico::Espera(Motivo::ExigeClique)
        );
        assert_eq!(estado(&fila), CardState::Awaiting);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn este_arquivo_so_le_e_cria_e_nao_tem_caminho_para_as_acoes_proibidas() {
        let codigo = include_str!("abrir_pr.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        let minusculo = codigo.to_ascii_lowercase();
        // Cada termo é montado em pedaços para o próprio teste não se achar.
        let proibidos = [
            ["mer", "ge"].concat(),
            ["appro", "ve"].concat(),
            ["de", "lete"].concat(),
            [".pa", "tch("].concat(),
            [".pu", "t("].concat(),
            ["--for", "ce"].concat(),
            ["\"for", "ce\""].concat(),
            ["sm", "tp"].concat(),
            ["e-", "mail"].concat(),
            ["Command", "::new"].concat(),
            ["\"pu", "sh\""].concat(),
            ["autono", "mo"].concat(),
            ["\"clo", "se\""].concat(),
            ["\"clo", "sed\""].concat(),
        ];
        for p in &proibidos {
            assert!(
                !minusculo.contains(&p.to_ascii_lowercase()),
                "abrir_pr.rs cita {p:?}"
            );
        }
        // Só os verbos GET e POST existem no trait e no GitHub de verdade.
        assert_eq!(codigo.matches("self.http.get(").count(), 1);
        assert_eq!(codigo.matches("self.http.post(").count(), 1);
        for outro in [".head(", ".request("] {
            assert!(!codigo.contains(outro), "{outro}");
        }
        // As escritas são exatamente estas cinco rotas.
        for rota in [
            "\"blobs\"",
            "\"trees\"",
            "\"commits\"",
            "\"refs\"",
            "\"pulls\"",
        ] {
            assert!(codigo.contains(rota), "{rota}");
        }
        let sem_espacos: String = codigo.chars().filter(|c| !c.is_whitespace()).collect();
        assert_eq!(sem_espacos.matches("escrever_um(g,").count(), 5);
    }
}
