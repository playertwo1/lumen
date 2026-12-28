// Network helpers shared by the chat providers: address checks, bounded reads
// and HTTP clients.
//
// Every answer a server sends is read with a ceiling, so a misbehaving or
// hostile server (a local model address can point anywhere) cannot make the
// app hold an unbounded amount of memory.

use std::net::{IpAddr, Ipv4Addr};
use std::time::Duration;

use reqwest::Url;

use crate::i18n::{t, tf};

/// Ceiling for a JSON answer: a chat reply or a model list.
pub const MAX_BODY: usize = 8 * 1024 * 1024;
/// Ceiling for an error body: only its message is shown.
pub const MAX_ERROR_BODY: usize = 64 * 1024;

/// True for an address that is this machine: `localhost`, 127.0.0.0/8, ::1,
/// and the unspecified addresses (0.0.0.0, ::), which connect to this machine.
pub fn is_loopback_host(host: &str) -> bool {
    let host = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") {
        return true;
    }
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => ip.is_loopback() || ip.is_unspecified(),
        Ok(IpAddr::V6(ip)) => {
            ip.is_loopback()
                || ip.is_unspecified()
                || ip.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())
        }
        Err(_) => false,
    }
}

pub fn is_loopback_url(url: &Url) -> bool {
    url.host_str().is_some_and(is_loopback_host)
}

fn ipv4_embutido_v6(hi: u16, lo: u16) -> Ipv4Addr {
    Ipv4Addr::from(((hi as u32) << 16) | (lo as u32))
}

/// Verdadeiro para IPs privados, loopback, link-local, não especificados, CGNAT,
/// broadcast ou multicast — recusados em pedidos externos (proteção contra SSRF).
pub fn is_private_or_special_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                // CGNAT 100.64.0.0/10 (RFC 6598) e benchmarking 198.18.0.0/15
                || (a == 100 && (64..=127).contains(&b))
                || (a == 198 && (b == 18 || b == 19))
                // 0.0.0.0/8 ("esta rede") e reservado >= 240.0.0.0/4
                || a == 0
                || a >= 240
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_private_or_special_ip(IpAddr::V4(v4));
            }
            if v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() {
                return true;
            }
            let s = v6.segments();
            // NAT64 local-use (64:ff9b:1::/48) sempre bloqueado.
            if s[0] == 0x0064 && s[1] == 0xff9b && s[2] == 0x0001 {
                return true;
            }
            // NAT64 bem-conhecido (64:ff9b::/96): avalia o IPv4 embutido para manter DNS64 público funcional.
            if s[0] == 0x0064 && s[1] == 0xff9b && s[2..6] == [0, 0, 0, 0] {
                return is_private_or_special_ip(IpAddr::V4(ipv4_embutido_v6(s[6], s[7])));
            }
            // IPv4-compatível (::/96) e IPv4-traduzido (::ffff:0:0:0/96): avalia o IPv4 embutido.
            if s[..6] == [0, 0, 0, 0, 0, 0] || s[..6] == [0, 0, 0, 0, 0xffff, 0] {
                return is_private_or_special_ip(IpAddr::V4(ipv4_embutido_v6(s[6], s[7])));
            }
            // 6to4 (2002::/16): avalia o IPv4 embutido nos segmentos 1 e 2.
            if s[0] == 0x2002 {
                return is_private_or_special_ip(IpAddr::V4(ipv4_embutido_v6(s[1], s[2])));
            }
            // Unique Local Address (fc00::/7)
            (s[0] & 0xfe00) == 0xfc00
                // Link-Local (fe80::/10)
                || (s[0] & 0xffc0) == 0xfe80
                // Documentação (2001:db8::/32)
                || (s[0] == 0x2001 && s[1] == 0x0db8)
        }
    }
}

/// Valida uma URL externa para descadastro (RFC 8058 ou abertura no navegador):
/// aceita somente `https://`, sem credenciais embutidas e fora de loopback/rede local/IP privado.
pub fn validate_external_https_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Endereço de descadastro vazio.".into());
    }
    let url = Url::parse(trimmed).map_err(|_| "Endereço de descadastro inválido.".to_string())?;
    if url.scheme() != "https" {
        return Err("O descadastro externo aceita apenas endereços https://.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Endereço de descadastro com credenciais embutidas foi recusado.".into());
    }
    let host = url
        .host_str()
        .filter(|h| !h.is_empty())
        .ok_or_else(|| "Endereço de descadastro sem host válido.".to_string())?;
    if is_loopback_host(host) {
        return Err("Endereço local (loopback) foi recusado por segurança.".into());
    }
    let clean_host = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if clean_host.is_empty()
        || !clean_host.contains('.') && clean_host.parse::<IpAddr>().is_err()
        || clean_host.ends_with(".local")
        || clean_host.ends_with(".internal")
        || clean_host.ends_with(".lan")
        || clean_host.ends_with(".home.arpa")
    {
        return Err("Endereço de rede interna foi recusado por segurança.".into());
    }
    if let Ok(ip) = clean_host.parse::<IpAddr>() {
        if is_private_or_special_ip(ip) {
            return Err("Endereço IP privado ou reservado foi recusado por segurança.".into());
        }
    }
    Ok(url)
}

/// The address of a model server as the user typed or pasted it, cleaned up:
/// a missing scheme becomes `http://`, trailing slashes and the documentation
/// sub-paths people paste (`/api`, `/v1`) go, and the loopback names become
/// 127.0.0.1 — on Windows `localhost` may resolve to ::1 first while Ollama
/// only listens on IPv4. Only http and https, and no `user:password@`.
pub fn normalise_server_url(raw: &str) -> Result<Url, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err(t("Enter the server address first."));
    }
    let with_scheme = if raw.contains("://") {
        raw.to_string()
    } else {
        format!("http://{raw}")
    };
    let mut url = Url::parse(&with_scheme)
        .map_err(|_| tf("Not a valid address: {address}", &[("address", raw)]))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(t("The address must start with http:// or https://."));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(t("Leave the user name and password out of the address."));
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err(tf("Not a valid address: {address}", &[("address", raw)]));
    }
    if is_loopback_url(&url) {
        let _ = url.set_ip_host(IpAddr::V4(Ipv4Addr::LOCALHOST));
    }
    let mut path = url.path().trim_end_matches('/').to_string();
    for suffix in ["/api", "/v1"] {
        if let Some(rest) = path.strip_suffix(suffix) {
            path = rest.trim_end_matches('/').to_string();
        }
    }
    url.set_path(&path);
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

/// `base` + `tail`, with exactly one slash between them.
pub fn join(base: &Url, tail: &str) -> String {
    format!(
        "{}/{}",
        base.as_str().trim_end_matches('/'),
        tail.trim_start_matches('/')
    )
}

/// The Messages endpoint for an Anthropic-compatible gateway given in
/// COUCOU_ANTHROPIC_BASE_URL. A base URL (`https://gw.example.com`,
/// `…/v1`) gets `/v1/messages` added; a full endpoint is kept. The key goes
/// wherever this points, so it must be https — plain http only to this machine.
pub fn anthropic_endpoint(raw: &str) -> Result<Url, String> {
    const VAR: &str = "COUCOU_ANTHROPIC_BASE_URL";
    let mut url = Url::parse(raw.trim()).map_err(|_| format!("{VAR} is not a valid URL."))?;
    match url.scheme() {
        "https" => {}
        "http" if is_loopback_url(&url) => {}
        "http" => {
            return Err(format!(
                "{VAR} must use https:// (plain http only to this computer)."
            ))
        }
        _ => return Err(format!("{VAR} must start with https://.")),
    }
    if !url.username().is_empty() || url.password().is_some() || url.host_str().is_none() {
        return Err(format!("{VAR} must not carry a user name or password."));
    }
    let path = url.path().trim_end_matches('/').to_string();
    let path = if path.ends_with("/v1/messages") {
        path
    } else if path.ends_with("/v1") {
        format!("{path}/messages")
    } else {
        format!("{path}/v1/messages")
    };
    url.set_path(&path);
    url.set_fragment(None);
    Ok(url)
}

/// A client for `url`: requests to this machine skip any system proxy, which
/// would otherwise see (and usually fail) a loopback address.
pub fn client(url: &Url, timeout: Duration) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10).min(timeout))
        .timeout(timeout);
    if is_loopback_url(url) {
        builder = builder.no_proxy();
    }
    builder.build().map_err(|e| e.to_string())
}

/// The body of `response`, refused past `limit` bytes.
pub async fn read_capped(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>, String> {
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err(t("The server's answer is too large."));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| tf("Network error: {error}", &[("error", &e.to_string())]))?
    {
        if body.len() + chunk.len() > limit {
            return Err(t("The server's answer is too large."));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// The text of an error body, cut down for a message: `error.message`
/// (OpenAI, Anthropic), a bare `error` string (Ollama), or the first characters.
pub fn error_detail(body: &[u8]) -> String {
    let text = String::from_utf8_lossy(body);
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
        if let Some(m) = v.pointer("/error/message").and_then(|m| m.as_str()) {
            return m.to_string();
        }
        if let Some(m) = v.get("error").and_then(|m| m.as_str()) {
            return m.to_string();
        }
        if let Some(m) = v.get("message").and_then(|m| m.as_str()) {
            return m.to_string();
        }
        // Gemini answers some errors as a one-element array.
        if let Some(m) = v.pointer("/0/error/message").and_then(|m| m.as_str()) {
            return m.to_string();
        }
    }
    text.trim().chars().take(200).collect()
}

/// Only the host of an address, for the log: never a path, a query or a key.
pub fn host_for_log(url: &Url) -> String {
    match (url.host_str(), url.port()) {
        (Some(h), Some(p)) => format!("{h}:{p}"),
        (Some(h), None) => h.to_string(),
        _ => "?".into(),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn loopback_hosts_are_recognised_and_others_are_not() {
        for host in [
            "localhost",
            "LOCALHOST",
            "app.localhost",
            "127.0.0.1",
            "127.8.9.1",
            "::1",
            "[::1]",
            "0.0.0.0",
            "[::]",
            "::ffff:127.0.0.1",
        ] {
            assert!(is_loopback_host(host), "{host}");
        }
        for host in [
            "example.com",
            "192.168.1.10",
            "10.0.0.2",
            "localhost.example.com",
            "[2001:db8::1]",
            "128.0.0.1",
            "",
        ] {
            assert!(!is_loopback_host(host), "{host}");
        }
    }

    #[test]
    fn a_pasted_server_address_is_cleaned_up() {
        let n = |s: &str| normalise_server_url(s).map(|u| u.to_string());
        assert_eq!(
            n("  http://localhost:11434/  ").unwrap(),
            "http://127.0.0.1:11434/"
        );
        assert_eq!(
            n("http://localhost:11434/v1").unwrap(),
            "http://127.0.0.1:11434/"
        );
        assert_eq!(
            n("http://127.0.0.1:1234/v1/").unwrap(),
            "http://127.0.0.1:1234/"
        );
        assert_eq!(n("localhost:11434/api").unwrap(), "http://127.0.0.1:11434/");
        assert_eq!(n("0.0.0.0:11434").unwrap(), "http://127.0.0.1:11434/");
        assert_eq!(n("http://[::1]:8000").unwrap(), "http://127.0.0.1:8000/");
        assert_eq!(
            n("https://llm.example.com/proxy/v1?x=1#y").unwrap(),
            "https://llm.example.com/proxy"
        );
        assert_eq!(n("gpu-box.lan:8000").unwrap(), "http://gpu-box.lan:8000/");
    }

    #[test]
    fn a_server_address_that_is_not_http_is_refused() {
        assert!(normalise_server_url("").is_err());
        assert!(normalise_server_url("   ").is_err());
        assert!(normalise_server_url("file:///etc/passwd").is_err());
        assert!(normalise_server_url("javascript://alert(1)").is_err());
        assert!(normalise_server_url("http://user:pw@example.com").is_err());
        assert!(normalise_server_url("http://").is_err());
    }

    #[test]
    fn join_puts_one_slash_between_base_and_path() {
        let base = normalise_server_url("http://127.0.0.1:11434").unwrap();
        assert_eq!(
            join(&base, "/v1/models"),
            "http://127.0.0.1:11434/v1/models"
        );
        let base = Url::parse("https://api.openai.com/v1").unwrap();
        assert_eq!(
            join(&base, "chat/completions"),
            "https://api.openai.com/v1/chat/completions"
        );
    }

    #[test]
    fn the_anthropic_gateway_is_taken_as_a_base_url_and_must_be_https() {
        let e = |s: &str| anthropic_endpoint(s).map(|u| u.to_string());
        assert_eq!(
            e("https://gw.example.com").unwrap(),
            "https://gw.example.com/v1/messages"
        );
        assert_eq!(
            e("https://gw.example.com/").unwrap(),
            "https://gw.example.com/v1/messages"
        );
        assert_eq!(
            e("https://gw.example.com/anthropic").unwrap(),
            "https://gw.example.com/anthropic/v1/messages"
        );
        assert_eq!(
            e("https://gw.example.com/v1").unwrap(),
            "https://gw.example.com/v1/messages"
        );
        assert_eq!(
            e("https://gw.example.com/v1/messages/").unwrap(),
            "https://gw.example.com/v1/messages"
        );
        assert_eq!(
            e(" http://localhost:4000 ").unwrap(),
            "http://localhost:4000/v1/messages"
        );
        assert_eq!(
            e("http://127.0.0.1:4000/v1").unwrap(),
            "http://127.0.0.1:4000/v1/messages"
        );
        assert!(e("http://gw.example.com").is_err());
        assert!(e("ftp://gw.example.com").is_err());
        assert!(e("https://me:secret@gw.example.com").is_err());
        assert!(e("not a url").is_err());
    }

    #[test]
    fn error_details_come_from_the_usual_places() {
        assert_eq!(
            error_detail(br#"{"error":{"message":"bad key"}}"#),
            "bad key"
        );
        assert_eq!(
            error_detail(br#"{"error":"model 'x' not found"}"#),
            "model 'x' not found"
        );
        assert_eq!(error_detail(br#"[{"error":{"message":"quota"}}]"#), "quota");
        assert_eq!(error_detail(b"  plain text  "), "plain text");
        assert_eq!(error_detail("x".repeat(500).as_bytes()).len(), 200);
    }

    #[test]
    fn only_the_host_goes_to_the_log() {
        let url = Url::parse("https://gw.example.com:8443/secret/path?key=abc").unwrap();
        assert_eq!(host_for_log(&url), "gw.example.com:8443");
        let url = Url::parse("https://gw.example.com/v1/messages").unwrap();
        assert_eq!(host_for_log(&url), "gw.example.com");
    }

    /// One-shot HTTP server on a free port answering the next request with `body`.
    pub(crate) fn serve_once(status: &str, headers: &str, body: Vec<u8>) -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let head = format!("HTTP/1.1 {status}\r\n{headers}Connection: close\r\n\r\n");
        std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            let mut buf = [0u8; 8192];
            let _ = conn.read(&mut buf);
            let _ = conn.write_all(head.as_bytes());
            let _ = conn.write_all(&body);
        });
        url
    }

    fn block_on<T>(f: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    #[test]
    fn a_body_past_the_ceiling_is_refused_with_or_without_a_length() {
        let get = |url: String| async move {
            let url = Url::parse(&url).unwrap();
            let response = client(&url, Duration::from_secs(5))
                .unwrap()
                .get(url)
                .send()
                .await
                .unwrap();
            read_capped(response, 1000).await
        };
        // Declared length too large.
        let url = serve_once("200 OK", "Content-Length: 5000\r\n", vec![b'x'; 5000]);
        assert!(block_on(get(url)).is_err());
        // No length (read to the end of the connection): stopped while reading.
        let url = serve_once("200 OK", "", vec![b'x'; 5000]);
        assert!(block_on(get(url)).is_err());
        // Under the ceiling: read whole.
        let url = serve_once("200 OK", "Content-Length: 3\r\n", b"abc".to_vec());
        assert_eq!(block_on(get(url)).unwrap(), b"abc");
    }

    #[test]
    fn external_https_url_rejects_ssrf_and_non_https_targets() {
        assert!(validate_external_https_url("https://news.example.com/unsub?id=42").is_ok());
        assert!(validate_external_https_url("https://93.184.216.34/unsub").is_ok());

        for bad in [
            "",
            "http://news.example.com/unsub",
            "mailto:unsub@example.com",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "https://user:pass@news.example.com/unsub",
            "https://user@news.example.com/unsub",
            "https://localhost/unsub",
            "https://sub.localhost/unsub",
            "https://127.0.0.1/unsub",
            "https://127.0.0.1:8443/unsub",
            "https://0.0.0.0/unsub",
            "https://[::1]/unsub",
            "https://[::]/unsub",
            "https://[::ffff:127.0.0.1]/unsub",
            "https://[::ffff:10.0.0.1]/unsub",
            "https://10.0.0.5/unsub",
            "https://172.16.0.1/unsub",
            "https://192.168.1.1/unsub",
            "https://169.254.169.254/latest/meta-data/",
            "https://100.64.0.1/unsub",
            "https://[fe80::1]/unsub",
            "https://[fc00::1]/unsub",
            "https://[fd12:3456::1]/unsub",
            "https://printer.local/unsub",
            "https://metadata.internal/unsub",
            "https://intranet/unsub",
        ] {
            assert!(
                validate_external_https_url(bad).is_err(),
                "deveria recusar {bad}"
            );
        }
    }

    #[test]
    fn ssrf_trata_prefixos_ipv6_com_ipv4_embutido_e_nat64_local() {
        for privado in [
            "64:ff9b::10.0.0.1",
            "64:ff9b::127.0.0.1",
            "64:ff9b::169.254.169.254",
            "64:ff9b:1::93.184.216.34",
            "64:ff9b:1::1",
            "::127.0.0.1",
            "::10.0.0.5",
            "::ffff:0:127.0.0.1",
            "::ffff:0:192.168.1.1",
            "2002:7f00:0001::1",
            "2002:a9fe:a9fe::1",
        ] {
            let ip: IpAddr = privado.parse().unwrap();
            assert!(is_private_or_special_ip(ip), "deveria bloquear {privado}");
        }

        for publico in [
            "64:ff9b::93.184.216.34",
            "::93.184.216.34",
            "::ffff:0:93.184.216.34",
            "2002:5db8:d822::1",
        ] {
            let ip: IpAddr = publico.parse().unwrap();
            assert!(!is_private_or_special_ip(ip), "deveria permitir {publico}");
        }
    }
}
