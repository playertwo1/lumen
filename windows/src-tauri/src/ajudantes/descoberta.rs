//! J12.3 e J12.4: a descoberta de trabalho. Para cada repositório com o revisor ou a triagem ligados, lê
//! as PRs e as issues abertas pela API do GitHub (só leitura, com o token de leitura que o Lumen já
//! guarda no Credential Manager) e separa o que é novo: criado há pouco, de gente (não de bot), PR que
//! não é rascunho e item que ainda não foi tratado.
//!
//! Nada aqui é laço nem timer: quem chama (o vigia da J9 ou o botão "Rodar agora") decide quando. Com
//! nenhum ajudante ligado, ou sem pasta associada ao repositório, nem a API é consultada.
//!
//! A leitura da rede fica atrás de `Github`; os testes usam um fake. O que se guarda em disco é só o
//! hash do item já tratado, nunca texto de PR ou de issue.

use std::future::Future;
use std::path::{Path, PathBuf};

use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Semaphore;

use super::config::{Ajudante, RepoConfig};
use super::pedido;
use crate::proativo::estado::hash_id;

/// Só entra o que foi aberto nesta janela: ligar o ajudante num repositório antigo não revisa o histórico.
pub const JANELA_MS: i64 = 3 * 24 * 3_600_000;
pub const POR_REPO: usize = 2;
pub const POR_RODADA: usize = 6;
/// Limite de requisições simultâneas à API do GitHub durante a descoberta.
const MAX_CONCORRENCIA_GITHUB: usize = 6;
/// Intervalo entre duas leituras do GitHub no vigia (a regra do vigia é no mínimo 1 minuto).
pub const INTERVALO_MS: i64 = 5 * 60_000;
pub const MAX_TRATADOS: usize = 500;
const MAX_LISTA: usize = 1_500_000;
const MAX_DIFF_BAIXADO: usize = 1_000_000;
const ARQUIVO: &str = "tratados.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tipo {
    Pr,
    Issue,
}

impl Tipo {
    pub fn ajudante(self) -> Ajudante {
        match self {
            Tipo::Pr => Ajudante::Revisor,
            Tipo::Issue => Ajudante::Triagem,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Item {
    pub tipo: Tipo,
    /// `dono/nome`.
    pub repo: String,
    pub numero: u64,
    pub titulo: String,
    pub corpo: String,
    pub autor: String,
    pub criado_ms: i64,
    /// Commit-base da PR (40 hexadecimais) ou vazio.
    pub base_sha: String,
}

impl Item {
    /// Identifica "este ajudante já tratou este item" sem guardar nada do conteúdo.
    pub fn chave(&self) -> String {
        hash_id(
            "aj",
            &format!(
                "{:?}:{}#{}",
                self.tipo,
                self.repo.to_ascii_lowercase(),
                self.numero
            ),
        )
    }
}

// ── Leitura da resposta do GitHub ────────────────────────────────────────────

/// `2026-12-06T10:20:30Z` em milissegundos desde 1970. Qualquer outro formato é `None`.
pub fn iso_para_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 20
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
        || b[19] != b'Z'
    {
        return None;
    }
    let n = |a: usize, z: usize| s.get(a..z)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (
        n(0, 4)?,
        n(5, 7)?,
        n(8, 10)?,
        n(11, 13)?,
        n(14, 16)?,
        n(17, 19)?,
    );
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 60 {
        return None;
    }
    Some(((crate::tasks::model::days_from_civil(y, mo, d) * 24 + h) * 60 + mi) * 60_000 + se * 1000)
}

fn hex40(s: &str) -> String {
    if s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()) {
        s.to_string()
    } else {
        String::new()
    }
}

fn de_bot(v: &Value) -> bool {
    v["user"]["type"].as_str() == Some("Bot")
}

fn item_de(v: &Value, tipo: Tipo, repo: &str) -> Option<Item> {
    Some(Item {
        tipo,
        repo: repo.to_string(),
        numero: v["number"].as_u64().filter(|n| *n > 0)?,
        titulo: v["title"].as_str()?.to_string(),
        corpo: v["body"].as_str().unwrap_or("").to_string(),
        autor: v["user"]["login"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(60)
            .collect(),
        criado_ms: iso_para_ms(v["created_at"].as_str()?)?,
        base_sha: hex40(v["base"]["sha"].as_str().unwrap_or("")),
    })
}

/// As PRs abertas que o revisor pode pegar: sem rascunho e sem as de bot.
pub fn ler_prs(json: &Value, repo: &str) -> Vec<Item> {
    json.as_array()
        .map(|l| {
            l.iter()
                .filter(|v| v["draft"].as_bool() != Some(true) && !de_bot(v))
                .filter_map(|v| item_de(v, Tipo::Pr, repo))
                .collect()
        })
        .unwrap_or_default()
}

/// As issues abertas (a lista do GitHub também traz PRs, que saem aqui). As de bot ficam de fora.
pub fn ler_issues(json: &Value, repo: &str) -> Vec<Item> {
    json.as_array()
        .map(|l| {
            l.iter()
                .filter(|v| v.get("pull_request").is_none() && !de_bot(v))
                .filter_map(|v| item_de(v, Tipo::Issue, repo))
                .collect()
        })
        .unwrap_or_default()
}

// ── O que já foi tratado ─────────────────────────────────────────────────────

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Tratados {
    chaves: Vec<String>,
}

impl Tratados {
    pub fn contem(&self, chave: &str) -> bool {
        self.chaves.iter().any(|c| c == chave)
    }

    pub fn marcar(&mut self, chave: String) {
        if self.contem(&chave) {
            return;
        }
        self.chaves.push(chave);
        if self.chaves.len() > MAX_TRATADOS {
            self.chaves.remove(0);
        }
    }

    #[allow(dead_code)]
    pub fn len(&self) -> usize {
        self.chaves.len()
    }

    pub fn carregar_de(dir: &Path) -> Tratados {
        Self::carregar_arquivo(dir, ARQUIVO)
    }

    /// O mesmo formato num outro arquivo (o conserta CI guarda as execuções já tratadas à parte, para
    /// não disputar a gravação com a rodada de PRs e issues).
    pub fn carregar_arquivo(dir: &Path, arquivo: &str) -> Tratados {
        std::fs::read(dir.join(arquivo))
            .ok()
            .and_then(|b| serde_json::from_slice::<Tratados>(&b).ok())
            .map_or_else(Tratados::default, |mut t| {
                // Arquivo editado à mão: só entra o que tem o formato do hash.
                t.chaves.retain(|c| {
                    c.starts_with("aj-")
                        && c.len() == 19
                        && c[3..].bytes().all(|b| b.is_ascii_hexdigit())
                });
                let sobra = t.chaves.len().saturating_sub(MAX_TRATADOS);
                t.chaves.drain(..sobra);
                t
            })
    }

    pub fn salvar_em(&self, dir: &Path) -> Result<(), String> {
        self.salvar_arquivo(dir, ARQUIVO)
    }

    pub fn salvar_arquivo(&self, dir: &Path, arquivo: &str) -> Result<(), String> {
        let bytes = serde_json::to_vec(self).map_err(|e| e.to_string())?;
        crate::tasks::store::write_atomic(&dir.join(arquivo), &bytes)
    }
}

// ── A leitura do GitHub, atrás de uma porta ──────────────────────────────────

#[allow(async_fn_in_trait)]
pub trait Github {
    async fn prs_abertas(&self, repo: &str) -> Result<Vec<Item>, String>;
    async fn issues_abertas(&self, repo: &str) -> Result<Vec<Item>, String>;
    /// O diff da PR em texto. Quando passa do limite de download, vem cortado.
    async fn diff(&self, repo: &str, numero: u64) -> Result<String, String>;
}

// ── O plano de uma rodada ────────────────────────────────────────────────────

/// Um item novo, com o pedido já montado, pronto para o executor.
#[derive(Clone, Debug)]
pub struct Trabalho {
    pub item: Item,
    pub repo_local: PathBuf,
    /// Commit-base da PR (hexadecimal) ou `HEAD`.
    pub referencia: String,
    pub instrucao: String,
}

impl Trabalho {
    pub fn ajudante(&self) -> Ajudante {
        self.item.tipo.ajudante()
    }
}

#[derive(Debug, Default)]
pub struct Plano {
    pub trabalhos: Vec<Trabalho>,
    /// Repositórios com ajudante ligado e sem pasta associada: não rodam, e a tela avisa.
    pub sem_pasta: Vec<String>,
    /// Leituras do GitHub que falharam nesta rodada.
    pub erros: u32,
}

/// Há algum repositório com revisor ou triagem ligados? Sem isso nada é lido.
pub fn algum_ligado(config: &[RepoConfig]) -> bool {
    config.iter().any(|c| c.revisor || c.triagem)
}

fn novo(item: &Item, agora_ms: i64, tratados: &Tratados) -> bool {
    agora_ms - item.criado_ms <= JANELA_MS && !tratados.contem(&item.chave())
}

struct IssuesOnda {
    parecidas: Vec<(u64, String)>,
    itens: Vec<Item>,
}

struct RepoOnda<'a> {
    repo: &'a str,
    pasta: Option<PathBuf>,
    prs: Option<Result<Vec<Item>, String>>,
    issues: Option<Result<IssuesOnda, String>>,
}

/// Adquire uma permissão do semáforo só pelo tempo de uma chamada HTTP, evitando deadlock.
async fn com_permissao<T, F>(semaforo: &Semaphore, chamada: F) -> Result<T, String>
where
    F: Future<Output = Result<T, String>>,
{
    let _permissao = semaforo
        .acquire()
        .await
        .map_err(|_| "Semáforo fechado.".to_string())?;
    chamada.await
}

/// Lê o GitHub e devolve o que há de novo. `pasta_de` diz a cópia local de um repositório (a que o
/// dono associou). Mais antigo primeiro, no máximo `POR_REPO` por repositório e `POR_RODADA` no total.
pub async fn planejar<G: Github>(
    g: &G,
    config: &[RepoConfig],
    tratados: &Tratados,
    pasta_de: &(dyn Fn(&str) -> Option<PathBuf> + Sync),
    agora_ms: i64,
) -> Plano {
    let mut plano = Plano::default();
    if !algum_ligado(config) {
        return plano;
    }
    let ativos: Vec<&RepoConfig> = config.iter().filter(|c| c.revisor || c.triagem).collect();
    let semaforo = Semaphore::new(MAX_CONCORRENCIA_GITHUB);

    for onda in ativos.chunks(MAX_CONCORRENCIA_GITHUB) {
        if plano.trabalhos.len() >= POR_RODADA {
            break;
        }
        // Verifica a pasta local antes de abrir qualquer requisição ao GitHub.
        let entradas: Vec<(&RepoConfig, Option<PathBuf>)> =
            onda.iter().map(|c| (*c, pasta_de(&c.repo))).collect();

        let resultados_onda: Vec<RepoOnda<'_>> =
            join_all(entradas.into_iter().map(|(c, pasta)| {
                let semaforo = &semaforo;
                async move {
                    let Some(pasta) = pasta else {
                        return RepoOnda {
                            repo: &c.repo,
                            pasta: None,
                            prs: None,
                            issues: None,
                        };
                    };
                    let (prs_brutas, issues_brutas) = tokio::join!(
                        async {
                            if c.revisor {
                                Some(com_permissao(semaforo, g.prs_abertas(&c.repo)).await)
                            } else {
                                None
                            }
                        },
                        async {
                            if c.triagem {
                                Some(com_permissao(semaforo, g.issues_abertas(&c.repo)).await)
                            } else {
                                None
                            }
                        },
                    );
                    let prs = prs_brutas.map(|res| {
                        res.map(|mut itens| {
                            itens.retain(|i| novo(i, agora_ms, tratados));
                            itens.sort_by_key(|i| i.criado_ms);
                            itens.truncate(POR_REPO);
                            itens
                        })
                    });
                    let issues = issues_brutas.map(|res| {
                        res.map(|mut itens| {
                            let parecidas: Vec<(u64, String)> =
                                itens.iter().map(|i| (i.numero, i.titulo.clone())).collect();
                            itens.retain(|i| novo(i, agora_ms, tratados));
                            itens.sort_by_key(|i| i.criado_ms);
                            itens.truncate(POR_REPO);
                            IssuesOnda { parecidas, itens }
                        })
                    });
                    RepoOnda {
                        repo: &c.repo,
                        pasta: Some(pasta),
                        prs,
                        issues,
                    }
                }
            }))
            .await;

        let mut diffs = join_all(
            resultados_onda
                .iter()
                .filter_map(|r| {
                    r.prs
                        .as_ref()
                        .and_then(|res| res.as_ref().ok())
                        .map(|itens| (r.repo, itens))
                })
                .flat_map(|(repo, itens)| {
                    let semaforo = &semaforo;
                    itens
                        .iter()
                        .map(move |item| com_permissao(semaforo, g.diff(repo, item.numero)))
                }),
        )
        .await
        .into_iter();

        for repo in resultados_onda {
            if plano.trabalhos.len() >= POR_RODADA {
                break;
            }
            let Some(pasta) = repo.pasta else {
                plano.sem_pasta.push(repo.repo.to_string());
                continue;
            };
            if let Some(prs) = repo.prs {
                match prs {
                    Ok(itens) => {
                        for item in itens {
                            if plano.trabalhos.len() >= POR_RODADA {
                                break;
                            }
                            match diffs.next() {
                                Some(Ok(diff)) => {
                                    let referencia = if item.base_sha.is_empty() {
                                        "HEAD".to_string()
                                    } else {
                                        item.base_sha.clone()
                                    };
                                    let instrucao = pedido::revisao(&item, &diff);
                                    plano.trabalhos.push(Trabalho {
                                        item,
                                        repo_local: pasta.clone(),
                                        referencia,
                                        instrucao,
                                    });
                                }
                                Some(Err(_)) | None => plano.erros += 1,
                            }
                        }
                    }
                    Err(_) => plano.erros += 1,
                }
            }
            if plano.trabalhos.len() < POR_RODADA {
                if let Some(issues) = repo.issues {
                    match issues {
                        Ok(IssuesOnda { parecidas, itens }) => {
                            for item in itens {
                                if plano.trabalhos.len() >= POR_RODADA {
                                    break;
                                }
                                let instrucao = pedido::triagem(&item, &parecidas);
                                plano.trabalhos.push(Trabalho {
                                    item,
                                    repo_local: pasta.clone(),
                                    referencia: "HEAD".into(),
                                    instrucao,
                                });
                            }
                        }
                        Err(_) => plano.erros += 1,
                    }
                }
            }
        }
    }
    plano
}

// ── A leitura de verdade (token de leitura no Credential Manager) ─────────────

const API: &str = "https://api.github.com";

pub struct Live {
    http: reqwest::Client,
    token: String,
}

impl Live {
    pub async fn novo() -> Result<Live, String> {
        let token = crate::github_conta::token_leitura_async().await.ok_or("Conecte o GitHub em Ajustes → Integrações → GitHub, com o botão Conectar com o GitHub.")?;
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "Não foi possível configurar a conexão com o GitHub.")?;
        Ok(Live { http, token })
    }

    fn url(repo: &str, tail: &[&str]) -> Result<reqwest::Url, String> {
        let (dono, nome) = repo.split_once('/').ok_or("Repositório inválido.")?;
        let mut url = reqwest::Url::parse(API).map_err(|e| e.to_string())?;
        url.path_segments_mut()
            .map_err(|_| "URL inválida.")?
            .extend(["repos", dono, nome])
            .extend(tail);
        Ok(url)
    }

    async fn pedir(&self, url: reqwest::Url, accept: &str) -> Result<reqwest::Response, String> {
        let res = self
            .http
            .get(url)
            .bearer_auth(&self.token)
            .header("User-Agent", "Lumen-Ajudantes")
            .header("Accept", accept)
            .header("X-GitHub-Api-Version", "2022-11-28")
            .send()
            .await
            .map_err(|_| "Não foi possível consultar o GitHub.".to_string())?;
        if res.status().is_success() {
            Ok(res)
        } else {
            Err("O GitHub não retornou os dados esperados.".into())
        }
    }

    async fn json(&self, mut url: reqwest::Url) -> Result<Value, String> {
        url.query_pairs_mut()
            .append_pair("state", "open")
            .append_pair("sort", "created")
            .append_pair("direction", "desc")
            .append_pair("per_page", "30");
        let res = self.pedir(url, "application/vnd.github+json").await?;
        let bytes = crate::net::read_capped(res, MAX_LISTA).await?;
        serde_json::from_slice(&bytes).map_err(|_| "Resposta inválida do GitHub.".into())
    }
}

impl Github for Live {
    async fn prs_abertas(&self, repo: &str) -> Result<Vec<Item>, String> {
        Ok(ler_prs(
            &self.json(Self::url(repo, &["pulls"])?).await?,
            repo,
        ))
    }

    async fn issues_abertas(&self, repo: &str) -> Result<Vec<Item>, String> {
        Ok(ler_issues(
            &self.json(Self::url(repo, &["issues"])?).await?,
            repo,
        ))
    }

    async fn diff(&self, repo: &str, numero: u64) -> Result<String, String> {
        let mut res = self
            .pedir(
                Self::url(repo, &["pulls", &numero.to_string()])?,
                "application/vnd.github.diff",
            )
            .await?;
        // Passou do limite: guarda o começo (o pedido corta de novo) em vez de falhar.
        let mut corpo = Vec::new();
        while let Some(parte) = res
            .chunk()
            .await
            .map_err(|_| "Não foi possível ler o diff.".to_string())?
        {
            corpo.extend_from_slice(&parte);
            if corpo.len() >= MAX_DIFF_BAIXADO {
                break;
            }
        }
        Ok(String::from_utf8_lossy(&corpo).into_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::{Cell, RefCell};

    const AGORA: i64 = 1_796_000_000_000; // 2026-11-30, só uma data fixa para o teste

    #[derive(Default)]
    struct Fake {
        prs: Vec<Item>,
        issues: Vec<Item>,
        chamadas: RefCell<Vec<String>>,
        diff_falha: Cell<bool>,
    }

    impl Github for Fake {
        async fn prs_abertas(&self, repo: &str) -> Result<Vec<Item>, String> {
            self.chamadas.borrow_mut().push(format!("prs {repo}"));
            Ok(self
                .prs
                .iter()
                .filter(|i| i.repo == repo)
                .cloned()
                .collect())
        }
        async fn issues_abertas(&self, repo: &str) -> Result<Vec<Item>, String> {
            self.chamadas.borrow_mut().push(format!("issues {repo}"));
            Ok(self
                .issues
                .iter()
                .filter(|i| i.repo == repo)
                .cloned()
                .collect())
        }
        async fn diff(&self, repo: &str, numero: u64) -> Result<String, String> {
            self.chamadas
                .borrow_mut()
                .push(format!("diff {repo}#{numero}"));
            if self.diff_falha.get() {
                Err("sem rede".into())
            } else {
                Ok(format!("diff sintético {numero}"))
            }
        }
    }

    fn item(tipo: Tipo, repo: &str, numero: u64, idade_ms: i64) -> Item {
        Item {
            tipo,
            repo: repo.into(),
            numero,
            titulo: format!("título {numero}"),
            corpo: "corpo".into(),
            autor: "alguem".into(),
            criado_ms: AGORA - idade_ms,
            base_sha: "a".repeat(40),
        }
    }

    fn cfg(repo: &str, revisor: bool, triagem: bool) -> RepoConfig {
        RepoConfig {
            repo: repo.into(),
            revisor,
            triagem,
            ..RepoConfig::default()
        }
    }

    fn com_pasta(_: &str) -> Option<PathBuf> {
        Some(PathBuf::from(if cfg!(windows) {
            "C:/dados/copia"
        } else {
            "/dados/copia"
        }))
    }

    #[tokio::test]
    async fn com_todos_os_ajudantes_desligados_nada_e_lido() {
        let g = Fake {
            prs: vec![item(Tipo::Pr, "dono/repo", 1, 1000)],
            ..Fake::default()
        };
        let plano = planejar(&g, &[], &Tratados::default(), &com_pasta, AGORA).await;
        assert!(plano.trabalhos.is_empty() && plano.sem_pasta.is_empty());
        // Uma linha só com o conserta CI (que não é desta rodada) também não lê nada.
        let so_ci = RepoConfig {
            repo: "dono/repo".into(),
            conserta_ci: true,
            ..RepoConfig::default()
        };
        planejar(&g, &[so_ci], &Tratados::default(), &com_pasta, AGORA).await;
        assert!(g.chamadas.borrow().is_empty());
        assert!(!algum_ligado(&[]));
    }

    #[tokio::test]
    async fn so_le_o_que_o_repositorio_ligou() {
        let g = Fake {
            prs: vec![
                item(Tipo::Pr, "dono/a", 1, 1000),
                item(Tipo::Pr, "dono/b", 2, 1000),
            ],
            issues: vec![item(Tipo::Issue, "dono/a", 3, 1000)],
            ..Fake::default()
        };
        // `a` só com revisor; `b` desligado (nem entra na configuração); `c` só com triagem.
        let plano = planejar(
            &g,
            &[cfg("dono/a", true, false), cfg("dono/c", false, true)],
            &Tratados::default(),
            &com_pasta,
            AGORA,
        )
        .await;
        let chamadas = g.chamadas.borrow().clone();
        assert!(
            chamadas.contains(&"prs dono/a".to_string())
                && chamadas.contains(&"issues dono/c".to_string())
        );
        assert!(
            !chamadas
                .iter()
                .any(|c| c.contains("dono/b") || c == "issues dono/a"),
            "{chamadas:?}"
        );
        assert_eq!(plano.trabalhos.len(), 1);
        assert_eq!(plano.trabalhos[0].item.numero, 1);
        assert_eq!(plano.trabalhos[0].ajudante(), Ajudante::Revisor);
    }

    #[tokio::test]
    async fn item_ja_tratado_nao_volta() {
        let pr = item(Tipo::Pr, "dono/repo", 5, 1000);
        let g = Fake {
            prs: vec![pr.clone(), item(Tipo::Pr, "dono/repo", 6, 2000)],
            ..Fake::default()
        };
        let mut tratados = Tratados::default();
        tratados.marcar(pr.chave());
        let plano = planejar(
            &g,
            &[cfg("dono/repo", true, false)],
            &tratados,
            &com_pasta,
            AGORA,
        )
        .await;
        assert_eq!(
            plano
                .trabalhos
                .iter()
                .map(|t| t.item.numero)
                .collect::<Vec<_>>(),
            [6]
        );
        // PR e issue com o mesmo número são itens diferentes.
        assert_ne!(
            item(Tipo::Pr, "dono/repo", 5, 0).chave(),
            item(Tipo::Issue, "dono/repo", 5, 0).chave()
        );
        assert_eq!(
            item(Tipo::Pr, "DONO/Repo", 5, 0).chave(),
            item(Tipo::Pr, "dono/repo", 5, 9).chave()
        );
    }

    #[tokio::test]
    async fn repositorio_sem_pasta_nao_roda_nem_consulta_o_github() {
        let g = Fake {
            prs: vec![item(Tipo::Pr, "dono/repo", 1, 1000)],
            ..Fake::default()
        };
        let sem: &(dyn Fn(&str) -> Option<PathBuf> + Sync) = &|_| None;
        let plano = planejar(
            &g,
            &[cfg("dono/repo", true, true)],
            &Tratados::default(),
            sem,
            AGORA,
        )
        .await;
        assert!(plano.trabalhos.is_empty());
        assert_eq!(plano.sem_pasta, ["dono/repo"]);
        assert!(g.chamadas.borrow().is_empty());
    }

    #[tokio::test]
    async fn so_entra_o_recente_o_mais_antigo_primeiro_e_com_teto() {
        let dia = 24 * 3_600_000;
        let g = Fake {
            prs: vec![
                item(Tipo::Pr, "dono/repo", 1, 10 * dia), // velha demais
                item(Tipo::Pr, "dono/repo", 2, 2 * dia),
                item(Tipo::Pr, "dono/repo", 3, dia),
                item(Tipo::Pr, "dono/repo", 4, 1000),
            ],
            ..Fake::default()
        };
        let plano = planejar(
            &g,
            &[cfg("dono/repo", true, false)],
            &Tratados::default(),
            &com_pasta,
            AGORA,
        )
        .await;
        assert_eq!(
            plano
                .trabalhos
                .iter()
                .map(|t| t.item.numero)
                .collect::<Vec<_>>(),
            [2, 3],
            "teto de {POR_REPO} por repositório"
        );
        // Teto da rodada.
        let muitos: Vec<Item> = (0..5)
            .flat_map(|r| (1..=2).map(move |n| item(Tipo::Pr, &format!("dono/r{r}"), n, 1000)))
            .collect();
        let g = Fake {
            prs: muitos,
            ..Fake::default()
        };
        let config: Vec<RepoConfig> = (0..5)
            .map(|r| cfg(&format!("dono/r{r}"), true, false))
            .collect();
        let plano = planejar(&g, &config, &Tratados::default(), &com_pasta, AGORA).await;
        assert_eq!(plano.trabalhos.len(), POR_RODADA);
    }

    #[tokio::test]
    async fn a_pr_usa_o_commit_base_e_a_issue_o_head_com_as_outras_issues_como_contexto() {
        let g = Fake {
            prs: vec![item(Tipo::Pr, "dono/repo", 1, 1000)],
            issues: vec![
                item(Tipo::Issue, "dono/repo", 8, 500),
                item(Tipo::Issue, "dono/repo", 9, 5 * 24 * 3_600_000),
            ],
            ..Fake::default()
        };
        let plano = planejar(
            &g,
            &[cfg("dono/repo", true, true)],
            &Tratados::default(),
            &com_pasta,
            AGORA,
        )
        .await;
        assert_eq!(plano.trabalhos.len(), 2);
        assert_eq!(plano.trabalhos[0].referencia, "a".repeat(40));
        assert!(plano.trabalhos[0].instrucao.contains("diff sintético 1"));
        assert_eq!(plano.trabalhos[1].referencia, "HEAD");
        // A issue velha não é tratada, mas serve de candidata a duplicada.
        assert!(plano.trabalhos[1].instrucao.contains("#9: título 9"));
        assert!(!plano.trabalhos[1].instrucao.contains("#8: título 8"));
    }

    #[tokio::test]
    async fn falha_ao_baixar_o_diff_nao_cria_trabalho() {
        let g = Fake {
            prs: vec![item(Tipo::Pr, "dono/repo", 1, 1000)],
            ..Fake::default()
        };
        g.diff_falha.set(true);
        let plano = planejar(
            &g,
            &[cfg("dono/repo", true, false)],
            &Tratados::default(),
            &com_pasta,
            AGORA,
        )
        .await;
        assert!(plano.trabalhos.is_empty());
        assert_eq!(plano.erros, 1);
    }

    #[test]
    fn le_a_resposta_do_github_sem_rascunho_nem_bot_nem_pr_na_lista_de_issues() {
        let prs = json!([
            {"number": 1, "title": "t1", "body": null, "draft": false, "user": {"login": "ana", "type": "User"}, "created_at": "2026-11-30T10:00:00Z", "base": {"sha": "b".repeat(40)}},
            {"number": 2, "title": "rascunho", "draft": true, "user": {"login": "ana"}, "created_at": "2026-11-30T10:00:00Z"},
            {"number": 3, "title": "bot", "user": {"login": "dependabot[bot]", "type": "Bot"}, "created_at": "2026-11-30T10:00:00Z"},
            {"number": 4, "title": "sem data", "user": {"login": "ana"}},
            {"title": "sem número", "created_at": "2026-11-30T10:00:00Z"}
        ]);
        let l = ler_prs(&prs, "dono/repo");
        assert_eq!(l.len(), 1);
        assert_eq!(
            (l[0].numero, l[0].corpo.as_str(), l[0].base_sha.len()),
            (1, "", 40)
        );
        let issues = json!([
            {"number": 10, "title": "i", "body": "b", "user": {"login": "ana"}, "created_at": "2026-11-30T10:00:00Z"},
            {"number": 11, "title": "é PR", "pull_request": {}, "user": {"login": "ana"}, "created_at": "2026-11-30T10:00:00Z"}
        ]);
        assert_eq!(
            ler_issues(&issues, "dono/repo")
                .iter()
                .map(|i| i.numero)
                .collect::<Vec<_>>(),
            [10]
        );
        assert!(ler_prs(&json!({"message": "Bad credentials"}), "dono/repo").is_empty());
    }

    #[test]
    fn a_data_do_github_vira_milissegundos() {
        assert_eq!(iso_para_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(iso_para_ms("2000-03-01T00:00:00Z"), Some(951_868_800_000));
        assert_eq!(iso_para_ms("2026-12-06T10:20:30Z"), Some(1_796_552_430_000));
        for ruim in [
            "",
            "2026-12-06",
            "2026-13-06T10:20:30Z",
            "2026-12-06 10:20:30Z",
            "2026-12-06T10:20:30+00:00",
            "abcd-ef-ghTij:kl:mnZ",
        ] {
            assert_eq!(iso_para_ms(ruim), None, "{ruim}");
        }
    }

    #[test]
    fn os_tratados_guardam_so_hashes_com_teto_e_ignoram_arquivo_adulterado() {
        let dir = std::env::temp_dir().join(format!("lumen-ajudantes-trat-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut t = Tratados::default();
        let chave = item(Tipo::Pr, "dono/repo", 1, 0).chave();
        t.marcar(chave.clone());
        t.marcar(chave.clone());
        assert_eq!(t.len(), 1);
        t.salvar_em(&dir).unwrap();
        let texto = std::fs::read_to_string(dir.join(ARQUIVO)).unwrap();
        assert!(
            texto.contains("aj-") && !texto.contains("dono") && !texto.contains("título"),
            "{texto}"
        );
        assert!(Tratados::carregar_de(&dir).contem(&chave));
        std::fs::write(
            dir.join(ARQUIVO),
            r#"{"chaves":["dono/repo#1","aj-zzzz","aj-0123456789abcdef"]}"#,
        )
        .unwrap();
        assert_eq!(Tratados::carregar_de(&dir).len(), 1);
        std::fs::write(dir.join(ARQUIVO), "lixo").unwrap();
        assert_eq!(Tratados::carregar_de(&dir).len(), 0);
        for i in 0..MAX_TRATADOS + 5 {
            t.marcar(format!("aj-{i:016x}"));
        }
        assert_eq!(t.len(), MAX_TRATADOS);
        assert!(!t.contem(&chave), "o mais antigo sai primeiro");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn o_intervalo_respeita_o_minimo_do_vigia() {
        const { assert!(INTERVALO_MS >= 60_000) };
    }

    struct FakeLento {
        prs: Vec<Item>,
        issues: Vec<Item>,
        atraso: std::time::Duration,
        em_voo: Cell<usize>,
        pico_em_voo: Cell<usize>,
        chamadas: RefCell<Vec<String>>,
        falhar_diffs: Vec<(String, u64)>,
        falhar_prs: Vec<String>,
        falhar_issues: Vec<String>,
    }

    impl FakeLento {
        fn novo(atraso: std::time::Duration) -> Self {
            Self {
                prs: Vec::new(),
                issues: Vec::new(),
                atraso,
                em_voo: Cell::new(0),
                pico_em_voo: Cell::new(0),
                chamadas: RefCell::new(Vec::new()),
                falhar_diffs: Vec::new(),
                falhar_prs: Vec::new(),
                falhar_issues: Vec::new(),
            }
        }

        async fn esperar(&self, rotulo: String) {
            self.chamadas.borrow_mut().push(rotulo);
            let atual = self.em_voo.get() + 1;
            self.em_voo.set(atual);
            if atual > self.pico_em_voo.get() {
                self.pico_em_voo.set(atual);
            }
            tokio::time::sleep(self.atraso).await;
            self.em_voo.set(self.em_voo.get() - 1);
        }
    }

    impl Github for FakeLento {
        async fn prs_abertas(&self, repo: &str) -> Result<Vec<Item>, String> {
            self.esperar(format!("prs {repo}")).await;
            if self.falhar_prs.iter().any(|r| r == repo) {
                return Err("falha prs".into());
            }
            Ok(self
                .prs
                .iter()
                .filter(|i| i.repo == repo)
                .cloned()
                .collect())
        }

        async fn issues_abertas(&self, repo: &str) -> Result<Vec<Item>, String> {
            self.esperar(format!("issues {repo}")).await;
            if self.falhar_issues.iter().any(|r| r == repo) {
                return Err("falha issues".into());
            }
            Ok(self
                .issues
                .iter()
                .filter(|i| i.repo == repo)
                .cloned()
                .collect())
        }

        async fn diff(&self, repo: &str, numero: u64) -> Result<String, String> {
            self.esperar(format!("diff {repo}#{numero}")).await;
            if self
                .falhar_diffs
                .iter()
                .any(|(r, n)| r == repo && *n == numero)
            {
                return Err("falha diff".into());
            }
            Ok(format!("diff sintético {repo}#{numero}"))
        }
    }

    #[tokio::test]
    async fn descoberta_ociosa_de_30_repos_roda_em_ondas_com_concorrencia_limitada() {
        let atraso = std::time::Duration::from_millis(25);
        let g = FakeLento::novo(atraso);
        let config: Vec<RepoConfig> = (0..30)
            .map(|i| cfg(&format!("dono/r{i:02}"), true, true))
            .collect();

        let inicio = tokio::time::Instant::now();
        let plano = planejar(&g, &config, &Tratados::default(), &com_pasta, AGORA).await;
        let decorrido = inicio.elapsed();

        assert!(plano.trabalhos.is_empty());
        assert_eq!(plano.erros, 0);
        assert_eq!(g.chamadas.borrow().len(), 60);
        assert_eq!(g.pico_em_voo.get(), MAX_CONCORRENCIA_GITHUB);
        // 60 requisições sequenciais levariam >= 60 * atraso; em ondas de 6 levam ~10 * atraso.
        assert!(
            decorrido < atraso * 30,
            "latência {decorrido:?} indica execução sequencial (esperado bem abaixo de {:?})",
            atraso * 30
        );
    }

    #[tokio::test]
    async fn descoberta_ativa_de_30_repos_com_6_diffs_respeita_teto_e_ordem() {
        let atraso = std::time::Duration::from_millis(25);
        let mut g = FakeLento::novo(atraso);
        let config: Vec<RepoConfig> = (0..30)
            .map(|i| cfg(&format!("dono/r{i:02}"), true, true))
            .collect();
        // Últimos 3 repositórios (na 5ª onda) têm 2 PRs cada: 60 listas + 6 diffs = 66 chamadas.
        for r in 27..30 {
            let repo = format!("dono/r{r:02}");
            g.prs.push(item(Tipo::Pr, &repo, 2, 1_000));
            g.prs.push(item(Tipo::Pr, &repo, 1, 2_000));
        }

        let inicio = tokio::time::Instant::now();
        let plano = planejar(&g, &config, &Tratados::default(), &com_pasta, AGORA).await;
        let decorrido = inicio.elapsed();

        assert_eq!(g.chamadas.borrow().len(), 66);
        assert_eq!(g.pico_em_voo.get(), MAX_CONCORRENCIA_GITHUB);
        // 66 requisições sequenciais levariam >= 66 * atraso; em paralelo limitado levam ~11 * atraso.
        assert!(
            decorrido < atraso * 33,
            "latência {decorrido:?} indica execução sequencial (esperado bem abaixo de {:?})",
            atraso * 33
        );
        assert_eq!(plano.erros, 0);
        let ordem: Vec<(String, u64)> = plano
            .trabalhos
            .iter()
            .map(|t| (t.item.repo.clone(), t.item.numero))
            .collect();
        assert_eq!(
            ordem,
            vec![
                ("dono/r27".into(), 1),
                ("dono/r27".into(), 2),
                ("dono/r28".into(), 1),
                ("dono/r28".into(), 2),
                ("dono/r29".into(), 1),
                ("dono/r29".into(), 2),
            ]
        );
    }

    #[tokio::test]
    async fn para_antes_da_proxima_onda_quando_enche_e_preserva_erros_sem_pasta_e_ordem() {
        let atraso = std::time::Duration::from_millis(10);
        let mut g = FakeLento::novo(atraso);
        // 8 repositórios -> onda 1 (r0..r5) e onda 2 (r6..r7, que nunca deve ser consultada).
        let config: Vec<RepoConfig> = (0..8)
            .map(|i| cfg(&format!("dono/r{i}"), true, true))
            .collect();
        // r0: sem pasta (não pode consultar GitHub).
        // r1: 3 PRs (diff da #1 falha -> conta 1 erro, não puxa a #3 pelo teto POR_REPO; entra PR #2)
        //     + 1 issue (#10) -> total 2 trabalhos.
        g.prs.push(item(Tipo::Pr, "dono/r1", 1, 3_000));
        g.prs.push(item(Tipo::Pr, "dono/r1", 2, 2_000));
        g.prs.push(item(Tipo::Pr, "dono/r1", 3, 1_000));
        g.falhar_diffs.push(("dono/r1".into(), 1));
        g.issues.push(item(Tipo::Issue, "dono/r1", 10, 1_000));
        // r2: 2 PRs + 2 issues -> total 6 trabalhos (atinge POR_RODADA no meio da onda 1).
        g.prs.push(item(Tipo::Pr, "dono/r2", 21, 2_000));
        g.prs.push(item(Tipo::Pr, "dono/r2", 22, 1_000));
        g.issues.push(item(Tipo::Issue, "dono/r2", 23, 2_000));
        g.issues.push(item(Tipo::Issue, "dono/r2", 24, 1_000));
        // r3: erro em prs e issues, mas já depois do teto -> erro deve ser ignorado.
        g.falhar_prs.push("dono/r3".into());
        g.falhar_issues.push("dono/r3".into());
        // r4: sem pasta, mas já depois do teto -> não deve entrar em sem_pasta.

        let pasta_de: &(dyn Fn(&str) -> Option<PathBuf> + Sync) = &|repo| {
            if repo == "dono/r0" || repo == "dono/r4" {
                None
            } else {
                com_pasta(repo)
            }
        };

        let plano = planejar(&g, &config, &Tratados::default(), pasta_de, AGORA).await;

        assert!(g.pico_em_voo.get() <= MAX_CONCORRENCIA_GITHUB);
        let chamadas = g.chamadas.borrow();
        assert!(
            !chamadas
                .iter()
                .any(|c| c.contains("dono/r0") || c.contains("dono/r4")),
            "repositório sem pasta não pode consultar o GitHub: {chamadas:?}"
        );
        assert!(
            !chamadas
                .iter()
                .any(|c| c.contains("dono/r6") || c.contains("dono/r7")),
            "segunda onda não pode iniciar depois de atingir POR_RODADA: {chamadas:?}"
        );
        assert_eq!(plano.sem_pasta, vec!["dono/r0"]);
        assert_eq!(plano.erros, 1);
        let resumo: Vec<(Tipo, String, u64)> = plano
            .trabalhos
            .iter()
            .map(|t| (t.item.tipo, t.item.repo.clone(), t.item.numero))
            .collect();
        assert_eq!(
            resumo,
            vec![
                (Tipo::Pr, "dono/r1".into(), 2),
                (Tipo::Issue, "dono/r1".into(), 10),
                (Tipo::Pr, "dono/r2".into(), 21),
                (Tipo::Pr, "dono/r2".into(), 22),
                (Tipo::Issue, "dono/r2".into(), 23),
                (Tipo::Issue, "dono/r2".into(), 24),
            ]
        );
    }
}
