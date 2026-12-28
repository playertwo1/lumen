//! M6.2: a chave geral "Pode navegar na web" (desligada por padrão), a lista de domínios permitidos
//! (vazia por padrão), a opção "Todos os sites" (`todos_sites`, desligada por padrão: qualquer site público
//! vale, a lista vira só restrição opcional) e a normalização de endereços. Sem a chave ligada, ou com o
//! domínio fora da lista e sem "Todos os sites", nenhuma página é aberta. Só `http` e `https`; nada de `file:`, `javascript:`, `data:`, endereço com
//! usuário e senha (`https://permitido.com@outro.com`), IP privado ou `localhost`, a não ser que o dono
//! tenha listado esse endereço.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::computer_use::autorizacao::{normalizar_atalho, ModoAgente};

pub const MAX_DOMINIOS: usize = 50;
pub const MAX_DOMINIO: usize = 253;
pub const MAX_URL: usize = 2000;
pub const MAX_BLOQUEIOS: usize = 200;
pub const MAX_IGNORAR_RADAR: usize = 50;
pub const MAX_TEXTO_IGNORAR_RADAR: usize = 120;
const ARQUIVO: &str = "navegacao-web.json";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub ligado: bool,
    pub dominios: Vec<String>,
    /// "Quais sites" = "Todos os sites" (só pelo Hub): qualquer endereço http ou https público vale, não só
    /// os da lista. Endereços da rede local e do próprio computador continuam recusados, a não ser que o dono
    /// os tenha listado, e tudo o que pede o clique do dono continua pedindo.
    pub todos_sites: bool,
    /// Em qual navegador o Lumen age: o Edge ou o Chrome já abertos do dono (com a depuração ligada por ele
    /// uma vez em `edge://inspect` ou `chrome://inspect`), ou a janela própria do Lumen (o padrão de sempre).
    pub navegador: Navegador,
    /// O atalho que fala com o Lumen na web (Ajustes, Navegação web). Vazio = desligado, o padrão. Mesma
    /// validação de tecla do atalho do Controle do PC; uma tecla inválida também fica desligada.
    pub atalho_web: Vec<String>,
    /// Segurar para falar (padrão) ou tocar para começar e parar, como o modo do Controle do PC.
    pub modo_web: ModoAgente,
    /// Domínios ou hosts bloqueados explicitamente para leituras do radar (D15).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bloqueios: Vec<String>,
    /// Trechos fixos (ex.: banners) ignorados ao normalizar páginas no radar.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub radar_ignorar: Vec<String>,
}

/// O atalho da web como fica gravado: vazio (desligado) ou as teclas validadas pela CP-B.
pub fn atalho_web_valido(codes: &[String]) -> Vec<String> {
    if codes.is_empty() {
        return Vec::new();
    }
    normalizar_atalho(codes).unwrap_or_default()
}

/// O navegador escolhido. Um valor que o Lumen não conhece cai na janela própria (o padrão), e não derruba
/// o arquivo inteiro.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Navegador {
    Edge,
    Chrome,
    /// O Firefox do dono, pela extensão do Lumen (NW-A): o canal com o host nativo (`web/firefox`).
    Firefox,
    #[default]
    #[serde(other)]
    JanelaPropria,
}

impl Navegador {
    /// O texto que a página e o comando `web_navegador_definir` mandam (o mesmo do arquivo).
    pub fn de_texto(t: &str) -> Option<Navegador> {
        match t {
            "edge" => Some(Navegador::Edge),
            "chrome" => Some(Navegador::Chrome),
            "firefox" => Some(Navegador::Firefox),
            "janela_propria" => Some(Navegador::JanelaPropria),
            _ => None,
        }
    }
}

/// Um endereço já conferido: `http` ou `https`, sem usuário nem senha, com o servidor em minúsculas.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Alvo {
    pub host: String,
    /// O endereço que vai ao navegador, reconstruído a partir das partes conferidas.
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Recusa {
    Desligado,
    /// O endereço não é uma página `http` ou `https` comum.
    Invalido(&'static str),
    ForaDaLista(String),
    RedeLocal(String),
}

impl Recusa {
    pub fn explicacao(&self) -> String {
        match self {
            Recusa::Desligado => "o dono não ligou \"Pode navegar na web\" nos Ajustes".into(),
            Recusa::Invalido(m) => format!("endereço recusado: {m}"),
            Recusa::ForaDaLista(h) => format!(
                "o site \"{h}\" não está na lista de domínios permitidos nos Ajustes; só o dono pode acrescentá-lo (Ajustes, Navegação web)"
            ),
            Recusa::RedeLocal(h) => format!(
                "\"{h}\" é um endereço da rede local ou do próprio computador, e o dono não o colocou na lista de domínios permitidos"
            ),
        }
    }
}

// ── Endereços ─────────────────────────────────────────────────────────────────

fn so_ascii_visivel(s: &str) -> bool {
    s.chars().all(|c| c.is_ascii_graphic())
}

/// Um servidor de nome: rótulos de letras, números e hífen. Nome internacional entra já em punycode.
fn host_valido(h: &str) -> bool {
    if h.is_empty() || h.len() > MAX_DOMINIO {
        return false;
    }
    h.split('.').all(|l| {
        !l.is_empty()
            && l.len() <= 63
            && !l.starts_with('-')
            && !l.ends_with('-')
            && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    })
}

/// Endereços numéricos que o navegador aceitaria de formas disfarçadas (`2130706433`, `0x7f.1`, `127.1`):
/// se o último rótulo parece número e o texto não é um IPv4 comum, recusa.
fn numerico_disfarcado(h: &str) -> bool {
    let ultimo = h.rsplit('.').next().unwrap_or("");
    let numero = !ultimo.is_empty() && ultimo.chars().all(|c| c.is_ascii_digit());
    let hex = ultimo.len() > 2
        && ultimo.starts_with("0x")
        && ultimo[2..].chars().all(|c| c.is_ascii_hexdigit());
    (numero || hex) && h.parse::<Ipv4Addr>().is_err()
}

fn separar_host(autoridade: &str) -> Result<String, &'static str> {
    let host = if let Some(resto) = autoridade.strip_prefix('[') {
        let (dentro, depois) = resto.split_once(']').ok_or("endereço IPv6 incompleto")?;
        if !(depois.is_empty() || depois.strip_prefix(':').is_some_and(porta_valida)) {
            return Err("porta inválida");
        }
        dentro.to_string()
    } else {
        match autoridade.rsplit_once(':') {
            Some((h, p)) => {
                if h.contains(':') {
                    return Err("IPv6 sem colchetes");
                }
                if !porta_valida(p) {
                    return Err("porta inválida");
                }
                h.to_string()
            }
            None => autoridade.to_string(),
        }
    };
    Ok(host)
}

fn porta_valida(p: &str) -> bool {
    !p.is_empty()
        && p.len() <= 5
        && p.chars().all(|c| c.is_ascii_digit())
        && p.parse::<u32>().is_ok_and(|n| n <= 65535)
}

/// Confere um endereço de página. Só `http` e `https`, sem usuário e senha, com servidor válido.
pub fn analisar_url(bruto: &str) -> Result<Alvo, Recusa> {
    let bruto = bruto.trim();
    if bruto.is_empty() || bruto.len() > MAX_URL {
        return Err(Recusa::Invalido("vazio ou grande demais"));
    }
    if !so_ascii_visivel(bruto) || bruto.contains('\\') {
        return Err(Recusa::Invalido("tem espaço, controle ou barra invertida"));
    }
    let (esquema, resto) = bruto
        .split_once("://")
        .ok_or(Recusa::Invalido("só http e https"))?;
    let esquema = esquema.to_ascii_lowercase();
    if esquema != "http" && esquema != "https" {
        return Err(Recusa::Invalido("só http e https"));
    }
    let fim = resto.find(['/', '?', '#']).unwrap_or(resto.len());
    let (autoridade, depois) = resto.split_at(fim);
    if autoridade.contains('@') {
        return Err(Recusa::Invalido("endereço com usuário e senha"));
    }
    let host = separar_host(autoridade).map_err(Recusa::Invalido)?;
    let host = host.to_ascii_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host).to_string();
    if host.contains(':') {
        host.parse::<Ipv6Addr>()
            .map_err(|_| Recusa::Invalido("endereço IPv6 inválido"))?;
    } else if !host_valido(&host) {
        return Err(Recusa::Invalido("servidor inválido"));
    } else if numerico_disfarcado(&host) {
        return Err(Recusa::Invalido("endereço numérico fora do padrão"));
    }
    let autoridade = autoridade.to_ascii_lowercase();
    Ok(Alvo {
        url: format!("{esquema}://{autoridade}{depois}"),
        host,
    })
}

fn ip_de(host: &str) -> Option<IpAddr> {
    host.parse::<IpAddr>().ok()
}

fn ipv4_privado(a: Ipv4Addr) -> bool {
    let o = a.octets();
    a.is_private()
        || a.is_loopback()
        || a.is_link_local()
        || a.is_unspecified()
        || a.is_broadcast()
        || a.is_documentation()
        || a.is_multicast()
        || (o[0] == 100 && (64..=127).contains(&o[1]))
        || o[0] == 0
}

/// `localhost`, endereços do próprio computador, da rede local e nomes locais.
pub fn e_rede_local(host: &str) -> bool {
    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".lan")
        || host.ends_with(".home.arpa")
    {
        return true;
    }
    match ip_de(host) {
        Some(IpAddr::V4(a)) => ipv4_privado(a),
        Some(IpAddr::V6(a)) => match a.to_ipv4_mapped() {
            Some(v4) => ipv4_privado(v4),
            None => {
                let s = a.segments();
                a.is_loopback()
                    || a.is_unspecified()
                    || a.is_multicast()
                    || (s[0] & 0xfe00) == 0xfc00
                    || (s[0] & 0xffc0) == 0xfe80
            }
        },
        None => false,
    }
}

/// O domínio como a lista guarda: o servidor em minúsculas, sem esquema, porta, caminho nem `www.`
/// desnecessário (o subdomínio já vale). Aceita o que o dono colar (`https://Exemplo.com:8080/x`).
/// `None` se for outro esquema, tiver usuário e senha, não for um nome com ponto (uma sigla como `com`
/// liberaria tudo), nem `localhost` ou um IP.
pub fn normalizar_dominio(bruto: &str) -> Option<String> {
    let t = bruto.trim();
    if t.is_empty() || t.len() > MAX_DOMINIO + 60 {
        return None;
    }
    let t = t.strip_prefix("*.").unwrap_or(t);
    let com_esquema = if t.contains("://") {
        t.to_string()
    } else {
        format!("https://{t}")
    };
    let host = analisar_url(&com_esquema).ok()?.host;
    if host.len() > MAX_DOMINIO {
        return None;
    }
    if host == "localhost" || ip_de(&host).is_some() || host.contains('.') {
        Some(host)
    } else {
        None
    }
}

/// A lista aceita: domínios válidos, sem repetição, no máximo `MAX_DOMINIOS`.
pub fn filtrar_dominios(lista: &[String]) -> Vec<String> {
    filtrar_dominios_com_limite(lista, MAX_DOMINIOS)
}

fn filtrar_dominios_com_limite(lista: &[String], limite: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for bruto in lista {
        let Some(d) = normalizar_dominio(bruto) else {
            continue;
        };
        if out.contains(&d) {
            continue;
        }
        out.push(d);
        if out.len() >= limite {
            break;
        }
    }
    out
}

/// Bloqueios do radar: normalizados com `normalizar_dominio`, sem repetição, até `MAX_BLOQUEIOS` (200).
pub fn filtrar_bloqueios(lista: &[String]) -> Vec<String> {
    filtrar_dominios_com_limite(lista, MAX_BLOQUEIOS)
}

/// Textos ignorados ao normalizar páginas no radar: até `MAX_IGNORAR_RADAR` (50) itens de até
/// `MAX_TEXTO_IGNORAR_RADAR` (120) caracteres, sem repetição nem vazios.
pub fn filtrar_radar_ignorar(lista: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for bruto in lista {
        let limpo: String = bruto
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect();
        let limpo = limpo
            .trim()
            .chars()
            .take(MAX_TEXTO_IGNORAR_RADAR)
            .collect::<String>()
            .trim_end()
            .to_string();
        if limpo.is_empty() || out.contains(&limpo) {
            continue;
        }
        out.push(limpo);
        if out.len() >= MAX_IGNORAR_RADAR {
            break;
        }
    }
    out
}

impl Config {
    pub fn na_lista(&self, host: &str) -> bool {
        let e_ip = ip_de(host).is_some();
        self.dominios
            .iter()
            .any(|d| host == d || (!e_ip && ip_de(d).is_none() && host.ends_with(&format!(".{d}"))))
    }

    /// A decisão para uma visita: chave ligada, domínio na lista (o subdomínio vale) e, se for da rede
    /// local, só quando o dono listou esse endereço.
    pub fn autoriza(&self, alvo: &Alvo) -> Result<(), Recusa> {
        if !self.ligado {
            return Err(Recusa::Desligado);
        }
        if self.na_lista(&alvo.host) {
            return Ok(());
        }
        if e_rede_local(&alvo.host) {
            return Err(Recusa::RedeLocal(alvo.host.clone()));
        }
        if self.todos_sites {
            return Ok(());
        }
        Err(Recusa::ForaDaLista(alvo.host.clone()))
    }
}

pub fn arquivo() -> PathBuf {
    crate::platform::config_dir().join(ARQUIVO)
}

/// Arquivo ausente ou ilegível é tudo desligado e lista vazia.
pub fn carregar_de(path: &Path) -> Config {
    let c: Config = std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    Config {
        ligado: c.ligado,
        dominios: filtrar_dominios(&c.dominios),
        todos_sites: c.todos_sites,
        navegador: c.navegador,
        atalho_web: atalho_web_valido(&c.atalho_web),
        modo_web: c.modo_web,
        bloqueios: filtrar_bloqueios(&c.bloqueios),
        radar_ignorar: filtrar_radar_ignorar(&c.radar_ignorar),
    }
}

pub fn salvar_em(path: &Path, c: &Config) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        crate::platform::ensure_private_dir(dir).map_err(|e| e.to_string())?;
    }
    let bytes = serde_json::to_vec(c).map_err(|e| e.to_string())?;
    crate::tasks::store::write_atomic(path, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(d: &[&str]) -> Config {
        Config {
            ligado: true,
            dominios: d.iter().map(|s| s.to_string()).collect(),
            ..Config::default()
        }
    }

    fn alvo(u: &str) -> Alvo {
        analisar_url(u).unwrap()
    }

    #[test]
    fn por_padrao_tudo_desligado_e_lista_vazia() {
        let c = Config::default();
        assert!(!c.ligado && c.dominios.is_empty());
        assert_eq!(
            c.autoriza(&alvo("https://exemplo.com")),
            Err(Recusa::Desligado)
        );
        assert_eq!(
            carregar_de(Path::new("C:\\nao\\existe\\x.json")),
            Config::default()
        );
    }

    #[test]
    fn ligado_mas_fora_da_lista_recusa_com_explicacao() {
        let r = cfg(&[])
            .autoriza(&alvo("https://exemplo.com/a"))
            .unwrap_err();
        assert_eq!(r, Recusa::ForaDaLista("exemplo.com".into()));
        let m = r.explicacao();
        assert!(
            m.contains("exemplo.com")
                && m.contains("lista de domínios permitidos")
                && m.contains("só o dono")
        );
    }

    #[test]
    fn subdominio_maiuscula_porta_e_esquema_valem_para_o_dominio_listado() {
        let c = cfg(&["exemplo.com"]);
        for u in [
            "https://exemplo.com",
            "http://EXEMPLO.com/x?y=1#z",
            "https://www.Exemplo.com:8443/a",
            "https://a.b.exemplo.com.",
            "HTTPS://exemplo.COM",
        ] {
            assert_eq!(c.autoriza(&alvo(u)), Ok(()), "{u}");
        }
        // Parecido não é igual.
        for u in [
            "https://exemplo.com.evil.org",
            "https://meuexemplo.com",
            "https://exemplo.org",
            "https://exemplo.com.br",
        ] {
            assert!(
                matches!(c.autoriza(&alvo(u)), Err(Recusa::ForaDaLista(_))),
                "{u}"
            );
        }
    }

    #[test]
    fn so_http_e_https_e_nada_de_usuario_e_senha() {
        for u in [
            "file:///C:/Users/x/segredo.txt",
            "javascript:alert(1)",
            "data:text/html,<b>oi</b>",
            "ftp://exemplo.com/x",
            "about:blank",
            "chrome://settings",
            "exemplo.com",
            "//exemplo.com",
            "https://permitido.com@evil.org/",
            "https://user:senha@exemplo.com/",
            "https://exemplo.com\\@evil.org",
            "https://exemplo.com/a b",
            "https://exem plo.com",
            "https://exemplo.com/a\nb",
            "http://::1/",
            "https://",
            "https://:80",
            "https://exemplo.com:99999",
            "https://exemplo.com:abc",
            "https://exemplo..com",
            "https://-.com",
            "https://exemplo.com%2f@evil.org",
            "",
        ] {
            assert!(analisar_url(u).is_err(), "{u:?}");
        }
        assert_eq!(
            analisar_url("hTTps://Exemplo.COM:8080/Caminho?Q=1")
                .unwrap()
                .url,
            "https://exemplo.com:8080/Caminho?Q=1"
        );
    }

    #[test]
    fn localhost_ips_privados_e_numeros_disfarcados_so_com_o_dono_listando() {
        let c = cfg(&["exemplo.com"]);
        for u in [
            "http://localhost:3000",
            "http://app.localhost",
            "http://127.0.0.1",
            "http://10.0.0.5/admin",
            "http://192.168.0.1",
            "http://172.16.4.4",
            "http://169.254.169.254/latest/meta-data",
            "http://100.64.0.1",
            "http://0.0.0.0",
            "http://[::1]/",
            "http://[fd00::1]/",
            "http://[fe80::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://impressora.local",
            "http://roteador.lan",
        ] {
            assert!(
                matches!(c.autoriza(&alvo(u)), Err(Recusa::RedeLocal(_))),
                "{u}"
            );
        }
        // Disfarces numéricos nem chegam à decisão.
        for u in [
            "http://2130706433",
            "http://0x7f.0.0.1",
            "http://127.1",
            "http://0177.0.0.1.",
            "http://0x7f000001",
        ] {
            assert!(
                analisar_url(u).is_err() || e_rede_local(&analisar_url(u).unwrap().host),
                "{u}"
            );
        }
        assert!(
            analisar_url("http://2130706433").is_err() && analisar_url("http://127.1").is_err()
        );
        // IP público sem estar na lista também é recusado, mas como "fora da lista".
        assert!(matches!(
            c.autoriza(&alvo("http://8.8.8.8")),
            Err(Recusa::ForaDaLista(_))
        ));
        // O dono listou: vale, e só aquele endereço.
        let dono = cfg(&["localhost", "192.168.0.10"]);
        assert_eq!(dono.autoriza(&alvo("http://localhost:8080/x")), Ok(()));
        assert_eq!(dono.autoriza(&alvo("http://app.localhost")), Ok(()));
        assert_eq!(dono.autoriza(&alvo("http://192.168.0.10/x")), Ok(()));
        assert!(dono.autoriza(&alvo("http://192.168.0.11")).is_err());
        assert!(dono.autoriza(&alvo("http://127.0.0.1")).is_err());
        // IP listado não vale para "subdomínio" de número.
        assert!(!cfg(&["10.0.0.5"]).na_lista("1.10.0.0.5"));
    }

    #[test]
    fn a_normalizacao_do_dominio_da_lista() {
        assert_eq!(
            normalizar_dominio("  Exemplo.COM "),
            Some("exemplo.com".into())
        );
        assert_eq!(
            normalizar_dominio("https://www.Exemplo.com:8443/caminho?x=1"),
            Some("www.exemplo.com".into())
        );
        assert_eq!(
            normalizar_dominio("*.exemplo.com"),
            Some("exemplo.com".into())
        );
        assert_eq!(
            normalizar_dominio("http://docs.exemplo.com"),
            Some("docs.exemplo.com".into())
        );
        assert_eq!(
            normalizar_dominio("localhost:3000"),
            Some("localhost".into())
        );
        assert_eq!(
            normalizar_dominio("192.168.0.10"),
            Some("192.168.0.10".into())
        );
        for ruim in [
            "",
            "  ",
            "com",
            "file:///x",
            "javascript:alert(1)",
            "data:text/html,x",
            "https://a@b.com",
            "ex emplo.com",
            "-x.com",
            "a..com",
            "http://2130706433",
            &"a".repeat(300),
        ] {
            assert_eq!(normalizar_dominio(ruim), None, "{ruim:?}");
        }
    }

    #[test]
    fn a_lista_descarta_invalidos_repetidos_e_o_excesso() {
        let mut l: Vec<String> = vec![
            "Exemplo.com".into(),
            "https://exemplo.com/x".into(),
            "".into(),
            "com".into(),
            "file:///x".into(),
        ];
        l.extend((0..80).map(|i| format!("site{i}.com")));
        let f = filtrar_dominios(&l);
        assert_eq!(f.len(), MAX_DOMINIOS);
        assert_eq!(f[0], "exemplo.com");
        assert_eq!(f.iter().filter(|d| *d == "exemplo.com").count(), 1);
    }

    #[test]
    fn todos_sites_comeca_desligado_e_o_arquivo_antigo_carrega() {
        assert!(!Config::default().todos_sites);
        let dir = std::env::temp_dir().join(format!("lumen-web-todos-{}", std::process::id()));
        let p = dir.join("navegacao-web.json");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&p, br#"{"ligado":true,"dominios":["exemplo.com"]}"#).unwrap();
        let c = carregar_de(&p);
        assert!(!c.todos_sites);
        assert_eq!(c.dominios, vec!["exemplo.com".to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn com_todos_sites_qualquer_site_publico_passa_e_a_lista_vira_opcional() {
        let mut c = cfg(&[]);
        c.todos_sites = true;
        for u in [
            "https://qualquer-site.org/x",
            "http://Outro.Exemplo.com:8080/",
            "https://8.8.8.8/",
        ] {
            assert_eq!(c.autoriza(&alvo(u)), Ok(()), "{u}");
        }
        // A chave geral continua mandando.
        c.ligado = false;
        assert_eq!(
            c.autoriza(&alvo("https://qualquer-site.org")),
            Err(Recusa::Desligado)
        );
    }

    #[test]
    fn com_todos_sites_rede_local_continua_recusada_e_so_o_dono_libera() {
        let mut c = cfg(&["exemplo.com"]);
        c.todos_sites = true;
        for u in [
            "http://localhost:3000",
            "http://127.0.0.1",
            "http://10.0.0.5",
            "http://192.168.0.1",
            "http://169.254.169.254/",
            "http://[::1]/",
            "http://impressora.local",
        ] {
            assert!(
                matches!(c.autoriza(&alvo(u)), Err(Recusa::RedeLocal(_))),
                "{u}"
            );
        }
        // Sem "Todos os sites", o mesmo site público fica fora da lista.
        assert!(matches!(
            cfg(&["exemplo.com"]).autoriza(&alvo("https://qualquer-site.org")),
            Err(Recusa::ForaDaLista(_))
        ));
        // O dono listou o endereço da rede local: vale, como antes.
        let mut dono = cfg(&["192.168.0.10"]);
        dono.todos_sites = true;
        assert_eq!(dono.autoriza(&alvo("http://192.168.0.10/x")), Ok(()));
    }

    #[test]
    fn com_todos_sites_esquema_que_nao_e_http_continua_recusado() {
        for u in [
            "file:///C:/Users/x/segredo.txt",
            "javascript:alert(1)",
            "data:text/html,x",
            "ftp://qualquer-site.org/",
        ] {
            assert!(analisar_url(u).is_err(), "{u}");
        }
    }

    #[test]
    fn sem_todos_sites_a_decisao_de_antes_nao_muda() {
        let c = cfg(&["exemplo.com"]);
        assert!(!c.todos_sites);
        assert!(matches!(
            c.autoriza(&alvo("https://outro.org")),
            Err(Recusa::ForaDaLista(_))
        ));
        assert_eq!(c.autoriza(&alvo("https://www.exemplo.com")), Ok(()));
    }

    /// O navegador: padrão a janela própria, um arquivo antigo carrega como antes, e um valor que o Lumen não
    /// conhece cai na janela própria sem derrubar a chave nem a lista.
    #[test]
    fn o_navegador_padrao_e_a_janela_propria_e_o_arquivo_antigo_carrega() {
        let dir = std::env::temp_dir().join(format!("lumen-nav-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("navegacao-web.json");
        std::fs::write(
            &p,
            br#"{"ligado":true,"dominios":["exemplo.com"],"todosSites":false}"#,
        )
        .unwrap();
        let antigo = carregar_de(&p);
        assert_eq!(antigo.navegador, Navegador::JanelaPropria);
        assert!(antigo.ligado);
        assert_eq!(antigo.dominios, vec!["exemplo.com".to_string()]);
        std::fs::write(&p, br#"{"ligado":true,"navegador":"edge"}"#).unwrap();
        assert_eq!(carregar_de(&p).navegador, Navegador::Edge);
        std::fs::write(&p, br#"{"ligado":true,"navegador":"opera"}"#).unwrap();
        let outro = carregar_de(&p);
        assert_eq!(outro.navegador, Navegador::JanelaPropria);
        assert!(outro.ligado);
        assert_eq!(Navegador::default(), Navegador::JanelaPropria);
        assert_eq!(Navegador::de_texto("chrome"), Some(Navegador::Chrome));
        assert_eq!(Navegador::de_texto("firefox"), Some(Navegador::Firefox));
        // Um valor desconhecido não vira navegador: cai na janela própria, como antes.
        assert_eq!(Navegador::de_texto("opera"), None);
        assert_eq!(
            serde_json::from_str::<Navegador>("\"opera\"").unwrap(),
            Navegador::JanelaPropria
        );
        assert_eq!(
            serde_json::from_str::<Navegador>("\"firefox\"").unwrap(),
            Navegador::Firefox
        );
        assert_eq!(
            serde_json::to_string(&Navegador::JanelaPropria).unwrap(),
            "\"janela_propria\""
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn grava_e_le_de_volta_revalidando() {
        let dir = std::env::temp_dir().join(format!("lumen-web-{}", std::process::id()));
        let p = dir.join("navegacao-web.json");
        salvar_em(
            &p,
            &Config {
                ligado: true,
                dominios: vec!["exemplo.com".into()],
                todos_sites: true,
                ..Config::default()
            },
        )
        .unwrap();
        assert_eq!(
            carregar_de(&p),
            Config {
                ligado: true,
                dominios: vec!["exemplo.com".into()],
                todos_sites: true,
                ..Config::default()
            }
        );
        std::fs::write(
            &p,
            br#"{"ligado":true,"dominios":["com","Outro.org","file:///x"]}"#,
        )
        .unwrap();
        assert_eq!(carregar_de(&p).dominios, vec!["outro.org".to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn o_atalho_da_web_comeca_desligado_e_o_arquivo_antigo_carrega() {
        let padrao = Config::default();
        assert!(padrao.atalho_web.is_empty(), "sem atalho: desligado");
        assert_eq!(padrao.modo_web, ModoAgente::Segurar);
        let dir = std::env::temp_dir().join(format!("lumen-web-atalho-{}", std::process::id()));
        let p = dir.join("navegacao-web.json");
        std::fs::create_dir_all(&dir).unwrap();
        // Um arquivo de antes do atalho carrega como antes, com a web desligada e segurar para falar.
        std::fs::write(&p, br#"{"ligado":true,"dominios":["exemplo.com"]}"#).unwrap();
        let c = carregar_de(&p);
        assert!(c.ligado && c.atalho_web.is_empty());
        assert_eq!(c.modo_web, ModoAgente::Segurar);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn o_atalho_da_web_tem_a_validacao_da_tecla_do_pc() {
        let dir = std::env::temp_dir().join(format!("lumen-web-atalho-v-{}", std::process::id()));
        let p = dir.join("navegacao-web.json");
        std::fs::create_dir_all(&dir).unwrap();
        // Customizado e o modo alternar voltam como estão.
        std::fs::write(
            &p,
            br#"{"ligado":true,"atalhoWeb":["AltRight","F9"],"modoWeb":"alternar"}"#,
        )
        .unwrap();
        let c = carregar_de(&p);
        assert_eq!(c.atalho_web, vec!["AltRight".to_string(), "F9".into()]);
        assert_eq!(c.modo_web, ModoAgente::Alternar);
        // Tecla desconhecida, combinação grande demais ou repetida: a inválida desliga, a repetida conta uma vez.
        for ruim in [
            r#"{"ligado":true,"atalhoWeb":["Hyper"]}"#,
            r#"{"ligado":true,"atalhoWeb":["KeyA","KeyB","KeyC","KeyD","KeyE"]}"#,
        ] {
            std::fs::write(&p, ruim.as_bytes()).unwrap();
            assert!(carregar_de(&p).atalho_web.is_empty(), "{ruim}");
        }
        std::fs::write(&p, br#"{"ligado":true,"atalhoWeb":["KeyF","KeyF"]}"#).unwrap();
        assert_eq!(carregar_de(&p).atalho_web, vec!["KeyF".to_string()]);
        // Modo desconhecido cai em segurar sem travar o arquivo.
        std::fs::write(&p, br#"{"ligado":true,"modoWeb":"talvez"}"#).unwrap();
        assert_eq!(carregar_de(&p).modo_web, ModoAgente::Segurar);
        assert!(atalho_web_valido(&[]).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bloqueios_e_ignorar_do_radar_normalizam_deduplicam_e_limitam() {
        let mut brutos = vec![
            "https://Rastreio.Exemplo.test:8443/x".to_string(),
            "rastreio.exemplo.test".to_string(),
            "com".to_string(),
            "".to_string(),
        ];
        brutos.extend((0..250).map(|i| format!("bloq{i}.exemplo.test")));
        let bloqueios = filtrar_bloqueios(&brutos);
        assert_eq!(bloqueios.len(), MAX_BLOQUEIOS);
        assert_eq!(bloqueios[0], "rastreio.exemplo.test");
        assert_eq!(
            bloqueios
                .iter()
                .filter(|b| *b == "rastreio.exemplo.test")
                .count(),
            1
        );

        let longo = "x".repeat(200);
        let mut ignorar_bruto = vec![
            "  Banner: frete grátis  ".to_string(),
            "Banner: frete grátis".to_string(),
            "   ".to_string(),
            longo,
        ];
        ignorar_bruto.extend((0..80).map(|i| format!("rodape {i}")));
        let ignorar = filtrar_radar_ignorar(&ignorar_bruto);
        assert_eq!(ignorar.len(), MAX_IGNORAR_RADAR);
        assert_eq!(ignorar[0], "Banner: frete grátis");
        assert_eq!(ignorar[1].chars().count(), MAX_TEXTO_IGNORAR_RADAR);
    }
}
