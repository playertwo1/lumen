//! Leitor HTTP isolado para o radar (`Perfil::Isolado` e `Perfil::SemCredenciais`).
//!
//! Faz apenas requisições HTTPS sem cookies, sem credenciais, sem perfil do navegador e sem proxy de
//! sistema. Segue redirecionamentos à mão (até 5 saltos), revalidando a cadeia inteira em `decidir_acesso`
//! antes de resolver DNS ou conectar. Resolve o endereço, recusa qualquer IP privado ou especial
//! (`crate::net::is_private_or_special_ip`) e fixa o cliente `reqwest` no IP validado. Nunca grava nada
//! em disco; PDFs e tipos binários viram falha sem leitura do corpo.

use std::borrow::Cow;
use std::future::Future;
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use crate::mochi::sanitize::sanitize_external_text;

use super::radar::{
    decidir_acesso, eh_caminho_login_mudado, ClasseFonte, Decisao, Leitura, Perfil,
};

pub const MAX_REDIRECIONAMENTOS: usize = 5;
const PRAZO_CONEXAO: Duration = Duration::from_secs(10);
const PRAZO_TOTAL: Duration = Duration::from_secs(20);
const MAX_CORPO: usize = 2 * 1024 * 1024;
const USER_AGENT_GENERICO: &str = "Mozilla/5.0 (compatible; LeitorWeb/1.0)";
const ACCEPT_GENERICO: &str =
    "text/html,application/xhtml+xml,text/plain,application/json,application/xml,text/xml;q=0.9,*/*;q=0.1";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TipoConteudo {
    Html,
    TextoOuEstruturado,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RespostaHttp {
    pub status: u16,
    pub location: Option<String>,
    pub content_type: Option<String>,
    pub corpo: Vec<u8>,
}

/// Cabeçalhos mínimos enviados pelo leitor isolado: sem cookies, sem autorização e sem dados do dono.
pub fn cabecalhos_genericos() -> Vec<(String, String)> {
    vec![
        ("user-agent".to_string(), USER_AGENT_GENERICO.to_string()),
        ("accept".to_string(), ACCEPT_GENERICO.to_string()),
    ]
}

/// Aceita somente HTML, XHTML, texto puro, JSON e XML/feeds. PDF e demais tipos são recusados.
pub fn tipo_conteudo_aceito(content_type: Option<&str>) -> Option<TipoConteudo> {
    let bruto = content_type?;
    let media = bruto
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match media.as_str() {
        "text/html" | "application/xhtml+xml" => Some(TipoConteudo::Html),
        "text/plain"
        | "application/json"
        | "text/json"
        | "application/xml"
        | "text/xml"
        | "application/rss+xml"
        | "application/atom+xml" => Some(TipoConteudo::TextoOuEstruturado),
        m if m.ends_with("+json") || m.ends_with("+xml") => Some(TipoConteudo::TextoOuEstruturado),
        _ => None,
    }
}

fn eh_tag_bloco(nome: &str) -> bool {
    matches!(
        nome,
        "p" | "div"
            | "br"
            | "hr"
            | "li"
            | "tr"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "section"
            | "article"
            | "header"
            | "footer"
            | "main"
            | "aside"
            | "nav"
            | "blockquote"
            | "pre"
            | "title"
            | "ul"
            | "ol"
            | "table"
    )
}

fn decodificar_entidades(texto: &str, out: &mut String) {
    let mut i = 0;
    while i < texto.len() {
        let Some(rel) = texto[i..].find('&') else {
            out.push_str(&texto[i..]);
            break;
        };
        out.push_str(&texto[i..i + rel]);
        let amp = i + rel;
        let resto = &texto[amp..];
        // Limita a busca de ';' a 13 bytes em fronteira UTF-8 para evitar custo quadrático em '&' repetidos.
        let mut fim_janela = resto.len().min(13);
        while !resto.is_char_boundary(fim_janela) {
            fim_janela -= 1;
        }
        let Some(semi) = resto[..fim_janela].find(';') else {
            out.push('&');
            i = amp + 1;
            continue;
        };
        let entidade = &resto[1..semi];
        let substituida = match entidade {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" | "#39" => Some('\''),
            "nbsp" => Some(' '),
            _ if entidade.starts_with("#x") || entidade.starts_with("#X") => {
                u32::from_str_radix(&entidade[2..], 16)
                    .ok()
                    .and_then(char::from_u32)
            }
            _ if entidade.starts_with('#') => {
                entidade[1..].parse::<u32>().ok().and_then(char::from_u32)
            }
            _ => None,
        };
        if let Some(ch) = substituida {
            out.push(ch);
            i = amp + semi + 1;
        } else {
            out.push('&');
            i = amp + 1;
        }
    }
}

fn encontrar_fechamento_tag(html: &str, nome: &str) -> Option<usize> {
    let mut pos = 0;
    while pos < html.len() {
        let rel = html[pos..].find("</")?;
        let inicio = pos + rel;
        let apos = &html[inicio + 2..];
        if apos.len() > nome.len()
            && apos.is_char_boundary(nome.len())
            && apos[..nome.len()].eq_ignore_ascii_case(nome)
        {
            let cauda = &apos[nome.len()..];
            let bytes = cauda.as_bytes();
            let mut j = 0;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j == bytes.len() {
                return None;
            }
            if bytes[j] == b'>' {
                return Some(inicio + 2 + nome.len() + j + 1);
            }
            // Para no primeiro caractere diferente de espaço para não varrer até o fim repetidas vezes.
            pos = inicio + 2 + nome.len() + j;
            continue;
        }
        pos = inicio + 2;
    }
    None
}

// Mapeamento de 0x80..=0x9F no padrão Windows-1252 (usado também para ISO-8859-1).
const TABELA_WINDOWS_1252: [char; 32] = [
    '\u{20AC}', '\u{FFFD}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{FFFD}', '\u{017D}', '\u{FFFD}',
    '\u{FFFD}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{FFFD}', '\u{017E}', '\u{0178}',
];

fn charset_de_content_type(valor: &str) -> Option<String> {
    for parte in valor.split(';') {
        let Some((nome, val)) = parte.split_once('=') else {
            continue;
        };
        if nome.trim().eq_ignore_ascii_case("charset") {
            let limpo = val.trim().trim_matches(|c| c == '"' || c == '\'').trim();
            if !limpo.is_empty() {
                return Some(limpo.to_string());
            }
        }
    }
    None
}

fn charset_em_meta_tag(tag: &str) -> Option<String> {
    let bytes = tag.as_bytes();
    let mut i = 0;
    let mut eh_content_type = false;
    let mut valor_content: Option<&str> = None;

    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let nome_ini = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
        {
            i += 1;
        }
        let nome = &tag[nome_ini..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut valor = "";
        if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let aspa = bytes[i];
                i += 1;
                let val_ini = i;
                while i < bytes.len() && bytes[i] != aspa {
                    i += 1;
                }
                valor = &tag[val_ini..i];
                if i < bytes.len() {
                    i += 1;
                }
            } else {
                let val_ini = i;
                while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                valor = &tag[val_ini..i];
            }
        }
        if nome.eq_ignore_ascii_case("charset") {
            let cs = valor.trim();
            if !cs.is_empty() {
                return Some(cs.to_string());
            }
        } else if nome.eq_ignore_ascii_case("http-equiv") {
            eh_content_type = valor.trim().eq_ignore_ascii_case("content-type");
        } else if nome.eq_ignore_ascii_case("content") {
            valor_content = Some(valor);
        }
    }

    if eh_content_type {
        return valor_content.and_then(charset_de_content_type);
    }
    None
}

fn charset_de_meta(corpo: &[u8]) -> Option<String> {
    let cabeca = String::from_utf8_lossy(&corpo[..corpo.len().min(1024)]);
    let minusculo = cabeca.to_ascii_lowercase();
    let mut pos = 0;
    while let Some(rel) = minusculo[pos..].find("<meta") {
        let inicio = pos + rel + 5;
        let Some(prox) = minusculo.as_bytes().get(inicio) else {
            break;
        };
        if !prox.is_ascii_whitespace() {
            pos = inicio;
            continue;
        }
        let Some(rel_fim) = minusculo[inicio..].find('>') else {
            break;
        };
        if let Some(cs) = charset_em_meta_tag(&cabeca[inicio..inicio + rel_fim]) {
            return Some(cs);
        }
        pos = inicio + rel_fim + 1;
    }
    None
}

fn eh_windows_1252(charset: &str) -> bool {
    matches!(
        charset.trim().to_ascii_lowercase().as_str(),
        "windows-1252"
            | "cp1252"
            | "x-cp1252"
            | "iso-8859-1"
            | "iso_8859-1"
            | "iso8859-1"
            | "latin1"
            | "latin-1"
    )
}

fn decodificar_windows_1252(corpo: &[u8]) -> String {
    let mut out = String::with_capacity(corpo.len());
    for &b in corpo {
        let ch = match b {
            0x80..=0x9F => TABELA_WINDOWS_1252[(b - 0x80) as usize],
            _ => b as char,
        };
        out.push(ch);
    }
    out
}

fn decodificar_corpo<'a>(
    corpo: &'a [u8],
    content_type: Option<&str>,
    tipo: TipoConteudo,
) -> Cow<'a, str> {
    let charset = content_type.and_then(charset_de_content_type).or_else(|| {
        if tipo == TipoConteudo::Html {
            charset_de_meta(corpo)
        } else {
            None
        }
    });
    if charset.as_deref().is_some_and(eh_windows_1252) {
        Cow::Owned(decodificar_windows_1252(corpo))
    } else {
        String::from_utf8_lossy(corpo)
    }
}

/// Extrai texto simples de HTML removendo comentários e blocos `<script>`, `<style>` e `<noscript>`,
/// preservando quebras de linha em tags de bloco e colapsando espaços extras.
pub fn extrair_texto_html(html: &str) -> String {
    let mut bruto = String::with_capacity(html.len().min(MAX_CORPO));
    let mut i = 0;
    while i < html.len() {
        let Some(rel) = html[i..].find('<') else {
            decodificar_entidades(&html[i..], &mut bruto);
            break;
        };
        let inicio_tag = i + rel;
        if inicio_tag > i {
            decodificar_entidades(&html[i..inicio_tag], &mut bruto);
        }
        if html[inicio_tag..].starts_with("<!--") {
            if let Some(fim) = html[inicio_tag + 4..].find("-->") {
                i = inicio_tag + 4 + fim + 3;
                continue;
            }
            break;
        }
        let Some(rel_fim) = html[inicio_tag + 1..].find('>') else {
            break;
        };
        let fim_tag = inicio_tag + 1 + rel_fim;
        let dentro = html[inicio_tag + 1..fim_tag].trim();
        let fechando = dentro.starts_with('/');
        let auto_fechada = dentro.ends_with('/');
        let nome = dentro
            .trim_start_matches('/')
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();

        if !fechando && !auto_fechada && matches!(nome.as_str(), "script" | "style" | "noscript") {
            if let Some(avanco) = encontrar_fechamento_tag(&html[fim_tag + 1..], &nome) {
                i = fim_tag + 1 + avanco;
                continue;
            }
            break;
        }

        if eh_tag_bloco(&nome) {
            if !bruto.ends_with('\n') {
                bruto.push('\n');
            }
        } else if matches!(nome.as_str(), "td" | "th") && !bruto.ends_with(['\n', ' ']) {
            bruto.push(' ');
        }

        i = fim_tag + 1;
    }

    bruto
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn limpar_texto_isolado(bruto: &str, tipo: TipoConteudo) -> (String, bool) {
    let extraido = match tipo {
        TipoConteudo::Html => extrair_texto_html(bruto),
        TipoConteudo::TextoOuEstruturado => bruto.to_string(),
    };
    let mut out = String::new();
    for linha in extraido.lines() {
        // Uma linha enorme (JSON numa linha só) estoura o total e a leitura sai parcial: cortar em
        // silêncio esconderia mudanças depois do corte.
        let limpa = sanitize_external_text(linha, super::leitura::MAX_TEXTO + 1);
        if limpa.is_empty() {
            continue;
        }
        let extra = usize::from(!out.is_empty()) + limpa.len();
        if out.len() + extra > super::leitura::MAX_TEXTO {
            return (out, true);
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&limpa);
    }
    (out, false)
}

async fn resolver_host(host: String, porta: u16) -> Result<Vec<SocketAddr>, String> {
    let limpo = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = limpo.parse::<IpAddr>() {
        return Ok(vec![SocketAddr::new(ip, porta)]);
    }
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((limpo, porta))
        .await
        .map_err(|_| "falha ao resolver o servidor".to_string())?
        .collect();
    if addrs.is_empty() {
        return Err("o servidor não retornou endereços".to_string());
    }
    Ok(addrs)
}

fn construir_cliente(host: &str, addrs: &[SocketAddr]) -> Result<reqwest::Client, String> {
    let limpo = host.trim_start_matches('[').trim_end_matches(']');
    let mut builder = reqwest::Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(PRAZO_CONEXAO)
        .timeout(PRAZO_TOTAL);
    if limpo.parse::<IpAddr>().is_err() {
        builder = builder.resolve_to_addrs(limpo, addrs);
    }
    builder.build().map_err(|e| e.to_string())
}

async fn transport_reqwest(
    url: reqwest::Url,
    host: String,
    addrs: Vec<SocketAddr>,
    cabecalhos: Vec<(String, String)>,
) -> Result<RespostaHttp, String> {
    let cliente = construir_cliente(&host, &addrs)?;
    let mut req = cliente.get(url.as_str());
    for (k, v) in &cabecalhos {
        req = req.header(k.as_str(), v.as_str());
    }
    let resp = req.send().await.map_err(|_| "falha de rede".to_string())?;
    let status = resp.status().as_u16();
    let location = resp
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let corpo = if (200..300).contains(&status)
        && tipo_conteudo_aceito(content_type.as_deref()).is_some()
    {
        crate::net::read_capped(resp, MAX_CORPO).await?
    } else {
        Vec::new()
    };
    Ok(RespostaHttp {
        status,
        location,
        content_type,
        corpo,
    })
}

/// Núcleo assíncrono com resolução de DNS e transporte HTTP injetáveis para testes sem rede.
pub async fn ler_async_com<FR, FRFut, FT, FTFut>(
    url_inicial: &str,
    classe: ClasseFonte,
    na_lista: bool,
    bloqueios: &[String],
    isolamento_disponivel: bool,
    mut resolver: FR,
    mut transport: FT,
) -> (Decisao, Leitura)
where
    FR: FnMut(String, u16) -> FRFut,
    FRFut: Future<Output = Result<Vec<SocketAddr>, String>>,
    FT: FnMut(reqwest::Url, String, Vec<SocketAddr>, Vec<(String, String)>) -> FTFut,
    FTFut: Future<Output = Result<RespostaHttp, String>>,
{
    let mut cadeia: Vec<String> = Vec::new();
    let mut url_atual_str = url_inicial.to_string();

    for salto in 0..=MAX_REDIRECIONAMENTOS {
        let dec = decidir_acesso(
            url_inicial,
            classe,
            na_lista,
            bloqueios,
            isolamento_disponivel,
            &cadeia,
        );
        match &dec {
            Decisao::Ler {
                perfil: Perfil::Isolado | Perfil::SemCredenciais,
            } => {}
            Decisao::Adiar { .. } => return (dec, Leitura::AcessoNegado),
            Decisao::Bloquear { .. }
            | Decisao::Ler {
                perfil: Perfil::Pessoal,
            } => {
                return (dec, Leitura::ForaDoEscopo);
            }
        }

        let Ok(url_atual) = reqwest::Url::parse(&url_atual_str) else {
            return (
                Decisao::Bloquear {
                    motivo: "endereço inválido".into(),
                },
                Leitura::ForaDoEscopo,
            );
        };
        if url_atual.scheme() != "https" {
            return (
                Decisao::Bloquear {
                    motivo: "o leitor isolado aceita apenas https".into(),
                },
                Leitura::ForaDoEscopo,
            );
        }
        let Some(host_raw) = url_atual.host_str() else {
            return (
                Decisao::Bloquear {
                    motivo: "endereço sem servidor".into(),
                },
                Leitura::ForaDoEscopo,
            );
        };
        let host = host_raw
            .trim_start_matches('[')
            .trim_end_matches(']')
            .to_string();
        let porta = url_atual.port_or_known_default().unwrap_or(0);
        if porta != 443 {
            return (
                Decisao::Bloquear {
                    motivo: "o leitor isolado aceita apenas a porta 443".into(),
                },
                Leitura::ForaDoEscopo,
            );
        }

        let addrs = match resolver(host.clone(), porta).await {
            Ok(a) if !a.is_empty() => a,
            _ => return (dec, Leitura::Falha),
        };
        if addrs
            .iter()
            .any(|a| crate::net::is_private_or_special_ip(a.ip()))
        {
            return (
                Decisao::Bloquear {
                    motivo: format!("\"{host}\" resolveu para endereço privado ou especial"),
                },
                Leitura::ForaDoEscopo,
            );
        }

        let cabecalhos = cabecalhos_genericos();
        let resp = match transport(url_atual.clone(), host, addrs, cabecalhos).await {
            Ok(r) => r,
            Err(_) => return (dec, Leitura::Falha),
        };

        if matches!(resp.status, 301 | 302 | 303 | 307 | 308) {
            if salto == MAX_REDIRECIONAMENTOS {
                return (dec, Leitura::Falha);
            }
            let Some(loc) = resp
                .location
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                return (dec, Leitura::Falha);
            };
            let Ok(proximo) = url_atual.join(loc) else {
                return (
                    Decisao::Bloquear {
                        motivo: "redirecionamento para endereço inválido".into(),
                    },
                    Leitura::ForaDoEscopo,
                );
            };
            let proximo_str = proximo.to_string();
            if proximo.scheme() != "https" {
                return (
                    Decisao::Bloquear {
                        motivo: "o leitor isolado aceita apenas https".into(),
                    },
                    Leitura::ForaDoEscopo,
                );
            }
            cadeia.push(proximo_str.clone());
            url_atual_str = proximo_str;
            continue;
        }

        if resp.status == 401 {
            return (dec, Leitura::LoginVencido);
        }
        if resp.status == 403 {
            return (dec, Leitura::AcessoNegado);
        }
        if !(200..300).contains(&resp.status) {
            return (dec, Leitura::Falha);
        }
        if eh_caminho_login_mudado(url_inicial, url_atual.as_str()) {
            return (dec, Leitura::LoginVencido);
        }
        let Some(tipo) = tipo_conteudo_aceito(resp.content_type.as_deref()) else {
            return (dec, Leitura::Falha);
        };
        let bruto = decodificar_corpo(&resp.corpo, resp.content_type.as_deref(), tipo);
        let (texto, cortado) = limpar_texto_isolado(&bruto, tipo);
        // Conferir `cortado` antes de `texto.is_empty()` garante que linha única gigante vire Parcial.
        if cortado {
            return (dec, Leitura::Parcial);
        }
        if texto.is_empty() {
            return (dec, Leitura::Falha);
        }
        return (dec, Leitura::Ok(texto));
    }

    (
        Decisao::Ler {
            perfil: if classe == ClasseFonte::Publica {
                Perfil::SemCredenciais
            } else {
                Perfil::Isolado
            },
        },
        Leitura::Falha,
    )
}

/// Executa o futuro no runtime do Tauri sem entrar em pânico quando chamado de `spawn_blocking`
/// ou de uma thread síncrona comum.
fn executar_no_runtime_tauri<F, T>(fut: F) -> T
where
    F: Future<Output = T>,
{
    if tokio::runtime::Handle::try_current()
        .is_ok_and(|h| h.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread)
    {
        tokio::task::block_in_place(|| tauri::async_runtime::block_on(fut))
    } else {
        tauri::async_runtime::block_on(fut)
    }
}

/// Leitura síncrona via leitor HTTP isolado, segura para ser chamada de `spawn_blocking`.
pub fn ler(
    url: &str,
    classe: ClasseFonte,
    na_lista: bool,
    bloqueios: &[String],
    isolamento_disponivel: bool,
) -> (Decisao, Leitura) {
    let url = url.to_string();
    let bloqueios = bloqueios.to_vec();
    executar_no_runtime_tauri(async move {
        ler_async_com(
            &url,
            classe,
            na_lista,
            &bloqueios,
            isolamento_disponivel,
            resolver_host,
            transport_reqwest,
        )
        .await
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::rc::Rc;

    fn ip_publico(porta: u16) -> Vec<SocketAddr> {
        vec![SocketAddr::new("93.184.216.34".parse().unwrap(), porta)]
    }

    #[test]
    fn extrai_texto_simples_do_html_sem_script_ou_style() {
        let html = r#"
            <!doctype html>
            <html>
              <head>
                <title>Lançamentos</title>
                <style type="text/css">body { color: red; } .oculto { display: none; }</style>
                <script>const segredo = "nao_deve_aparecer"; alert(1);</script>
              </head>
              <body>
                <!-- comentario ignorado -->
                <h1>Versão 3.1 &amp; Notas</h1>
                <p>Publicado hoje &lt;oficial&gt;.</p>
                <noscript>Ative JS</noscript>
                <div>Item 1<br>Item 2</div>
              </body>
            </html>
        "#;
        let texto = extrair_texto_html(html);
        assert!(texto.contains("Lançamentos"));
        assert!(texto.contains("Versão 3.1 & Notas"));
        assert!(texto.contains("Publicado hoje <oficial>."));
        assert!(texto.contains("Item 1\nItem 2"));
        assert!(!texto.contains("color: red"));
        assert!(!texto.contains("nao_deve_aparecer"));
        assert!(!texto.contains("comentario ignorado"));
        assert!(!texto.contains("Ative JS"));
    }

    #[test]
    fn linha_longa_nao_e_cortada_em_silencio() {
        let longa = format!("{} preco 10", "a ".repeat(2_000));
        let (texto, cortado) = limpar_texto_isolado(&longa, TipoConteudo::TextoOuEstruturado);
        assert!(texto.ends_with("preco 10") && !cortado);
        let enorme = "a".repeat(super::super::leitura::MAX_TEXTO + 50);
        assert!(limpar_texto_isolado(&enorme, TipoConteudo::TextoOuEstruturado).1);
    }

    #[test]
    fn tipos_de_conteudo_aceitos_e_recusados() {
        for ok in [
            "text/html; charset=utf-8",
            "TEXT/PLAIN",
            "application/xhtml+xml",
            "application/json",
            "application/feed+json",
            "application/xml",
            "text/xml; charset=utf-8",
            "application/rss+xml",
            "application/atom+xml",
        ] {
            assert!(tipo_conteudo_aceito(Some(ok)).is_some(), "{ok}");
        }
        for ruim in [
            "application/pdf",
            "application/pdf; name=relatorio.pdf",
            "application/octet-stream",
            "image/png",
            "video/mp4",
        ] {
            assert_eq!(tipo_conteudo_aceito(Some(ruim)), None, "{ruim}");
        }
        assert_eq!(tipo_conteudo_aceito(None), None);
    }

    #[test]
    fn isolado_nao_envia_cookie_ou_authorization_e_nao_repassa_set_cookie_entre_saltos() {
        type Enviada = (String, Vec<(String, String)>);
        let enviadas: Rc<RefCell<Vec<Enviada>>> = Rc::new(RefCell::new(Vec::new()));
        let enviadas_ref = enviadas.clone();

        let (dec, leit) = tauri::async_runtime::block_on(ler_async_com(
            "https://desconhecido.exemplo.test/inicio",
            ClasseFonte::Desconhecida,
            false,
            &[],
            true,
            |_host, porta| async move { Ok(ip_publico(porta)) },
            move |url, _host, _addrs, cab| {
                enviadas_ref.borrow_mut().push((url.to_string(), cab));
                let passo = enviadas_ref.borrow().len();
                async move {
                    if passo == 1 {
                        // Simula resposta com Set-Cookie que jamais deve ir para o salto seguinte.
                        Ok(RespostaHttp {
                            status: 302,
                            location: Some("https://desconhecido.exemplo.test/final".into()),
                            content_type: None,
                            corpo: Vec::new(),
                        })
                    } else {
                        Ok(RespostaHttp {
                            status: 200,
                            location: None,
                            content_type: Some("text/html; charset=utf-8".into()),
                            corpo: b"<p>Versao 4.0 disponivel</p>".to_vec(),
                        })
                    }
                }
            },
        ));

        assert_eq!(
            dec,
            Decisao::Ler {
                perfil: Perfil::Isolado
            }
        );
        assert_eq!(leit, Leitura::Ok("Versao 4.0 disponivel".into()));
        let reqs = enviadas.borrow();
        assert_eq!(reqs.len(), 2);
        for (url, hdrs) in reqs.iter() {
            assert!(
                !hdrs.iter().any(|(k, _)| k.eq_ignore_ascii_case("cookie")
                    || k.eq_ignore_ascii_case("authorization")),
                "não deve enviar Cookie nem Authorization para {url}"
            );
            let ua = hdrs
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
                .map(|(_, v)| v.as_str())
                .unwrap_or("");
            assert!(!ua.is_empty());
        }
    }

    #[test]
    fn redirecionamento_para_dominio_bloqueado_e_para_ip_privado_param_antes_de_conectar() {
        // 1) Redirecionamento para domínio bloqueado para antes de resolver/conectar no 2º salto.
        let conexoes = Rc::new(Cell::new(0usize));
        let conexoes_ref = conexoes.clone();
        let bloqueios = vec!["bloqueado.exemplo.test".to_string()];

        let (dec, leit) = tauri::async_runtime::block_on(ler_async_com(
            "https://desconhecido.exemplo.test/origem",
            ClasseFonte::Desconhecida,
            false,
            &bloqueios,
            true,
            |_host, porta| async move { Ok(ip_publico(porta)) },
            move |_url, _host, _addrs, _cab| {
                conexoes_ref.set(conexoes_ref.get() + 1);
                async move {
                    Ok(RespostaHttp {
                        status: 302,
                        location: Some("https://sub.bloqueado.exemplo.test/destino".into()),
                        content_type: None,
                        corpo: Vec::new(),
                    })
                }
            },
        ));
        assert!(matches!(dec, Decisao::Bloquear { .. }), "{dec:?}");
        assert_eq!(leit, Leitura::ForaDoEscopo);
        assert_eq!(conexoes.get(), 1);

        // 2) Redirecionamento cujo host resolve para IP privado para antes de conectar no 2º salto.
        let conexoes = Rc::new(Cell::new(0usize));
        let conexoes_ref = conexoes.clone();
        let (dec, leit) = tauri::async_runtime::block_on(ler_async_com(
            "https://publico.exemplo.test/origem",
            ClasseFonte::Publica,
            false,
            &[],
            true,
            |host, porta| async move {
                if host == "ssrf.exemplo.test" {
                    Ok(vec![SocketAddr::new("10.0.0.5".parse().unwrap(), porta)])
                } else {
                    Ok(ip_publico(porta))
                }
            },
            move |_url, _host, _addrs, _cab| {
                conexoes_ref.set(conexoes_ref.get() + 1);
                async move {
                    Ok(RespostaHttp {
                        status: 302,
                        location: Some("https://ssrf.exemplo.test/interno".into()),
                        content_type: None,
                        corpo: Vec::new(),
                    })
                }
            },
        ));
        assert!(matches!(dec, Decisao::Bloquear { .. }), "{dec:?}");
        assert_eq!(leit, Leitura::ForaDoEscopo);
        assert_eq!(conexoes.get(), 1);

        // 3) Host inicial resolvendo para 127.0.0.1 / 169.254.169.254 / ::1 nunca conecta.
        for ip in ["127.0.0.1", "169.254.169.254", "::1"] {
            let conectou = Rc::new(Cell::new(false));
            let conectou_ref = conectou.clone();
            let ip_addr: IpAddr = ip.parse().unwrap();
            let (dec, leit) = tauri::async_runtime::block_on(ler_async_com(
                "https://externo.exemplo.test/",
                ClasseFonte::Desconhecida,
                false,
                &[],
                true,
                move |_host, porta| async move { Ok(vec![SocketAddr::new(ip_addr, porta)]) },
                move |_, _, _, _| {
                    conectou_ref.set(true);
                    async move { unreachable!() }
                },
            ));
            assert!(!conectou.get(), "não deve conectar em {ip}");
            assert!(matches!(dec, Decisao::Bloquear { .. }), "{ip}: {dec:?}");
            assert_eq!(leit, Leitura::ForaDoEscopo);
        }
    }

    #[test]
    fn pdf_e_recusado_sem_gravar_arquivo_e_login_vencido_e_detectado() {
        let dir = std::env::temp_dir().join(format!("lumen-isolado-pdf-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let antes = std::fs::read_dir(&dir).unwrap().count();

        let (dec, leit) = tauri::async_runtime::block_on(ler_async_com(
            "https://docs.exemplo.test/manual.pdf",
            ClasseFonte::Publica,
            false,
            &[],
            true,
            |_host, porta| async move { Ok(ip_publico(porta)) },
            |_url, _host, _addrs, _cab| async move {
                Ok(RespostaHttp {
                    status: 200,
                    location: None,
                    content_type: Some("application/pdf".into()),
                    corpo: b"%PDF-1.4\nconteudo".to_vec(),
                })
            },
        ));
        assert_eq!(
            dec,
            Decisao::Ler {
                perfil: Perfil::SemCredenciais
            }
        );
        assert_eq!(leit, Leitura::Falha);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), antes);
        let _ = std::fs::remove_dir_all(&dir);

        // 401 -> LoginVencido
        let (_, leit_401) = tauri::async_runtime::block_on(ler_async_com(
            "https://desconhecido.exemplo.test/painel",
            ClasseFonte::Desconhecida,
            false,
            &[],
            true,
            |_host, porta| async move { Ok(ip_publico(porta)) },
            |_url, _host, _addrs, _cab| async move {
                Ok(RespostaHttp {
                    status: 401,
                    location: None,
                    content_type: Some("text/plain".into()),
                    corpo: Vec::new(),
                })
            },
        ));
        assert_eq!(leit_401, Leitura::LoginVencido);

        // Redirecionamento para /login -> LoginVencido
        let hops = Rc::new(Cell::new(0usize));
        let hops_ref = hops.clone();
        let (_, leit_login) = tauri::async_runtime::block_on(ler_async_com(
            "https://desconhecido.exemplo.test/area",
            ClasseFonte::Desconhecida,
            false,
            &[],
            true,
            |_host, porta| async move { Ok(ip_publico(porta)) },
            move |_url, _host, _addrs, _cab| {
                let h = hops_ref.get() + 1;
                hops_ref.set(h);
                async move {
                    if h == 1 {
                        Ok(RespostaHttp {
                            status: 302,
                            location: Some("/login?next=/area".into()),
                            content_type: None,
                            corpo: Vec::new(),
                        })
                    } else {
                        Ok(RespostaHttp {
                            status: 200,
                            location: None,
                            content_type: Some("text/html".into()),
                            corpo: b"<h1>Entrar</h1>".to_vec(),
                        })
                    }
                }
            },
        ));
        assert_eq!(leit_login, Leitura::LoginVencido);
    }

    #[test]
    fn http_simples_sem_https_e_recusado_e_limite_de_redirecionamentos_para_em_5() {
        let conectou = Rc::new(Cell::new(false));
        let conectou_ref = conectou.clone();
        let (dec, leit) = tauri::async_runtime::block_on(ler_async_com(
            "http://desconhecido.exemplo.test/",
            ClasseFonte::Desconhecida,
            false,
            &[],
            true,
            |_host, porta| async move { Ok(ip_publico(porta)) },
            move |_, _, _, _| {
                conectou_ref.set(true);
                async move { unreachable!() }
            },
        ));
        assert!(!conectou.get());
        assert!(matches!(dec, Decisao::Bloquear { .. }));
        assert_eq!(leit, Leitura::ForaDoEscopo);

        // 6 redirecionamentos seguidos -> para após 5 saltos com Falha.
        let count = Rc::new(Cell::new(0usize));
        let count_ref = count.clone();
        let (_, leit) = tauri::async_runtime::block_on(ler_async_com(
            "https://desconhecido.exemplo.test/0",
            ClasseFonte::Desconhecida,
            false,
            &[],
            true,
            |_host, porta| async move { Ok(ip_publico(porta)) },
            move |_url, _host, _addrs, _cab| {
                let n = count_ref.get() + 1;
                count_ref.set(n);
                async move {
                    Ok(RespostaHttp {
                        status: 302,
                        location: Some(format!("https://desconhecido.exemplo.test/{n}")),
                        content_type: None,
                        corpo: Vec::new(),
                    })
                }
            },
        ));
        assert_eq!(count.get(), MAX_REDIRECIONAMENTOS + 1);
        assert_eq!(leit, Leitura::Falha);
    }

    #[test]
    fn executar_no_runtime_tauri_nao_entra_em_panico_dentro_de_spawn_blocking() {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .unwrap();
        let res = rt.block_on(async {
            tokio::task::spawn_blocking(|| executar_no_runtime_tauri(async { 42usize }))
                .await
                .unwrap()
        });
        assert_eq!(res, 42);

        // Também funciona quando chamado pelo spawn_blocking do próprio runtime do Tauri.
        let res_tauri = tauri::async_runtime::block_on(async {
            tauri::async_runtime::spawn_blocking(|| {
                ler(
                    "http://127.0.0.1/",
                    ClasseFonte::Desconhecida,
                    false,
                    &[],
                    true,
                )
            })
            .await
            .unwrap()
        });
        assert!(matches!(res_tauri.0, Decisao::Bloquear { .. }));
        assert_eq!(res_tauri.1, Leitura::ForaDoEscopo);

        // E construir_cliente monta reqwest::Client sem erro com IP público fixado.
        assert!(construir_cliente("exemplo.test", &ip_publico(443)).is_ok());
    }

    #[test]
    fn extrair_texto_html_termina_rapido_em_entradas_hostis_de_2_mib() {
        use std::time::{Duration, Instant};

        let amps = "&".repeat(2 * 1024 * 1024);
        let scripts = format!(
            "<script>{}</script>",
            "</script ".repeat((2 * 1024 * 1024) / 9)
        );
        let abertos = "<".repeat(2 * 1024 * 1024);
        let comentarios = "<!--".repeat(512 * 1024);

        let inicio = Instant::now();
        assert!(!extrair_texto_html(&amps).is_empty());
        assert_eq!(extrair_texto_html(&scripts), "");
        assert_eq!(extrair_texto_html(&abertos), "");
        assert_eq!(extrair_texto_html(&comentarios), "");
        assert!(
            inicio.elapsed() < Duration::from_secs(5),
            "demorou {:?}",
            inicio.elapsed()
        );
    }

    #[test]
    fn porta_diferente_de_443_e_bloqueada_antes_do_dns_na_inicial_e_no_salto() {
        let dns_chamadas = Rc::new(Cell::new(0usize));
        let dns_ref = dns_chamadas.clone();
        let (dec, leit) = tauri::async_runtime::block_on(ler_async_com(
            "https://desconhecido.exemplo.test:8443/inicio",
            ClasseFonte::Desconhecida,
            false,
            &[],
            true,
            move |_host, porta| {
                dns_ref.set(dns_ref.get() + 1);
                async move { Ok(ip_publico(porta)) }
            },
            |_url, _host, _addrs, _cab| async move { unreachable!() },
        ));
        assert!(matches!(dec, Decisao::Bloquear { .. }), "{dec:?}");
        assert_eq!(leit, Leitura::ForaDoEscopo);
        assert_eq!(dns_chamadas.get(), 0);

        // Redirecionamento para outra porta também bloqueia antes de resolver DNS no 2º salto.
        let dns_chamadas = Rc::new(Cell::new(0usize));
        let dns_ref = dns_chamadas.clone();
        let (dec, leit) = tauri::async_runtime::block_on(ler_async_com(
            "https://desconhecido.exemplo.test/inicio",
            ClasseFonte::Desconhecida,
            false,
            &[],
            true,
            move |_host, porta| {
                dns_ref.set(dns_ref.get() + 1);
                async move { Ok(ip_publico(porta)) }
            },
            |_url, _host, _addrs, _cab| async move {
                Ok(RespostaHttp {
                    status: 302,
                    location: Some("https://desconhecido.exemplo.test:8443/salto".into()),
                    content_type: None,
                    corpo: Vec::new(),
                })
            },
        ));
        assert!(matches!(dec, Decisao::Bloquear { .. }), "{dec:?}");
        assert_eq!(leit, Leitura::ForaDoEscopo);
        assert_eq!(dns_chamadas.get(), 1);
    }

    #[test]
    fn codificacao_respeita_content_type_e_meta_para_windows_1252_e_iso_8859_1() {
        // 1) Header ISO-8859-1 tratado como Windows-1252 (0x80='€', 0x93='“', 0x94='”', 0xE7='ç', 0xE3='ã').
        let corpo_1252 = b"<p>\x80 \x93promo\xe7\xe3o\x94</p>".to_vec();
        let (_, leit) = tauri::async_runtime::block_on(ler_async_com(
            "https://desconhecido.exemplo.test/1252",
            ClasseFonte::Desconhecida,
            false,
            &[],
            true,
            |_host, porta| async move { Ok(ip_publico(porta)) },
            move |_, _, _, _| {
                let c = corpo_1252.clone();
                async move {
                    Ok(RespostaHttp {
                        status: 200,
                        location: None,
                        content_type: Some("text/html; charset=ISO-8859-1".into()),
                        corpo: c,
                    })
                }
            },
        ));
        assert_eq!(leit, Leitura::Ok("€ “promoção”".into()));

        // 2) Sem charset no Content-Type: lê <meta charset="windows-1252"> e <meta http-equiv="Content-Type">.
        let meta_charset = b"<meta charset=\"windows-1252\"><p>Vers\xe3o \x80</p>".to_vec();
        let (_, leit_meta) = tauri::async_runtime::block_on(ler_async_com(
            "https://desconhecido.exemplo.test/meta",
            ClasseFonte::Desconhecida,
            false,
            &[],
            true,
            |_host, porta| async move { Ok(ip_publico(porta)) },
            move |_, _, _, _| {
                let c = meta_charset.clone();
                async move {
                    Ok(RespostaHttp {
                        status: 200,
                        location: None,
                        content_type: Some("text/html".into()),
                        corpo: c,
                    })
                }
            },
        ));
        assert_eq!(leit_meta, Leitura::Ok("Versão €".into()));

        let mut meta_http_equiv =
            b"<meta http-equiv=\"Content-Type\" content=\"text/html; charset=iso-8859-1\"><p>\xe9</p>"
                .to_vec();
        assert_eq!(
            decodificar_corpo(&meta_http_equiv, Some("text/html"), TipoConteudo::Html),
            "<meta http-equiv=\"Content-Type\" content=\"text/html; charset=iso-8859-1\"><p>é</p>"
        );

        // 3) <meta charset> após os primeiros 1024 bytes é ignorado e cai em UTF-8 com perda.
        meta_http_equiv.clear();
        meta_http_equiv.resize(1025, b' ');
        meta_http_equiv.extend_from_slice(b"<meta charset=\"windows-1252\"><p>\xe9</p>");
        assert!(
            decodificar_corpo(&meta_http_equiv, Some("text/html"), TipoConteudo::Html)
                .contains('\u{FFFD}')
        );

        // 4) Charset do Content-Type prevalece sobre <meta charset>.
        let conflito = b"<meta charset=\"windows-1252\"><p>\xe9</p>";
        assert!(decodificar_corpo(
            conflito,
            Some("text/html; charset=utf-8"),
            TipoConteudo::Html
        )
        .contains('\u{FFFD}'));
    }

    #[test]
    fn linha_unica_gigante_retorna_parcial_em_vez_de_falha() {
        let gigante = vec![b'a'; super::super::leitura::MAX_TEXTO + 100];
        let (dec, leit) = tauri::async_runtime::block_on(ler_async_com(
            "https://desconhecido.exemplo.test/gigante.json",
            ClasseFonte::Desconhecida,
            false,
            &[],
            true,
            |_host, porta| async move { Ok(ip_publico(porta)) },
            move |_, _, _, _| {
                let c = gigante.clone();
                async move {
                    Ok(RespostaHttp {
                        status: 200,
                        location: None,
                        content_type: Some("application/json".into()),
                        corpo: c,
                    })
                }
            },
        ));
        assert_eq!(
            dec,
            Decisao::Ler {
                perfil: Perfil::Isolado
            }
        );
        assert_eq!(leit, Leitura::Parcial);
    }
}
