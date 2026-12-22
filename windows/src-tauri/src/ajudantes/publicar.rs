//! J12.6: a publicação pelo Lumen, com o token do dono que já está no Credential Manager (o mesmo
//! dedicado da J12.0). Só comentário: uma resposta numa PR ou numa issue. O comentário da PR é um
//! comentário comum, nunca uma revisão com veredito. O PR em rascunho não passa por aqui (é a J12.0, com
//! clique de risco alto toda vez), e as demais ações do GitHub não existem neste código.
//!
//! O caminho é sempre o mesmo, com clique ou sem:
//! 1. o cartão passa de aguardando para executando, uma vez só (`Fila::iniciar_publicacao`);
//! 2. o texto sai com uma linha final dizendo que foi escrito pelo assistente do Lumen;
//! 3. um único POST, sem nova tentativa: timeout ou resposta ilegível é "indeterminado";
//! 4. o comentário é lido de volta (GET) e só então vem o recibo, com o link montado aqui, nunca o que o
//!    GitHub devolveu; leitura que falha ou não confere é "indeterminado", sem novo POST;
//! 5. o dono é avisado no chat "Mensagem para você mesmo" e o cartão vira Feito, com o link.
//!
//! No Autônomo (só nos repositórios que o dono ligou), o comentário sai sozinho até `LIMITE_DIARIO` por
//! repositório por dia. A reserva do dia é gravada em disco ANTES do POST e devolvida só se o GitHub
//! recusou de forma clara; na dúvida (timeout), a reserva fica gasta. O seguinte espera o clique.
//!
//! Tudo o que toca o mundo (rede, relógio, aviso, registro) fica atrás de `Gh`; os testes usam um fake
//! sem rede. O registro é local e redigido: nunca o texto publicado nem o token.

use std::path::Path;
use std::sync::Mutex;

use reqwest::Client;
use serde_json::{json, Value};

use super::config;
use super::fila::{Alvo, Fila};
use super::publicacao::{decidir, Acao, Contador, Decisao, Motivo};
use crate::action_cards::CardState;
use crate::proativo::estado::hash_id;

/// A última linha de todo texto que o Lumen publica.
pub const ASSINATURA: &str = "Escrito pelo assistente do Lumen.";
/// Folga sob o teto de 65 536 caracteres do GitHub.
const MAX_COMENTARIO: usize = 60_000;
const AVISO_LIMITE: &str = "Daily limit reached for this repository: publish it with your click.";

/// O texto com a linha final do assistente. Não repete a linha se ela já é a última.
pub fn com_assinatura(texto: &str) -> String {
    let base = texto.trim_end();
    let linha = format!("_{ASSINATURA}_");
    if base.ends_with(&linha) {
        return base.to_string();
    }
    format!("{base}\n\n---\n{linha}")
}

/// O que o POST devolveu, sem o corpo inteiro.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Postagem {
    /// O GitHub criou o comentário (com o id, se a resposta o trouxe).
    Criado(Option<u64>),
    /// O GitHub recusou com este status: nada foi publicado.
    Recusado(u16),
    /// Não deu para saber (tempo esgotado, conexão caiu): pode ter sido publicado.
    Incerto,
}

/// Tudo o que toca o mundo. Em produção é `Live`; nos testes, um fake sem rede.
#[allow(async_fn_in_trait)]
pub trait Gh {
    /// Um único POST do comentário em `repo` #`numero` (PR e issue usam a mesma rota de comentários).
    async fn postar(&self, repo: &str, numero: u64, corpo: &str) -> Postagem;
    /// O comentário `id`, lido de volta.
    async fn ler(&self, repo: &str, id: u64) -> Result<Value, String>;
    /// A pausa rápida corta a publicação.
    fn ativo(&self) -> Result<(), String>;
    /// Um texto para o chat do próprio dono.
    fn avisar(&self, texto: &str);
    /// Uma linha do registro local, já redigida.
    fn registrar(&self, linha: &str);
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Desfecho {
    Confirmado {
        link: String,
    },
    /// O GitHub não publicou (ou nada saiu daqui): o limite do dia é devolvido.
    Falhou(String),
    /// Pode ter sido publicado; sem link e sem nova tentativa automática.
    Indeterminado(String),
}

pub struct Entrada<'a> {
    pub repo: &'a str,
    pub numero: u64,
    pub acao: Acao,
    pub corpo: &'a str,
}

fn normalizar(s: &str) -> String {
    s.replace("\r\n", "\n").trim().to_string()
}

/// O comentário lido de volta é o que se enviou, neste repositório e nesta PR ou issue?
fn confere(lido: &Value, repo: &str, numero: u64, id: u64, enviado: &str) -> bool {
    lido["id"].as_u64() == Some(id)
        && lido["body"].as_str().map(normalizar).as_deref() == Some(normalizar(enviado).as_str())
        && lido["issue_url"].as_str().is_some_and(|u| {
            u.to_ascii_lowercase().ends_with(&format!(
                "/repos/{}/issues/{numero}",
                repo.to_ascii_lowercase()
            ))
        })
}

fn link(repo: &str, numero: u64, acao: Acao, id: u64) -> String {
    let tipo = if acao == Acao::ComentarPr {
        "pull"
    } else {
        "issues"
    };
    format!("https://github.com/{repo}/{tipo}/{numero}#issuecomment-{id}")
}

/// Posta o comentário uma vez e confere lendo de volta. Não mexe em limite nem em cartão.
pub async fn comentar<G: Gh>(g: &G, e: &Entrada<'_>) -> Desfecho {
    let repo = match config::limpar_repo(e.repo) {
        Ok(r) => r,
        Err(_) => return Desfecho::Falhou("Repositório inválido; nada foi publicado.".into()),
    };
    if !e.acao.e_comentario() {
        return Desfecho::Falhou(
            "Só comentários são publicados por aqui; nada foi publicado.".into(),
        );
    }
    let corpo = com_assinatura(e.corpo);
    if e.numero == 0
        || e.corpo.trim().is_empty()
        || corpo.chars().count() > MAX_COMENTARIO
        || corpo.contains('\0')
    {
        return Desfecho::Falhou(
            "O texto ou o alvo do comentário não é válido; nada foi publicado.".into(),
        );
    }
    if let Err(m) = g.ativo() {
        return Desfecho::Falhou(m);
    }
    match g.postar(&repo, e.numero, &corpo).await {
        Postagem::Recusado(codigo) => Desfecho::Falhou(match codigo {
            401 | 403 => "O GitHub recusou o token (veja as permissões de comentário); nada foi publicado.".to_string(),
            404 => "O GitHub não achou a PR ou a issue com este token; nada foi publicado.".to_string(),
            _ => format!("O GitHub recusou o comentário (código {codigo}); nada foi publicado."),
        }),
        Postagem::Incerto => Desfecho::Indeterminado("Não consegui confirmar o envio. Confira a PR ou a issue no GitHub antes de publicar de novo.".into()),
        Postagem::Criado(None) => Desfecho::Indeterminado("O GitHub aceitou, mas não disse qual comentário criou. Confira no GitHub; sem link verificado.".into()),
        Postagem::Criado(Some(id)) => match g.ler(&repo, id).await {
            Ok(lido) if confere(&lido, &repo, e.numero, id, &corpo) => Desfecho::Confirmado { link: link(&repo, e.numero, e.acao, id) },
            Ok(_) => Desfecho::Indeterminado("O comentário lido de volta não confere com o que foi enviado. Confira no GitHub; sem link verificado.".into()),
            Err(_) => Desfecho::Indeterminado("Publicado, mas não consegui ler de volta para conferir. Confira no GitHub; sem link verificado.".into()),
        },
    }
}

// ── O limite do dia, gravado antes de publicar ───────────────────────────────

/// Duas publicações ao mesmo tempo não leem o mesmo contador.
static RESERVA: Mutex<()> = Mutex::new(());

fn guarda() -> std::sync::MutexGuard<'static, ()> {
    RESERVA
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub enum Reserva {
    Reservado,
    /// O Autônomo não publica este (sem Autônomo, ou o limite do dia).
    Espera(Motivo),
    /// Não consegui gravar o contador: nada é publicado.
    Disco,
}

/// Decide e, se for publicar sozinho, grava o contador do dia no arquivo ANTES de qualquer POST.
pub fn reservar(dir: &Path, autonomo: bool, acao: Acao, repo: &str, dia: &str) -> Reserva {
    let _g = guarda();
    let mut c = Contador::carregar_de(dir);
    match decidir(autonomo, acao, c.hoje(repo, dia)) {
        Decisao::Rascunho(m) => Reserva::Espera(m),
        Decisao::PublicarSozinho => {
            c.contar(repo, dia);
            if c.salvar_em(dir).is_err() {
                Reserva::Disco
            } else {
                Reserva::Reservado
            }
        }
    }
}

/// Devolve a reserva de um comentário que o GitHub recusou de forma clara.
pub fn liberar(dir: &Path, repo: &str, dia: &str) {
    let _g = guarda();
    let mut c = Contador::carregar_de(dir);
    c.liberar(repo, dia);
    let _ = c.salvar_em(dir);
}

// ── Cartão e aviso ───────────────────────────────────────────────────────────

fn com_fila<R>(fila: &Mutex<Fila>, f: impl FnOnce(&mut Fila) -> R) -> R {
    f(&mut fila
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner))
}

fn resultado(d: &Desfecho) -> &'static str {
    match d {
        Desfecho::Confirmado { .. } => "confirmada",
        Desfecho::Falhou(_) => "falhou",
        Desfecho::Indeterminado(_) => "indeterminada",
    }
}

/// Fecha o cartão com o recibo, registra e avisa o dono. O registro leva só o hash do repositório.
fn encerrar<G: Gh>(g: &G, fila: &Mutex<Fila>, id: &str, alvo: &Alvo, d: &Desfecho, agora_ms: u64) {
    let (estado, mensagem, ligacao) = match d {
        Desfecho::Confirmado { link } => (
            CardState::Confirmed,
            "Publicado e conferido no GitHub.".to_string(),
            Some(link.clone()),
        ),
        Desfecho::Falhou(m) => (CardState::Failed, m.clone(), None),
        Desfecho::Indeterminado(m) => (CardState::Indeterminate, m.clone(), None),
    };
    com_fila(fila, |f| {
        let _ = f.concluir(id, estado, &mensagem, ligacao, agora_ms);
    });
    g.registrar(&format!(
        "ajudantes: publicação {} {}",
        resultado(d),
        hash_id("repo", &alvo.repo.to_ascii_lowercase())
    ));
    match d {
        Desfecho::Confirmado { link } => g.avisar(&format!("O assistente publicou um comentário em {}#{}: {link}", alvo.repo, alvo.numero)),
        Desfecho::Indeterminado(_) => g.avisar(&format!("Não consegui confirmar um comentário em {}#{}. Confira no GitHub antes de publicar de novo.", alvo.repo, alvo.numero)),
        Desfecho::Falhou(_) => {}
    }
}

/// O dono clicou em "Publicar" no cartão. O clique não gasta o limite do Autônomo (é decisão do dono).
pub async fn por_clique<G: Gh>(
    g: &G,
    fila: &Mutex<Fila>,
    id: &str,
    agora_ms: u64,
) -> Result<Desfecho, &'static str> {
    let alvo = com_fila(fila, |f| f.iniciar_publicacao(id, agora_ms))?;
    let d = comentar(
        g,
        &Entrada {
            repo: &alvo.repo,
            numero: alvo.numero,
            acao: alvo.acao,
            corpo: &alvo.corpo,
        },
    )
    .await;
    encerrar(g, fila, id, &alvo, &d, agora_ms);
    Ok(d)
}

#[derive(Debug, PartialEq, Eq)]
pub enum Automatico {
    /// O cartão fica esperando o dono: por que.
    Espera(Motivo),
    /// O ajudante não terminou: texto parcial nunca sai sozinho.
    NaoTerminou,
    /// Outra coisa já decidiu o cartão (o dono, por exemplo).
    JaDecidido,
    /// Sem gravar o contador nada sai.
    SemContador,
    Publicou(Desfecho),
}

/// O Autônomo, num cartão novo: se o repositório liga o Autônomo, o texto terminou e o limite do dia
/// deixa, publica sozinho. Qualquer outra coisa deixa o cartão esperando o clique.
pub async fn automatico<G: Gh>(
    g: &G,
    fila: &Mutex<Fila>,
    dir: &Path,
    autonomo: bool,
    dia: &str,
    id: &str,
    agora_ms: u64,
) -> Automatico {
    let Some(cartao) = com_fila(fila, |f| f.lista(agora_ms).into_iter().find(|c| c.id == id))
    else {
        return Automatico::JaDecidido;
    };
    if cartao.estado != CardState::Awaiting {
        return Automatico::JaDecidido;
    }
    if !cartao.terminou && autonomo && cartao.acao.e_comentario() {
        return Automatico::NaoTerminou;
    }
    match reservar(dir, autonomo, cartao.acao, &cartao.repo, dia) {
        Reserva::Espera(m) => {
            if m == Motivo::LimiteDiario {
                com_fila(fila, |f| f.avisar(id, AVISO_LIMITE));
            }
            return Automatico::Espera(m);
        }
        Reserva::Disco => return Automatico::SemContador,
        Reserva::Reservado => {}
    }
    let alvo = match com_fila(fila, |f| f.iniciar_publicacao(id, agora_ms)) {
        Ok(a) => a,
        Err(_) => {
            liberar(dir, &cartao.repo, dia);
            return Automatico::JaDecidido;
        }
    };
    let d = comentar(
        g,
        &Entrada {
            repo: &alvo.repo,
            numero: alvo.numero,
            acao: alvo.acao,
            corpo: &alvo.corpo,
        },
    )
    .await;
    if matches!(d, Desfecho::Falhou(_)) {
        liberar(dir, &alvo.repo, dia);
    }
    encerrar(g, fila, id, &alvo, &d, agora_ms);
    Automatico::Publicou(d)
}

// ── O GitHub de verdade ──────────────────────────────────────────────────────

/// O token e o cliente HTTP do dono (os mesmos da J12.0). Sem redirecionamento e com prazo.
pub struct Live {
    http: Client,
    token: String,
}

impl Live {
    pub async fn novo() -> Result<Live, String> {
        let (http, token) = crate::github_drafts::credentials().await?;
        Ok(Live { http, token })
    }
}

impl Gh for Live {
    async fn postar(&self, repo: &str, numero: u64, corpo: &str) -> Postagem {
        let Some((dono, nome)) = repo.split_once('/') else {
            return Postagem::Recusado(0);
        };
        let url = crate::github_drafts::api_url(&[
            "repos",
            dono,
            nome,
            "issues",
            &numero.to_string(),
            "comments",
        ]);
        // Um POST só. Tempo esgotado nunca repete uma escrita remota.
        let res = crate::github_drafts::auth(self.http.post(url), &self.token)
            .json(&json!({ "body": corpo }))
            .send()
            .await;
        let Ok(res) = res else {
            return Postagem::Incerto;
        };
        if !res.status().is_success() {
            return Postagem::Recusado(res.status().as_u16());
        }
        let id = match crate::net::read_capped(res, 200_000).await {
            Ok(bytes) => serde_json::from_slice::<Value>(&bytes)
                .ok()
                .and_then(|v| v["id"].as_u64())
                .filter(|i| *i > 0),
            Err(_) => None,
        };
        Postagem::Criado(id)
    }

    async fn ler(&self, repo: &str, id: u64) -> Result<Value, String> {
        let (dono, nome) = repo.split_once('/').ok_or("Repositório inválido.")?;
        let url = crate::github_drafts::api_url(&[
            "repos",
            dono,
            nome,
            "issues",
            "comments",
            &id.to_string(),
        ]);
        let res = crate::github_drafts::auth(self.http.get(url), &self.token)
            .send()
            .await
            .map_err(|_| "Não foi possível consultar o GitHub.")?;
        crate::github_drafts::read(res, 400_000).await
    }

    fn ativo(&self) -> Result<(), String> {
        if crate::integrations::PAUSED.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("Lumen está em pausa; nada foi publicado.".into());
        }
        Ok(())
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
    use crate::ajudantes::config::Ajudante;
    use std::cell::RefCell;

    const DIA: &str = "2026-12-06";

    /// GitHub de mentira: grava os POSTs, devolve o que o teste mandar e, a cada POST, anota quanto o
    /// arquivo do contador já dizia (a reserva tem de estar em disco antes da rede).
    struct Fake {
        dir: std::path::PathBuf,
        posts: RefCell<Vec<(String, u64, String)>>,
        gets: RefCell<Vec<u64>>,
        resposta: RefCell<Postagem>,
        leitura: RefCell<Option<Result<Value, String>>>,
        contador_no_post: RefCell<Vec<u32>>,
        avisos: RefCell<Vec<String>>,
        logs: RefCell<Vec<String>>,
        pausado: bool,
    }

    impl Fake {
        fn novo(nome: &str) -> Fake {
            let dir =
                std::env::temp_dir().join(format!("lumen-j12-pub-{nome}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            Fake {
                dir,
                posts: RefCell::default(),
                gets: RefCell::default(),
                resposta: RefCell::new(Postagem::Criado(Some(99))),
                leitura: RefCell::new(None),
                contador_no_post: RefCell::default(),
                avisos: RefCell::default(),
                logs: RefCell::default(),
                pausado: false,
            }
        }
    }

    impl Drop for Fake {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    impl Gh for Fake {
        async fn postar(&self, repo: &str, numero: u64, corpo: &str) -> Postagem {
            self.contador_no_post
                .borrow_mut()
                .push(Contador::carregar_de(&self.dir).hoje(repo, DIA));
            self.posts
                .borrow_mut()
                .push((repo.into(), numero, corpo.into()));
            self.resposta.borrow().clone()
        }
        async fn ler(&self, repo: &str, id: u64) -> Result<Value, String> {
            self.gets.borrow_mut().push(id);
            if let Some(r) = self.leitura.borrow().clone() {
                return r;
            }
            // Por padrão o GitHub devolve exatamente o último comentário enviado.
            let (r, n, corpo) = self.posts.borrow().last().cloned().unwrap();
            assert_eq!(r, repo);
            Ok(
                json!({"id": id, "body": corpo, "issue_url": format!("https://api.github.com/repos/{r}/issues/{n}")}),
            )
        }
        fn ativo(&self) -> Result<(), String> {
            if self.pausado {
                Err("pausa".into())
            } else {
                Ok(())
            }
        }
        fn avisar(&self, texto: &str) {
            self.avisos.borrow_mut().push(texto.into());
        }
        fn registrar(&self, linha: &str) {
            self.logs.borrow_mut().push(linha.into());
        }
    }

    fn fila_com(ajudante: Ajudante, numero: u64, terminou: bool) -> (Mutex<Fila>, String) {
        let mut f = Fila::default();
        let id = f.propor(
            ajudante,
            "dono/repo",
            numero,
            "título sintético",
            "Texto sintético da revisão.",
            terminou,
            "claude",
            0,
        );
        (Mutex::new(f), id)
    }

    fn estado(fila: &Mutex<Fila>, id: &str) -> crate::ajudantes::fila::Proposta {
        com_fila(fila, |f| f.lista(1))
            .into_iter()
            .find(|c| c.id == id)
            .unwrap()
    }

    #[test]
    fn o_texto_leva_a_linha_do_assistente_uma_vez_so() {
        let t = com_assinatura("Olá  \n");
        assert!(t.starts_with("Olá\n\n---\n") && t.ends_with(&format!("_{ASSINATURA}_")));
        assert_eq!(com_assinatura(&t), t);
        assert_eq!(t.matches(ASSINATURA).count(), 1);
    }

    #[tokio::test]
    async fn o_clique_publica_confere_lendo_de_volta_e_so_entao_da_o_recibo_com_link() {
        let g = Fake::novo("clique");
        let (fila, id) = fila_com(Ajudante::Revisor, 7, true);
        let d = por_clique(&g, &fila, &id, 1).await.unwrap();
        assert_eq!(
            d,
            Desfecho::Confirmado {
                link: "https://github.com/dono/repo/pull/7#issuecomment-99".into()
            }
        );
        let posts = g.posts.borrow();
        assert_eq!(posts.len(), 1, "um POST só");
        assert_eq!((posts[0].0.as_str(), posts[0].1), ("dono/repo", 7));
        assert!(
            posts[0].2.starts_with("Texto sintético da revisão.")
                && posts[0].2.ends_with(&format!("_{ASSINATURA}_")),
            "{}",
            posts[0].2
        );
        assert_eq!(*g.gets.borrow(), vec![99], "leu de volta");
        let c = estado(&fila, &id);
        assert_eq!(c.estado, CardState::Confirmed);
        let r = c.recibo.unwrap();
        assert!(
            r.publicado
                && r.link.as_deref() == Some("https://github.com/dono/repo/pull/7#issuecomment-99")
        );
        assert_eq!(g.avisos.borrow().len(), 1);
        assert!(
            g.avisos.borrow()[0].contains("dono/repo#7")
                && g.avisos.borrow()[0].contains("issuecomment-99")
        );
        // O clique não gasta o limite do Autônomo.
        assert_eq!(Contador::carregar_de(&g.dir).hoje("dono/repo", DIA), 0);
    }

    #[tokio::test]
    async fn resposta_de_issue_vai_para_a_rota_de_comentarios_e_o_link_e_de_issue() {
        let g = Fake::novo("issue");
        let (fila, id) = fila_com(Ajudante::Triagem, 12, true);
        let d = por_clique(&g, &fila, &id, 1).await.unwrap();
        assert_eq!(
            d,
            Desfecho::Confirmado {
                link: "https://github.com/dono/repo/issues/12#issuecomment-99".into()
            }
        );
    }

    #[tokio::test]
    async fn sem_a_leitura_de_volta_nao_ha_recibo_nem_novo_post() {
        for leitura in [
            Some(Err("sem rede".to_string())),
            Some(Ok(
                json!({"id": 98, "body": "x", "issue_url": "https://api.github.com/repos/dono/repo/issues/7"}),
            )),
            Some(Ok(
                json!({"id": 99, "body": "outro texto", "issue_url": "https://api.github.com/repos/dono/repo/issues/7"}),
            )),
            Some(Ok(
                json!({"id": 99, "issue_url": "https://api.github.com/repos/dono/repo/issues/7"}),
            )),
        ] {
            let g = Fake::novo("leitura");
            *g.leitura.borrow_mut() = leitura.clone();
            let (fila, id) = fila_com(Ajudante::Revisor, 7, true);
            let d = por_clique(&g, &fila, &id, 1).await.unwrap();
            assert!(matches!(d, Desfecho::Indeterminado(_)), "{leitura:?}");
            let c = estado(&fila, &id);
            assert_eq!(c.estado, CardState::Indeterminate);
            let r = c.recibo.unwrap();
            assert!(!r.publicado && r.link.is_none(), "link sem verificação");
            assert_eq!(g.posts.borrow().len(), 1, "nunca um segundo POST");
        }
        // Comentário de outra PR com o mesmo id e o mesmo texto também não confere.
        let g = Fake::novo("outra-pr");
        let (fila, id) = fila_com(Ajudante::Revisor, 7, true);
        *g.leitura.borrow_mut() = Some(Ok(
            json!({"id": 99, "body": "x", "issue_url": "https://api.github.com/repos/dono/repo/issues/8"}),
        ));
        assert!(matches!(
            por_clique(&g, &fila, &id, 1).await.unwrap(),
            Desfecho::Indeterminado(_)
        ));
    }

    #[tokio::test]
    async fn timeout_ou_resposta_sem_id_e_indeterminado_e_recusa_e_falha_sem_link() {
        for (resp, esperado) in [
            (Postagem::Incerto, CardState::Indeterminate),
            (Postagem::Criado(None), CardState::Indeterminate),
            (Postagem::Recusado(403), CardState::Failed),
            (Postagem::Recusado(404), CardState::Failed),
            (Postagem::Recusado(422), CardState::Failed),
        ] {
            let g = Fake::novo("posts");
            *g.resposta.borrow_mut() = resp.clone();
            let (fila, id) = fila_com(Ajudante::Revisor, 7, true);
            por_clique(&g, &fila, &id, 1).await.unwrap();
            let c = estado(&fila, &id);
            assert_eq!(c.estado, esperado, "{resp:?}");
            assert!(c.recibo.unwrap().link.is_none());
            assert_eq!(g.posts.borrow().len(), 1, "sem nova tentativa");
            assert!(g.gets.borrow().is_empty(), "sem id não há o que ler");
        }
    }

    #[tokio::test]
    async fn clique_duplo_ou_cartao_ja_decidido_nao_publica_de_novo() {
        let g = Fake::novo("duplo");
        let (fila, id) = fila_com(Ajudante::Revisor, 7, true);
        por_clique(&g, &fila, &id, 1).await.unwrap();
        assert!(por_clique(&g, &fila, &id, 2).await.is_err());
        assert_eq!(g.posts.borrow().len(), 1);
    }

    #[tokio::test]
    async fn pausa_rapida_nao_publica_e_pr_em_rascunho_nao_passa_por_aqui() {
        let mut g = Fake::novo("pausa");
        g.pausado = true;
        let (fila, id) = fila_com(Ajudante::Revisor, 7, true);
        let d = por_clique(&g, &fila, &id, 1).await.unwrap();
        assert!(matches!(d, Desfecho::Falhou(_)));
        assert!(g.posts.borrow().is_empty());

        let g = Fake::novo("rascunho");
        let (fila, id) = fila_com(Ajudante::ConsertaCi, 0, true);
        assert!(por_clique(&g, &fila, &id, 1).await.is_err());
        assert!(g.posts.borrow().is_empty());
        let e = Entrada {
            repo: "dono/repo",
            numero: 1,
            acao: Acao::PrRascunho,
            corpo: "x",
        };
        assert!(matches!(comentar(&g, &e).await, Desfecho::Falhou(_)));
        assert!(g.posts.borrow().is_empty());
    }

    #[tokio::test]
    async fn repositorio_sem_autonomo_nunca_publica_sozinho() {
        let g = Fake::novo("sem-autonomo");
        let (fila, id) = fila_com(Ajudante::Revisor, 7, true);
        let r = automatico(&g, &fila, &g.dir, false, DIA, &id, 1).await;
        assert_eq!(r, Automatico::Espera(Motivo::SemAutonomo));
        assert!(g.posts.borrow().is_empty() && g.avisos.borrow().is_empty());
        assert_eq!(estado(&fila, &id).estado, CardState::Awaiting);
        assert_eq!(Contador::carregar_de(&g.dir).hoje("dono/repo", DIA), 0);
    }

    #[tokio::test]
    async fn o_autonomo_publica_sozinho_e_grava_a_reserva_antes_do_post() {
        let g = Fake::novo("autonomo");
        let (fila, id) = fila_com(Ajudante::Revisor, 7, true);
        let r = automatico(&g, &fila, &g.dir, true, DIA, &id, 1).await;
        assert!(
            matches!(r, Automatico::Publicou(Desfecho::Confirmado { .. })),
            "{r:?}"
        );
        assert_eq!(
            *g.contador_no_post.borrow(),
            vec![1],
            "o arquivo já dizia 1 quando o POST saiu"
        );
        assert_eq!(Contador::carregar_de(&g.dir).hoje("dono/repo", DIA), 1);
        assert_eq!(estado(&fila, &id).estado, CardState::Confirmed);
        assert_eq!(g.avisos.borrow().len(), 1);
    }

    #[tokio::test]
    async fn o_decimo_primeiro_comentario_do_dia_vira_cartao_com_clique_e_o_contador_sobrevive_a_reiniciar(
    ) {
        let g = Fake::novo("limite");
        for n in 1..=10u64 {
            let (fila, id) = fila_com(Ajudante::Revisor, n, true);
            let r = automatico(&g, &fila, &g.dir, true, DIA, &id, 1).await;
            assert!(
                matches!(r, Automatico::Publicou(Desfecho::Confirmado { .. })),
                "{n}"
            );
        }
        assert_eq!(g.posts.borrow().len(), 10);
        // "Reiniciar": nada em memória; só o arquivo sabe dos 10.
        let (fila, id) = fila_com(Ajudante::Triagem, 11, true);
        let r = automatico(&g, &fila, &g.dir, true, DIA, &id, 1).await;
        assert_eq!(r, Automatico::Espera(Motivo::LimiteDiario));
        assert_eq!(g.posts.borrow().len(), 10, "o 11º não saiu");
        let c = estado(&fila, &id);
        assert_eq!(c.estado, CardState::Awaiting);
        assert!(!c.aviso.is_empty());
        // O dono clica e publica (o clique não depende do limite do Autônomo).
        let d = por_clique(&g, &fila, &id, 2).await.unwrap();
        assert!(matches!(d, Desfecho::Confirmado { .. }));
        assert_eq!(g.posts.borrow().len(), 11);
    }

    #[tokio::test]
    async fn recusa_clara_devolve_a_reserva_e_timeout_deixa_gasta() {
        let g = Fake::novo("devolve");
        *g.resposta.borrow_mut() = Postagem::Recusado(422);
        let (fila, id) = fila_com(Ajudante::Revisor, 7, true);
        automatico(&g, &fila, &g.dir, true, DIA, &id, 1).await;
        assert_eq!(Contador::carregar_de(&g.dir).hoje("dono/repo", DIA), 0);

        *g.resposta.borrow_mut() = Postagem::Incerto;
        let (fila, id) = fila_com(Ajudante::Revisor, 8, true);
        automatico(&g, &fila, &g.dir, true, DIA, &id, 1).await;
        assert_eq!(
            Contador::carregar_de(&g.dir).hoje("dono/repo", DIA),
            1,
            "pode ter saído: continua contado"
        );
        assert_eq!(
            g.avisos.borrow().len(),
            1,
            "o dono é avisado do indeterminado"
        );
    }

    #[tokio::test]
    async fn texto_parcial_e_pr_em_rascunho_nunca_saem_sozinhos() {
        let g = Fake::novo("parcial");
        let (fila, id) = fila_com(Ajudante::Revisor, 7, false);
        assert_eq!(
            automatico(&g, &fila, &g.dir, true, DIA, &id, 1).await,
            Automatico::NaoTerminou
        );
        let (fila, id) = fila_com(Ajudante::ConsertaCi, 0, true);
        assert_eq!(
            automatico(&g, &fila, &g.dir, true, DIA, &id, 1).await,
            Automatico::Espera(Motivo::ExigeClique)
        );
        assert!(g.posts.borrow().is_empty());
        assert_eq!(Contador::carregar_de(&g.dir).hoje("dono/repo", DIA), 0);
    }

    #[tokio::test]
    async fn o_dono_que_decidiu_antes_ganha_do_autonomo() {
        let g = Fake::novo("decidido");
        let (fila, id) = fila_com(Ajudante::Revisor, 7, true);
        com_fila(&fila, |f| f.descartar(&id, 1)).unwrap();
        assert_eq!(
            automatico(&g, &fila, &g.dir, true, DIA, &id, 2).await,
            Automatico::JaDecidido
        );
        assert!(g.posts.borrow().is_empty());
        assert_eq!(Contador::carregar_de(&g.dir).hoje("dono/repo", DIA), 0);
    }

    #[tokio::test]
    async fn o_registro_nao_leva_texto_nem_nome_de_repositorio() {
        let g = Fake::novo("registro");
        let (fila, id) = fila_com(Ajudante::Revisor, 7, true);
        por_clique(&g, &fila, &id, 1).await.unwrap();
        let logs = g.logs.borrow();
        assert_eq!(logs.len(), 1);
        for l in logs.iter() {
            assert!(
                !l.contains("Texto sintético")
                    && !l.contains("dono/repo")
                    && !l.contains("github_pat_"),
                "{l}"
            );
        }
    }

    #[test]
    fn nenhuma_das_acoes_proibidas_existe_neste_codigo() {
        let codigo = include_str!("publicar.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap()
            .to_ascii_lowercase();
        let proibidos = [
            ["mer", "ge"].concat(),
            ["ap", "prove"].concat(),
            ["pu", "sh"].concat(),
            ["de", "lete"].concat(),
            ["clo", "se"].concat(),
            ["--for", "ce"].concat(),
            ["sm", "tp"].concat(),
            ["send", "_mail"].concat(),
            ["e-", "mail"].concat(),
            ["review", "_state"].concat(),
            ["pul", "ls/"].concat(),
            ["\"", "event\""].concat(),
        ];
        for termo in &proibidos {
            assert!(
                !codigo.contains(termo.as_str()),
                "o código de publicação cita {termo:?}"
            );
        }
        // Só há dois pedidos ao GitHub: o POST do comentário e o GET que o lê de volta.
        assert_eq!(codigo.matches(".post(").count(), 1);
        assert_eq!(codigo.matches(".get(").count(), 1);
    }
}
