#![allow(dead_code)]
//! AP02 "Radar": o núcleo puro de pesquisa e acompanhamento de mudanças na internet. Sem E/S, sem
//! navegador, sem modelo e sem agendador: recebe leituras já feitas e devolve decisões. Quem lê a página,
//! guarda a referência e chama o modelo fica para as fatias seguintes (spec
//! docs/superpowers/specs/2026-12-15-ap02-radar.md).

use std::collections::BTreeMap;
use std::net::IpAddr;

use crate::prepared_actions::{analisar_url, e_rede_local, WebLinkConfig as Config};

pub fn ler_para_radar(
    _url: &str,
    _trecho: Option<&str>,
    _bloqueios: &[String],
) -> (Decisao, Leitura) {
    (
        Decisao::Adiar {
            motivo: "Navegação web removida na F2.".into(),
        },
        Leitura::ForaDoEscopo,
    )
}

/// Quantos caracteres uma consulta à pesquisa pode ter.
#[allow(dead_code)] // AP02.6/AP02.7: pesquisa proativa
const MAX_CONSULTA: usize = 120;

/// Os segundos níveis comuns de sufixos compostos (`com.br`, `co.uk`). Sem a lista completa de sufixos
/// públicos: um sufixo fora desta lista agrupa só o último rótulo com o anterior.
const SEGUNDO_NIVEL: &[&str] = &[
    "com", "net", "org", "gov", "edu", "co", "ac", "mil", "gob", "or", "ne", "go",
];

// ── Decisão de acesso (D15) ───────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClasseFonte {
    /// Artigo, documentação, PDF ou repositório público.
    #[allow(dead_code)]
    Publica,
    /// Domínio da lista do dono; pode usar o perfil pessoal.
    Autorizada,
    Desconhecida,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Perfil {
    Pessoal,
    Isolado,
    SemCredenciais,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decisao {
    Ler { perfil: Perfil },
    Adiar { motivo: String },
    Bloquear { motivo: String },
}

/// Classifica uma URL de radar segundo a configuração de navegação web do dono.
/// - Com a chave geral desligada, nunca autoriza perfil pessoal.
/// - Com o host na lista explícita `dominios`, devolve `(ClasseFonte::Autorizada, true)`.
/// - Fora da lista, devolve `(ClasseFonte::Desconhecida, false)` para nunca usar perfil pessoal.
pub fn classificar_para_config(url: &str, cfg: &Config) -> (ClasseFonte, bool) {
    if !cfg.ligado {
        return (ClasseFonte::Desconhecida, false);
    }
    match analisar_url(url) {
        Ok(alvo) if cfg.na_lista(&alvo.host) => (ClasseFonte::Autorizada, true),
        _ => (ClasseFonte::Desconhecida, false),
    }
}

/// Aplica D15 antes de navegar e em cada redirecionamento. Bloqueios prevalecem sobre tudo. Nunca devolve
/// `Pessoal` para fonte pública ou desconhecida.
pub fn decidir_acesso(
    url: &str,
    classe: ClasseFonte,
    na_lista: bool,
    bloqueios: &[String],
    isolamento_disponivel: bool,
    cadeia_redirecionamento: &[String],
) -> Decisao {
    let inicial = match analisar_url(url) {
        Ok(a) => a,
        Err(r) => {
            return Decisao::Bloquear {
                motivo: r.explicacao(),
            }
        }
    };
    let mut hosts = vec![inicial.host.clone()];
    for destino in cadeia_redirecionamento {
        match analisar_url(destino) {
            Ok(a) => hosts.push(a.host),
            Err(r) => {
                return Decisao::Bloquear {
                    motivo: format!("redirecionamento recusado: {}", r.explicacao()),
                }
            }
        }
    }
    for host in &hosts {
        if e_rede_local(host) {
            return Decisao::Bloquear {
                motivo: format!("\"{host}\" é rede local ou do próprio computador"),
            };
        }
        if bloqueado(host, bloqueios) {
            return Decisao::Bloquear {
                motivo: format!("\"{host}\" está na lista de bloqueios"),
            };
        }
    }

    if classe == ClasseFonte::Autorizada && na_lista {
        // O perfil pessoal não segue para outro domínio. Como a lista inteira não chega aqui, qualquer
        // troca de domínio registrável bloqueia, mesmo que o destino também esteja na lista.
        let base = &inicial.host;
        if let Some(outro) = hosts.iter().skip(1).find(|h| !mesmo_dominio(base, h)) {
            return Decisao::Bloquear {
                motivo: format!(
                    "site autorizado redirecionou para \"{outro}\", outro domínio; o perfil pessoal não vai para outro domínio"
                ),
            };
        }
        return Decisao::Ler {
            perfil: Perfil::Pessoal,
        };
    }

    match classe {
        ClasseFonte::Publica => Decisao::Ler {
            perfil: Perfil::SemCredenciais,
        },
        // Autorizada fora da lista não tem permissão pessoal: trata como desconhecida.
        ClasseFonte::Autorizada | ClasseFonte::Desconhecida => {
            if isolamento_disponivel {
                Decisao::Ler {
                    perfil: Perfil::Isolado,
                }
            } else {
                Decisao::Adiar {
                    motivo: "sem ambiente isolado: a leitura espera e o perfil pessoal não é usado"
                        .into(),
                }
            }
        }
    }
}

/// O host é um dos bloqueios, ou um subdomínio dele (sem diferenciar maiúsculas).
pub(super) fn bloqueado(host: &str, bloqueios: &[String]) -> bool {
    bloqueios
        .iter()
        .map(|b| b.trim().trim_start_matches("*.").to_ascii_lowercase())
        .filter(|b| !b.is_empty())
        .any(|b| host == b || host.ends_with(&format!(".{b}")))
}

/// O domínio registrável aproximado: os dois últimos rótulos, ou três quando o sufixo é composto
/// (`exemplo.com.br`). IP fica como está.
fn dominio_registravel(host: &str) -> String {
    if host.parse::<IpAddr>().is_ok() || !host.contains('.') {
        return host.to_string();
    }
    let rotulos: Vec<&str> = host.split('.').collect();
    let n = rotulos.len();
    let composto = n >= 3 && rotulos[n - 1].len() == 2 && SEGUNDO_NIVEL.contains(&rotulos[n - 2]);
    let tamanho = if composto { 3 } else { 2 };
    rotulos[n.saturating_sub(tamanho)..].join(".")
}

fn mesmo_dominio(a: &str, b: &str) -> bool {
    a == b || dominio_registravel(a) == dominio_registravel(b)
}

fn caminho_eh_login(path: &str) -> bool {
    path.split('/').filter(|s| !s.is_empty()).any(|seg| {
        let lower = seg.to_ascii_lowercase();
        let base = lower.split('.').next().unwrap_or(&lower);
        matches!(base, "login" | "signin" | "sign-in" | "entrar" | "auth")
    })
}

/// Heurística conservadora para detectar login vencido quando o endereço final mudou para uma
/// tela de entrada (`login`, `signin`, `entrar`, `auth`). Se o endereço inicial já apontava para
/// um caminho de entrada e o caminho/servidor não mudou, devolve `false`.
pub fn eh_caminho_login_mudado(url_inicial: &str, url_final: &str) -> bool {
    let (Ok(ini), Ok(fin)) = (
        reqwest::Url::parse(url_inicial),
        reqwest::Url::parse(url_final),
    ) else {
        return false;
    };
    let mudou = (ini.host_str(), ini.path()) != (fin.host_str(), fin.path());
    mudou && !caminho_eh_login(ini.path()) && caminho_eh_login(fin.path())
}

// ── Normalização e referência ────────────────────────────────────────────────

/// Minúsculas, sem os trechos de `ignorar`, sem datas `dd/mm/aaaa` e `aaaa-mm-dd` nem horas `hh:mm`, e com
/// espaços colapsados. Assim, banner e data que mudam não parecem uma mudança.
pub fn normalizar(texto: &str, ignorar: &[String]) -> String {
    let mut t = texto.to_lowercase();
    for trecho in ignorar {
        let p = trecho.trim().to_lowercase();
        if !p.is_empty() {
            t = t.replace(&p, " ");
        }
    }
    canon(&remover_datas_e_horas(&t))
}

fn remover_datas_e_horas(texto: &str) -> String {
    let c: Vec<char> = texto.chars().collect();
    let mut out = String::with_capacity(texto.len());
    let mut i = 0;
    while i < c.len() {
        match marcador_em(&c, i) {
            Some(n) => {
                out.push(' ');
                i += n;
            }
            None => {
                out.push(c[i]);
                i += 1;
            }
        }
    }
    out
}

/// Quantos caracteres ocupa uma data ou hora que começa em `i`, se houver uma.
fn marcador_em(c: &[char], i: usize) -> Option<usize> {
    if i > 0 && c[i - 1].is_ascii_digit() {
        return None;
    }
    let digito = |k: usize| c.get(k).is_some_and(|x| x.is_ascii_digit());
    let sep = |k: usize, s: char| c.get(k) == Some(&s);
    let fim_limpo = |n: usize| !digito(i + n);

    // dd/mm/aaaa
    let dmy = (0..2).all(|k| digito(i + k))
        && sep(i + 2, '/')
        && (3..5).all(|k| digito(i + k))
        && sep(i + 5, '/')
        && (6..10).all(|k| digito(i + k));
    if dmy && fim_limpo(10) {
        return Some(10);
    }
    // aaaa-mm-dd
    let ymd = (0..4).all(|k| digito(i + k))
        && sep(i + 4, '-')
        && (5..7).all(|k| digito(i + k))
        && sep(i + 7, '-')
        && (8..10).all(|k| digito(i + k));
    if ymd && fim_limpo(10) {
        return Some(10);
    }
    // hh:mm ou h:mm
    let horas = if digito(i) && digito(i + 1) && sep(i + 2, ':') {
        Some(2)
    } else if digito(i) && sep(i + 1, ':') {
        Some(1)
    } else {
        None
    };
    if let Some(h) = horas {
        if digito(i + h + 1) && digito(i + h + 2) && fim_limpo(h + 3) {
            return Some(h + 3);
        }
    }
    None
}

fn canon(s: &str) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Impressão estável do texto normalizado (SHA-256 via `ring`, que já é dependência).
fn impressao(texto: &str) -> String {
    let d = ring::digest::digest(&ring::digest::SHA256, texto.as_bytes());
    d.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Referencia {
    pub hash: String,
    pub lido_em_ms: i64,
}

/// O que uma leitura trouxe. Só `Ok` tem conteúdo; o resto é preservado sem trocar a referência boa.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Leitura {
    Ok(String),
    Parcial,
    AcessoNegado,
    LoginVencido,
    ForaDoEscopo,
    SeletorAusente,
    Falha,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resultado {
    /// A primeira leitura válida: guarda a referência, sem alerta.
    ReferenciaInicial(Referencia),
    SemMudanca,
    /// O conteúdo mudou: `de` é o hash anterior e `para` a nova referência.
    Mudanca {
        de: String,
        para: Referencia,
    },
    /// Leitura parcial ou com erro: a referência anterior continua valendo.
    Preservada {
        motivo: String,
    },
}

fn preservada(anterior: Option<&Referencia>, causa: &str) -> Resultado {
    let fim = if anterior.is_some() {
        "a referência anterior foi mantida"
    } else {
        "sem referência anterior, nada foi guardado"
    };
    Resultado::Preservada {
        motivo: format!("{causa}; {fim}"),
    }
}

/// Compara a leitura com a referência anterior. Leitura sem conteúdo válido não substitui a referência boa.
pub fn comparar(
    anterior: Option<&Referencia>,
    leitura: &Leitura,
    ignorar: &[String],
    agora_ms: i64,
) -> Resultado {
    let texto = match leitura {
        Leitura::Ok(t) => t,
        Leitura::Parcial => return preservada(anterior, "leitura parcial"),
        Leitura::AcessoNegado => return preservada(anterior, "acesso negado"),
        Leitura::LoginVencido => return preservada(anterior, "login vencido"),
        Leitura::ForaDoEscopo => return preservada(anterior, "a página saiu do escopo permitido"),
        Leitura::SeletorAusente => {
            return preservada(anterior, "o trecho acompanhado não apareceu")
        }
        Leitura::Falha => return preservada(anterior, "falha na leitura"),
    };
    let normal = normalizar(texto, ignorar);
    if normal.is_empty() {
        // Página que sobrou só banner e data: o hash do vazio geraria uma mudança falsa depois.
        return preservada(anterior, "conteúdo vazio depois de ignorar banner e data");
    }
    let nova = Referencia {
        hash: impressao(&normal),
        lido_em_ms: agora_ms,
    };
    match anterior {
        None => Resultado::ReferenciaInicial(nova),
        Some(a) if a.hash == nova.hash => Resultado::SemMudanca,
        Some(a) => Resultado::Mudanca {
            de: a.hash.clone(),
            para: nova,
        },
    }
}

/// Tamanho máximo do trecho higienizado de mudança mantido apenas em memória para avisos do radar.
pub const MAX_TRECHO_MUDANCA: usize = 220;

/// Extrai um trecho curto e higienizado do que mudou em uma leitura do radar.
/// Devolve `Some` apenas para `Resultado::Mudanca` com `Leitura::Ok`; nunca persiste texto em disco
/// e devolve `None` para `ReferenciaInicial`, `SemMudanca` ou `Preservada`.
pub fn extrair_trecho_mudanca(
    anterior_texto: Option<&str>,
    leitura: &Leitura,
    resultado: &Resultado,
    ignorar: &[String],
    max_chars: usize,
) -> Option<String> {
    if max_chars == 0 || !matches!(resultado, Resultado::Mudanca { .. }) {
        return None;
    }
    let Leitura::Ok(texto) = leitura else {
        return None;
    };
    let anteriores: std::collections::HashSet<String> = anterior_texto
        .into_iter()
        .flat_map(|t| t.lines())
        .map(|l| normalizar(l, ignorar))
        .filter(|n| !n.is_empty())
        .collect();

    let mut linhas_significativas: Vec<&str> = Vec::new();
    let mut linhas_novas: Vec<&str> = Vec::new();
    for linha in texto.lines() {
        let limpa = linha.trim();
        if limpa.is_empty() {
            continue;
        }
        let norm = normalizar(limpa, ignorar);
        if norm.is_empty() {
            continue;
        }
        linhas_significativas.push(limpa);
        if !anteriores.is_empty() && !anteriores.contains(&norm) {
            linhas_novas.push(limpa);
        }
    }

    let selecionadas = if !linhas_novas.is_empty() {
        linhas_novas
    } else {
        linhas_significativas
    };
    if selecionadas.is_empty() {
        return None;
    }

    let bruto = selecionadas
        .into_iter()
        .take(3)
        .collect::<Vec<_>>()
        .join(" · ");
    let saneado = crate::mochi::sanitize::sanitize_external_text(&bruto, max_chars);
    if saneado.is_empty() {
        None
    } else {
        Some(saneado)
    }
}

/// O modelo só é chamado quando há mudança e a cota permite. Consulta sem mudança nunca consome modelo.
#[allow(dead_code)] // AP02.6/AP02.7: pesquisa proativa
pub fn precisa_modelo(r: &Resultado, cota_permite: bool) -> bool {
    cota_permite && matches!(r, Resultado::Mudanca { .. })
}

// ── Relatório de notícias ────────────────────────────────────────────────────

/// Uma publicação sobre um fato. `fonte` é o endereço da publicação.
#[allow(dead_code)] // AP02.6: agrupamento multi-fonte
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Noticia {
    pub fonte: String,
    pub titulo: String,
    /// A chave do fato: notícias do mesmo lançamento têm a mesma chave.
    pub fato: String,
    pub publicada_ms: i64,
    /// O que a publicação afirma sobre o fato.
    pub afirmacao: String,
}

#[allow(dead_code)] // AP02.6: agrupamento multi-fonte
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Relatorio {
    pub fato: String,
    /// A fonte mais antiga, a publicação original.
    pub original: String,
    /// Os endereços das publicações, na ordem de publicação.
    pub links: Vec<String>,
    /// As afirmações que diferem da original.
    pub divergencias: Vec<String>,
}

/// Um relatório por fato. Temas em `ignorados` (igual ou contido no fato) não geram relatório.
#[allow(dead_code)] // AP02.6: agrupamento multi-fonte
pub fn agrupar(noticias: &[Noticia], ignorados: &[String]) -> Vec<Relatorio> {
    let ignorados: Vec<String> = ignorados
        .iter()
        .map(|t| canon(t))
        .filter(|t| !t.is_empty())
        .collect();
    let mut grupos: BTreeMap<String, Vec<&Noticia>> = BTreeMap::new();
    for n in noticias {
        let chave = canon(&n.fato);
        if chave.is_empty()
            || ignorados
                .iter()
                .any(|t| chave == *t || chave.contains(t.as_str()))
        {
            continue;
        }
        grupos.entry(chave).or_default().push(n);
    }
    grupos
        .into_iter()
        .map(|(fato, mut ns)| {
            ns.sort_by(|a, b| (a.publicada_ms, &a.fonte).cmp(&(b.publicada_ms, &b.fonte)));
            let original = ns[0];
            let base = canon(&original.afirmacao);
            let mut divergencias: Vec<String> = Vec::new();
            for n in &ns[1..] {
                let a = canon(&n.afirmacao);
                if a != base && !divergencias.iter().any(|d| canon(d) == a) {
                    divergencias.push(n.afirmacao.trim().to_string());
                }
            }
            Relatorio {
                fato,
                original: original.fonte.clone(),
                links: ns.iter().map(|n| n.fonte.clone()).collect(),
                divergencias,
            }
        })
        .collect()
}

// ── Consulta e orçamento ─────────────────────────────────────────────────────

/// A consulta à pesquisa: o tema limpo, sem termo privado e com no máximo 120 caracteres. Um termo privado
/// no tema recusa a consulta inteira.
#[allow(dead_code)] // AP02.7: pesquisa proativa
pub fn montar_consulta(tema: &str, termos_privados: &[String]) -> Result<String, String> {
    let limpo = canon_preservando_caixa(tema);
    if limpo.is_empty() {
        return Err("o tema da pesquisa está vazio".into());
    }
    let minusculo = limpo.to_lowercase();
    let privado = termos_privados
        .iter()
        .map(|t| canon(t))
        .filter(|t| !t.is_empty())
        .any(|t| minusculo.contains(&t));
    if privado {
        return Err("a consulta contém um termo privado: ela não sai do Lumen".into());
    }
    Ok(limpo
        .chars()
        .take(MAX_CONSULTA)
        .collect::<String>()
        .trim_end()
        .to_string())
}

#[allow(dead_code)] // AP02.7: pesquisa proativa
fn canon_preservando_caixa(s: &str) -> String {
    let sem_controle: String = s
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    sem_controle
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// A pesquisa por iniciativa própria só roda se sobrar reserva depois do custo, e se o custo couber no
/// orçamento restante.
#[allow(dead_code)] // AP02.7: gestão de cotas
pub fn reserva_permite(orcamento_restante: u32, reserva_protegida: u32, custo: u32) -> bool {
    custo <= orcamento_restante && orcamento_restante.saturating_sub(custo) >= reserva_protegida
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    /// A referência inicial de um texto (sem alerta).
    fn inicial(texto: &str, ignorar: &[String]) -> Referencia {
        match comparar(None, &Leitura::Ok(texto.into()), ignorar, 1) {
            Resultado::ReferenciaInicial(r) => r,
            outro => panic!("esperava referência inicial, veio {outro:?}"),
        }
    }

    fn noticia(fonte: &str, fato: &str, ms: i64, afirmacao: &str) -> Noticia {
        Noticia {
            fonte: fonte.into(),
            titulo: format!("Título de {fonte}"),
            fato: fato.into(),
            publicada_ms: ms,
            afirmacao: afirmacao.into(),
        }
    }

    // ── Consulta e mudança ───────────────────────────────────────────────────

    #[test]
    fn consulta_repetida_sem_mudanca_nao_pede_modelo() {
        let a = inicial("Versão 2.1 disponível", &[]);
        let r = comparar(
            Some(&a),
            &Leitura::Ok("Versão 2.1 disponível".into()),
            &[],
            2,
        );
        assert_eq!(r, Resultado::SemMudanca);
        assert!(!precisa_modelo(&r, true));
    }

    #[test]
    fn mudanca_legitima_gera_mudanca_e_so_pede_modelo_com_cota() {
        let a = inicial("Versão 2.1 disponível", &[]);
        let r = comparar(
            Some(&a),
            &Leitura::Ok("Versão 2.2 disponível".into()),
            &[],
            2,
        );
        match &r {
            Resultado::Mudanca { de, para } => {
                assert_eq!(de, &a.hash);
                assert_ne!(para.hash, a.hash);
                assert_eq!(para.lido_em_ms, 2);
            }
            outro => panic!("esperava mudança, veio {outro:?}"),
        }
        assert!(precisa_modelo(&r, true));
        assert!(!precisa_modelo(&r, false));
    }

    #[test]
    fn banner_e_data_nao_geram_mudanca() {
        let ignorar = s(&["Banner: frete grátis hoje", "Banner: cupom novo"]);
        let antes =
            "Lançamento do produto. Atualizado em 10/12/2026 14:05. Banner: frete grátis hoje";
        let depois = "Lançamento do produto. Atualizado em 15/12/2026 09:12. Banner: cupom novo";
        let a = inicial(antes, &ignorar);
        let r = comparar(Some(&a), &Leitura::Ok(depois.into()), &ignorar, 3);
        assert_eq!(r, Resultado::SemMudanca);
        // Só a hora muda: também não alerta.
        let so_hora =
            "Lançamento do produto. Atualizado em 10/12/2026 18:40. Banner: frete grátis hoje";
        assert_eq!(
            comparar(Some(&a), &Leitura::Ok(so_hora.into()), &ignorar, 4),
            Resultado::SemMudanca
        );
    }

    #[test]
    fn versao_mudando_gera_mudanca_uma_vez() {
        let a = inicial("Versão 2.1 do pacote", &[]);
        let primeira = comparar(
            Some(&a),
            &Leitura::Ok("Versão 2.2 do pacote".into()),
            &[],
            5,
        );
        let para = match primeira {
            Resultado::Mudanca { para, .. } => para,
            outro => panic!("esperava mudança, veio {outro:?}"),
        };
        // A referência passa a ser a nova: a mesma leitura não alerta de novo.
        let segunda = comparar(
            Some(&para),
            &Leitura::Ok("Versão 2.2 do pacote".into()),
            &[],
            6,
        );
        assert_eq!(segunda, Resultado::SemMudanca);
    }

    #[test]
    fn normalizar_remove_datas_e_horas_sem_regex() {
        assert_eq!(
            normalizar("Dia 10/12/2026 e 2026-12-10 às 9:05 e 14:30 v1.2.3", &[]),
            "dia e às e v1.2.3"
        );
        // Número colado a outro não é data nem hora.
        assert_eq!(normalizar("código 123/04/2026", &[]), "código 123/04/2026");
    }

    #[test]
    fn hash_e_estavel_e_diferencia_textos() {
        let a = inicial("Versão 2.1", &[]);
        let b = inicial("Versão 2.1", &[]);
        let c = inicial("Versão 2.2", &[]);
        assert_eq!(a.hash, b.hash);
        assert_ne!(a.hash, c.hash);
        assert_eq!(a.hash.len(), 64);
        assert!(a.hash.chars().all(|ch| ch.is_ascii_hexdigit()));
    }

    // ── Leitura com problema ─────────────────────────────────────────────────

    #[test]
    fn login_vencido_fora_do_escopo_e_seletor_ausente_preservam_a_referencia() {
        let a = inicial("Versão 2.1", &[]);
        for leitura in [
            Leitura::LoginVencido,
            Leitura::ForaDoEscopo,
            Leitura::SeletorAusente,
            Leitura::Parcial,
            Leitura::AcessoNegado,
            Leitura::Falha,
        ] {
            let r = comparar(Some(&a), &leitura, &[], 7);
            assert!(
                matches!(r, Resultado::Preservada { .. }),
                "{leitura:?} veio {r:?}"
            );
        }
        // A referência boa continua valendo: a mesma versão depois do problema não alerta.
        let depois = comparar(Some(&a), &Leitura::Ok("Versão 2.1".into()), &[], 8);
        assert_eq!(depois, Resultado::SemMudanca);
    }

    #[test]
    fn leitura_com_erro_sem_referencia_anterior_nao_cria_referencia() {
        let r = comparar(None, &Leitura::LoginVencido, &[], 1);
        match r {
            Resultado::Preservada { motivo } => assert!(motivo.contains("nada foi guardado")),
            outro => panic!("esperava preservada, veio {outro:?}"),
        }
    }

    #[test]
    fn pagina_que_sobra_vazia_depois_de_ignorar_nao_substitui_a_referencia() {
        let ignorar = s(&["Banner: frete grátis hoje"]);
        let a = inicial("Versão 2.1", &[]);
        let r = comparar(
            Some(&a),
            &Leitura::Ok("Banner: frete grátis hoje 10/12/2026".into()),
            &ignorar,
            2,
        );
        assert!(matches!(r, Resultado::Preservada { .. }), "{r:?}");
    }

    // ── Decisão de acesso (D15) ──────────────────────────────────────────────

    #[test]
    fn dominio_desconhecido_sem_isolamento_adia_e_nunca_usa_o_perfil_pessoal() {
        let d = decidir_acesso(
            "https://desconhecido.exemplo.test/pagina",
            ClasseFonte::Desconhecida,
            false,
            &[],
            false,
            &[],
        );
        match &d {
            Decisao::Adiar { motivo } => assert!(motivo.contains("perfil pessoal não é usado")),
            outro => panic!("esperava adiar, veio {outro:?}"),
        }
        assert_ne!(
            d,
            Decisao::Ler {
                perfil: Perfil::Pessoal
            }
        );
    }

    #[test]
    fn dominio_desconhecido_com_isolamento_le_isolado() {
        let d = decidir_acesso(
            "https://desconhecido.exemplo.test/pagina",
            ClasseFonte::Desconhecida,
            false,
            &[],
            true,
            &[],
        );
        assert_eq!(
            d,
            Decisao::Ler {
                perfil: Perfil::Isolado
            }
        );
    }

    #[test]
    fn publica_le_sem_credenciais_e_nunca_pessoal() {
        for isolamento in [false, true] {
            let d = decidir_acesso(
                "https://docs.exemplo.test/guia",
                ClasseFonte::Publica,
                false,
                &[],
                isolamento,
                &[],
            );
            assert_eq!(
                d,
                Decisao::Ler {
                    perfil: Perfil::SemCredenciais
                }
            );
        }
    }

    #[test]
    fn autorizada_na_lista_usa_o_perfil_pessoal_no_mesmo_dominio() {
        let d = decidir_acesso(
            "https://exemplo.test/entrar",
            ClasseFonte::Autorizada,
            true,
            &[],
            false,
            &s(&["https://www.exemplo.test/conta"]),
        );
        assert_eq!(
            d,
            Decisao::Ler {
                perfil: Perfil::Pessoal
            }
        );
    }

    #[test]
    fn autorizada_fora_da_lista_nao_usa_o_perfil_pessoal() {
        let d = decidir_acesso(
            "https://exemplo.test/entrar",
            ClasseFonte::Autorizada,
            false,
            &[],
            false,
            &[],
        );
        assert!(matches!(d, Decisao::Adiar { .. }), "{d:?}");
    }

    #[test]
    fn redirecionamento_para_dominio_bloqueado_e_bloqueado() {
        let bloqueios = s(&["rastreio.test"]);
        // Igual, e por sufixo de subdomínio.
        for destino in ["https://rastreio.test/x", "https://a.b.rastreio.test/"] {
            for classe in [ClasseFonte::Publica, ClasseFonte::Desconhecida] {
                let d = decidir_acesso(
                    "https://exemplo.test/",
                    classe,
                    false,
                    &bloqueios,
                    true,
                    &s(&[destino]),
                );
                assert!(
                    matches!(d, Decisao::Bloquear { .. }),
                    "{destino} {classe:?}: {d:?}"
                );
            }
        }
    }

    #[test]
    fn bloqueio_prevalece_sobre_a_autorizacao() {
        let d = decidir_acesso(
            "https://exemplo.test/",
            ClasseFonte::Autorizada,
            true,
            &s(&["EXEMPLO.test"]),
            true,
            &[],
        );
        assert!(matches!(d, Decisao::Bloquear { .. }), "{d:?}");
    }

    #[test]
    fn redirecionamento_de_autorizada_para_fora_da_lista_e_bloqueado() {
        let d = decidir_acesso(
            "https://exemplo.test/",
            ClasseFonte::Autorizada,
            true,
            &[],
            true,
            &s(&["https://outro.test/"]),
        );
        assert!(matches!(d, Decisao::Bloquear { .. }), "{d:?}");
        // Nunca vira Pessoal.
        assert_ne!(
            d,
            Decisao::Ler {
                perfil: Perfil::Pessoal
            }
        );
    }

    #[test]
    fn rede_local_e_bloqueada_em_qualquer_classe() {
        for url in [
            "http://localhost:8080/",
            "http://127.0.0.1/",
            "http://192.168.0.10/",
            "http://impressora.local/",
        ] {
            for classe in [
                ClasseFonte::Publica,
                ClasseFonte::Autorizada,
                ClasseFonte::Desconhecida,
            ] {
                let d = decidir_acesso(url, classe, true, &[], true, &[]);
                assert!(
                    matches!(d, Decisao::Bloquear { .. }),
                    "{url} {classe:?}: {d:?}"
                );
            }
        }
        // Redirecionamento para rede local também.
        let d = decidir_acesso(
            "https://exemplo.test/",
            ClasseFonte::Publica,
            false,
            &[],
            true,
            &s(&["http://10.0.0.1/admin"]),
        );
        assert!(matches!(d, Decisao::Bloquear { .. }), "{d:?}");
    }

    #[test]
    fn url_invalida_ou_com_credencial_e_bloqueada() {
        for url in [
            "file:///C:/Users/x/segredo.txt",
            "https://user:senha@exemplo.test/",
        ] {
            let d = decidir_acesso(url, ClasseFonte::Publica, false, &[], true, &[]);
            assert!(matches!(d, Decisao::Bloquear { .. }), "{url}: {d:?}");
        }
    }

    // ── Relatório de notícias ────────────────────────────────────────────────

    #[test]
    fn duas_noticias_do_mesmo_lancamento_e_uma_fonte_divergente_viram_um_relatorio() {
        let noticias = vec![
            noticia(
                "https://portal-b.exemplo.test/lancamento",
                "lançamento do produto x",
                2000,
                "Lançamento em 19/01",
            ),
            noticia(
                "https://portal-a.exemplo.test/lancamento",
                "lançamento do produto x",
                1000,
                "Lançamento em 19/01",
            ),
            noticia(
                "https://blog.exemplo.test/x",
                "lançamento do produto x",
                3000,
                "Lançamento em 21/01",
            ),
        ];
        let rel = agrupar(&noticias, &[]);
        assert_eq!(rel.len(), 1);
        let r = &rel[0];
        assert_eq!(r.fato, "lançamento do produto x");
        assert_eq!(r.original, "https://portal-a.exemplo.test/lancamento");
        assert_eq!(r.links.len(), 3);
        assert_eq!(
            r.links,
            vec![
                "https://portal-a.exemplo.test/lancamento",
                "https://portal-b.exemplo.test/lancamento",
                "https://blog.exemplo.test/x",
            ]
        );
        assert_eq!(r.divergencias, vec!["Lançamento em 21/01".to_string()]);
    }

    #[test]
    fn tema_ignorado_nao_gera_relatorio() {
        let noticias = vec![noticia(
            "https://portal-a.exemplo.test/x",
            "lançamento do produto x",
            1000,
            "Lançamento em 19/01",
        )];
        assert!(agrupar(&noticias, &s(&["lançamento do produto x"])).is_empty());
        // Tema contido no fato também.
        assert!(agrupar(&noticias, &s(&["produto x"])).is_empty());
        // Tema vazio não ignora nada.
        assert_eq!(agrupar(&noticias, &s(&["  "])).len(), 1);
    }

    // ── Consulta e orçamento ─────────────────────────────────────────────────

    #[test]
    fn consulta_com_termo_privado_e_recusada() {
        let privados = s(&["Aurora"]);
        assert!(montar_consulta("Lançamento do Projeto Aurora", &privados).is_err());
        // Sem diferenciar maiúsculas.
        assert!(montar_consulta("AURORA novidades", &privados).is_err());
        // O erro não repete o termo.
        let erro = montar_consulta("AURORA", &privados).unwrap_err();
        assert!(!erro.to_lowercase().contains("aurora"));
        assert_eq!(
            montar_consulta("Lançamento do Produto X", &privados).unwrap(),
            "Lançamento do Produto X"
        );
    }

    #[test]
    fn consulta_e_saneada_e_limitada() {
        assert_eq!(
            montar_consulta("  Novidades   do\tpacote\n", &[]).unwrap(),
            "Novidades do pacote"
        );
        let longa = "a".repeat(200);
        assert_eq!(
            montar_consulta(&longa, &[]).unwrap().chars().count(),
            MAX_CONSULTA
        );
        assert!(montar_consulta("   ", &[]).is_err());
    }

    #[test]
    fn reserva_atingida_adia_a_pesquisa() {
        // Sobra 4 depois do custo 6, abaixo da reserva 5: adia.
        assert!(!reserva_permite(10, 5, 6));
        // Sobra exatamente a reserva: roda.
        assert!(reserva_permite(10, 5, 5));
        // Custo maior que o orçamento: adia, mesmo sem reserva.
        assert!(!reserva_permite(3, 0, 5));
    }

    #[test]
    fn extrair_trecho_mudanca_produz_trecho_higienizado_so_em_mudanca() {
        let ignorar = s(&["Banner rotativo"]);
        let antes = "Banner rotativo\nVersão 1.0 publicada\nNotas antigas";
        let inicial_leitura = Leitura::Ok(antes.into());
        let r_inicial = comparar(None, &inicial_leitura, &ignorar, 1);
        assert!(
            extrair_trecho_mudanca(
                None,
                &inicial_leitura,
                &r_inicial,
                &ignorar,
                MAX_TRECHO_MUDANCA
            )
            .is_none(),
            "referência inicial não emite trecho"
        );
        let Resultado::ReferenciaInicial(ref_inicial) = r_inicial else {
            panic!("esperava referência inicial");
        };

        let r_sem = comparar(Some(&ref_inicial), &inicial_leitura, &ignorar, 2);
        assert_eq!(r_sem, Resultado::SemMudanca);
        assert!(
            extrair_trecho_mudanca(
                Some(antes),
                &inicial_leitura,
                &r_sem,
                &ignorar,
                MAX_TRECHO_MUDANCA
            )
            .is_none(),
            "sem mudança não emite trecho"
        );

        let r_preservada = comparar(Some(&ref_inicial), &Leitura::Parcial, &ignorar, 3);
        assert!(matches!(r_preservada, Resultado::Preservada { .. }));
        assert!(
            extrair_trecho_mudanca(
                Some(antes),
                &Leitura::Parcial,
                &r_preservada,
                &ignorar,
                MAX_TRECHO_MUDANCA
            )
            .is_none(),
            "leitura preservada não emite trecho"
        );

        let depois = "Banner rotativo\nVersão 1.0 publicada\n<script>Versão 2.0\x00 lançada com correção crítica</script>";
        let leitura_nova = Leitura::Ok(depois.into());
        let r_mudanca = comparar(Some(&ref_inicial), &leitura_nova, &ignorar, 4);
        assert!(matches!(r_mudanca, Resultado::Mudanca { .. }));

        let trecho = extrair_trecho_mudanca(Some(antes), &leitura_nova, &r_mudanca, &ignorar, 60)
            .expect("mudança deve produzir trecho");
        assert!(trecho.chars().count() <= 60);
        assert!(!trecho.contains('<') && !trecho.contains('>'));
        assert!(!trecho.contains('\0'));
        assert!(trecho.contains("Versão 2.0"));
        assert!(!trecho.contains("Banner rotativo"));
    }

    #[test]
    fn heuristica_de_login_vencido_exige_mudanca_para_caminho_de_entrada() {
        assert!(eh_caminho_login_mudado(
            "https://exemplo.test/painel",
            "https://exemplo.test/login?next=/painel"
        ));
        assert!(eh_caminho_login_mudado(
            "https://exemplo.test/docs",
            "https://sso.exemplo.test/auth/signin"
        ));
        assert!(eh_caminho_login_mudado(
            "https://exemplo.test/pedidos",
            "https://exemplo.test/conta/entrar.html"
        ));
        // Sem mudança de caminho ou falso positivo em palavras parecidas: não aciona.
        assert!(!eh_caminho_login_mudado(
            "https://exemplo.test/login",
            "https://exemplo.test/login?erro=1"
        ));
        assert!(!eh_caminho_login_mudado(
            "https://exemplo.test/home",
            "https://exemplo.test/author/ana"
        ));
        assert!(!eh_caminho_login_mudado(
            "https://exemplo.test/blog",
            "https://exemplo.test/blog/how-to-login"
        ));
    }
}
