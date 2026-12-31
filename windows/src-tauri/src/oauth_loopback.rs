// Utilitários compartilhados de OAuth 2.0 PKCE (RFC 7636) e servidor de retorno loopback
// (RFC 8252) para os provedores desktop do Lumen (Google, Microsoft e ChatGPT).

use std::collections::HashMap;
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use reqwest::Url;
use ring::digest::{self, SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use subtle::ConstantTimeEq;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::{timeout_at, Instant};

pub const MAX_HTTP_REQUEST: usize = 16 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(5);

/// Gera `len_bytes` aleatórios criptograficamente seguros codificados em Base64URL sem padding.
pub fn random_base64url(len_bytes: usize) -> Result<String, String> {
    let mut buf = vec![0u8; len_bytes];
    SystemRandom::new()
        .fill(&mut buf)
        .map_err(|_| "Não foi possível gerar entropy segura para o login.".to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(&buf))
}

/// Calcula o `code_challenge` PKCE S256 (RFC 7636): `BASE64URL(SHA256(ASCII(verifier)))`.
pub fn pkce_challenge(verifier: &str) -> String {
    let hash = digest::digest(&SHA256, verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(hash.as_ref())
}

/// Comparação em tempo constante para o parâmetro `state` do OAuth.
pub fn constant_time_eq(left: &str, right: &str) -> bool {
    left.len() == right.len() && bool::from(left.as_bytes().ct_eq(right.as_bytes()))
}

/// Abre um `TcpListener` em `127.0.0.1:0` e devolve o listener e a porta atribuída.
pub async fn bind_loopback() -> Result<(TcpListener, u16), std::io::Error> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let port = listener.local_addr()?.port();
    Ok((listener, port))
}

/// Parâmetros de query extraídos do alvo de retorno, preservando ocorrências múltiplas.
pub struct QueryParams {
    values: HashMap<String, Vec<String>>,
}

impl QueryParams {
    /// Devolve o valor do parâmetro apenas se ele aparecer exatamente uma vez na query.
    pub fn one(&self, name: &str) -> Option<&str> {
        self.values
            .get(name)
            .and_then(|v| (v.len() == 1).then(|| v[0].as_str()))
    }

    /// Indica se o parâmetro apareceu mais de uma vez na query.
    pub fn has_duplicate(&self, name: &str) -> bool {
        self.values.get(name).is_some_and(|v| v.len() > 1)
    }

    /// Verifica em tempo constante se o parâmetro único `state` coincide com `expected_state`.
    pub fn state_matches(&self, expected_state: &str) -> bool {
        self.one("state")
            .is_some_and(|got| constant_time_eq(got, expected_state))
    }
}

/// Alvo HTTP analisado com caminho e parâmetros de query.
pub struct CallbackTarget {
    pub path: String,
    pub params: QueryParams,
}

/// Analisa um alvo de requisição relativa (`/caminho?a=1&b=2`), rejeitando alvos que não comecem
/// com `/` ou que sejam protocol-relative (`//`).
pub fn parse_target(target: &str) -> Option<CallbackTarget> {
    if !target.starts_with('/') || target.starts_with("//") {
        return None;
    }
    let url = Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    let mut values = HashMap::<String, Vec<String>>::new();
    for (key, value) in url.query_pairs() {
        values
            .entry(key.into_owned())
            .or_default()
            .push(value.into_owned());
    }
    Some(CallbackTarget {
        path: url.path().to_string(),
        params: QueryParams { values },
    })
}

/// Lê a linha de requisição HTTP/1.1 `GET` com limite de 16 KiB, timeout por leitura limitado ao
/// prazo total, UTF-8 estrito e rejeição de alvos protocol-relative (`//`).
pub async fn read_http_request_target(stream: &mut TcpStream, deadline: Instant) -> Option<String> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    loop {
        let read_deadline = (Instant::now() + READ_TIMEOUT).min(deadline);
        let n = timeout_at(read_deadline, stream.read(&mut chunk))
            .await
            .ok()?
            .ok()?;
        if n == 0 || buf.len() + n > MAX_HTTP_REQUEST {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let text = std::str::from_utf8(&buf).ok()?;
    let first_line = text.split("\r\n").next()?;
    let mut parts = first_line.split_ascii_whitespace();
    if parts.next()? != "GET" {
        return None;
    }
    let target = parts.next()?;
    if !target.starts_with('/') || target.starts_with("//") {
        return None;
    }
    Some(target.to_string())
}

/// Escapa caracteres especiais HTML em texto dinâmico.
pub fn html_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// Monta a resposta HTTP/1.1 HTML completa com cabeçalhos de segurança e escape de texto.
pub fn render_http_html(
    status: &str,
    title: &str,
    message: &str,
    replace_state_path: Option<&str>,
) -> String {
    let escaped_title = html_escape(title);
    let escaped_message = html_escape(message);
    let script = match replace_state_path {
        Some(path) => {
            let safe_path = path
                .replace('\\', "\\\\")
                .replace('\'', "\\'")
                .replace('<', "\\u003c");
            format!("<script>history.replaceState(null,'','{safe_path}')</script>")
        }
        None => String::new(),
    };
    let body = format!(
        "<!DOCTYPE html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><meta name=\"referrer\" content=\"no-referrer\"><title>{escaped_title}</title><style>body{{font-family:system-ui,sans-serif;background:#111214;color:#F3F4F6;display:grid;place-items:center;min-height:100vh;margin:0}}main{{max-width:440px;padding:28px;border:1px solid #2A2C32;border-radius:14px;background:#181A1F;text-align:center}}h1{{font-size:18px;margin:0 0 10px}}p{{font-size:14px;color:#A1A1AA;line-height:1.5;margin:0}}</style></head><body><main><h1>Lumen</h1><p>{escaped_message}</p></main>{script}</body></html>"
    );
    format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

/// Escreve a resposta HTTP/1.1 HTML segura no stream e encerra a escrita.
pub async fn write_http_html(
    stream: &mut TcpStream,
    status: &str,
    title: &str,
    message: &str,
    replace_state_path: Option<&str>,
) {
    let reply = render_http_html(status, title, message, replace_state_path);
    let _ = stream.write_all(reply.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// Configuração do loop de aceitação do servidor loopback OAuth.
pub struct LoopbackConfig<'a> {
    pub deadline: Instant,
    pub timeout_error: &'a str,
    pub accept_error: &'a str,
    pub html_title: &'a str,
    pub bad_request_message: &'a str,
    pub replace_state_path: Option<&'a str>,
}

/// Decisão do provedor para uma requisição HTTP recebida no servidor loopback.
pub enum CallbackAction<T> {
    Continue {
        status: &'static str,
        message: &'static str,
    },
    FinishOk {
        status: &'static str,
        message: &'static str,
        value: T,
    },
    FinishErr {
        status: &'static str,
        message: &'static str,
        error: String,
    },
}

/// Aguarda o retorno OAuth em `listener`, rejeitando conexões fora de loopback, aplicando prazo
/// total, leitura HTTP endurecida e respostas HTML escapadas com cabeçalhos de segurança.
pub async fn wait_for_callback<T, F>(
    listener: TcpListener,
    config: LoopbackConfig<'_>,
    mut handle: F,
) -> Result<T, String>
where
    F: FnMut(&str) -> CallbackAction<T>,
{
    loop {
        let (mut stream, peer) = timeout_at(config.deadline, listener.accept())
            .await
            .map_err(|_| config.timeout_error.to_string())?
            .map_err(|_| config.accept_error.to_string())?;
        if !peer.ip().is_loopback() {
            continue;
        }
        let Some(target) = read_http_request_target(&mut stream, config.deadline).await else {
            write_http_html(
                &mut stream,
                "400 Bad Request",
                config.html_title,
                config.bad_request_message,
                None,
            )
            .await;
            continue;
        };
        match handle(&target) {
            CallbackAction::Continue { status, message } => {
                write_http_html(&mut stream, status, config.html_title, message, None).await;
            }
            CallbackAction::FinishOk {
                status,
                message,
                value,
            } => {
                let replace = status
                    .starts_with("200")
                    .then_some(config.replace_state_path)
                    .flatten();
                write_http_html(&mut stream, status, config.html_title, message, replace).await;
                return Ok(value);
            }
            CallbackAction::FinishErr {
                status,
                message,
                error,
            } => {
                let replace = status
                    .starts_with("200")
                    .then_some(config.replace_state_path)
                    .flatten();
                write_http_html(&mut stream, status, config.html_title, message, replace).await;
                return Err(error);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_s256_matches_rfc7636_vector() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn random_base64url_generates_expected_lengths_and_alphabet() {
        for (bytes, expected_len) in [(24, 32), (32, 43), (48, 64)] {
            let token = random_base64url(bytes).unwrap();
            assert_eq!(token.len(), expected_len);
            assert!(token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
        }
    }

    #[test]
    fn constant_time_eq_checks_exact_match() {
        assert!(constant_time_eq("abc-123", "abc-123"));
        assert!(!constant_time_eq("abc-123", "abc-124"));
        assert!(!constant_time_eq("abc-123", "abc-1234"));
        assert!(!constant_time_eq("", "a"));
    }

    #[test]
    fn parse_target_rejects_protocol_relative_and_detects_duplicates() {
        assert!(parse_target("//evil.example/callback?code=1").is_none());
        assert!(parse_target("http://evil.example/callback").is_none());

        let parsed = parse_target("/auth/callback?code=a&code=b&state=ok").unwrap();
        assert_eq!(parsed.path, "/auth/callback");
        assert!(parsed.params.state_matches("ok"));
        assert!(!parsed.params.state_matches("wrong"));
        assert!(parsed.params.has_duplicate("code"));
        assert_eq!(parsed.params.one("code"), None);
        assert!(!parsed.params.has_duplicate("state"));
        assert_eq!(parsed.params.one("state"), Some("ok"));
    }

    #[test]
    fn html_escape_escapes_special_characters() {
        assert_eq!(
            html_escape(r#"<script>alert("x" & 'y')</script>"#),
            "&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;"
        );
    }

    #[test]
    fn render_http_html_escapes_dynamic_text_and_sets_security_headers() {
        let resp = render_http_html(
            "200 OK",
            "Lumen <test>",
            "Olá <script>&\"'</script>",
            Some("/auth/callback"),
        );
        assert!(resp.starts_with("HTTP/1.1 200 OK\r\n"));
        assert!(resp.contains("Content-Type: text/html; charset=utf-8\r\n"));
        assert!(resp.contains("Cache-Control: no-store\r\n"));
        assert!(resp.contains("Referrer-Policy: no-referrer\r\n"));
        assert!(resp.contains("X-Content-Type-Options: nosniff\r\n"));
        assert!(resp.contains("Connection: close\r\n"));

        let (headers, body) = resp.split_once("\r\n\r\n").unwrap();
        let expected_len = format!("Content-Length: {}", body.len());
        assert!(headers.contains(&expected_len));
        assert!(body.contains("<title>Lumen &lt;test&gt;</title>"));
        assert!(body.contains("Olá &lt;script&gt;&amp;&quot;&#39;&lt;/script&gt;"));
        assert!(body.contains("<script>history.replaceState(null,'','/auth/callback')</script>"));

        let without_script = render_http_html("400 Bad Request", "Lumen", "Erro", None);
        assert!(!without_script.contains("history.replaceState"));
    }

    async fn send_raw_and_read_target(raw: &'static [u8]) -> Option<String> {
        let (listener, port) = bind_loopback().await.unwrap();
        let client = tokio::spawn(async move {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let _ = stream.write_all(raw).await;
            let _ = stream.shutdown().await;
        });
        let (mut server_stream, _) = listener.accept().await.unwrap();
        let res =
            read_http_request_target(&mut server_stream, Instant::now() + Duration::from_secs(5))
                .await;
        let _ = client.await;
        res
    }

    #[tokio::test]
    async fn read_http_request_target_accepts_valid_get() {
        let target = send_raw_and_read_target(
            b"GET /oauth2callback?code=123&state=abc HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .await;
        assert_eq!(
            target.as_deref(),
            Some("/oauth2callback?code=123&state=abc")
        );
    }

    #[tokio::test]
    async fn read_http_request_target_rejects_protocol_relative_target() {
        let target = send_raw_and_read_target(
            b"GET //evil.example/oauth2callback?code=123 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .await;
        assert!(target.is_none());
    }

    #[tokio::test]
    async fn read_http_request_target_rejects_invalid_utf8() {
        let target = send_raw_and_read_target(
            b"GET /oauth2callback?x=\xFF\xFE HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .await;
        assert!(target.is_none());
    }

    #[tokio::test]
    async fn read_http_request_target_enforces_16kib_limit() {
        let (listener, port) = bind_loopback().await.unwrap();
        let client = tokio::spawn(async move {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let mut oversized = b"GET /cb?pad=".to_vec();
            oversized.extend(std::iter::repeat_n(b'a', MAX_HTTP_REQUEST + 64));
            oversized.extend_from_slice(b" HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
            let _ = stream.write_all(&oversized).await;
            let _ = stream.shutdown().await;
        });
        let (mut server_stream, _) = listener.accept().await.unwrap();
        let res =
            read_http_request_target(&mut server_stream, Instant::now() + Duration::from_secs(5))
                .await;
        let _ = client.await;
        assert!(res.is_none());
    }

    #[tokio::test]
    async fn wait_for_callback_ignores_404_and_returns_valid_code() {
        let (listener, port) = bind_loopback().await.unwrap();
        let client = tokio::spawn(async move {
            let http = reqwest::Client::builder().no_proxy().build().unwrap();
            let r1 = http
                .get(format!("http://127.0.0.1:{port}/favicon.ico"))
                .send()
                .await
                .unwrap();
            assert_eq!(r1.status().as_u16(), 404);
            assert_eq!(
                r1.headers()
                    .get("referrer-policy")
                    .and_then(|v| v.to_str().ok()),
                Some("no-referrer")
            );
            assert_eq!(
                r1.headers()
                    .get("x-content-type-options")
                    .and_then(|v| v.to_str().ok()),
                Some("nosniff")
            );

            let r2 = http
                .get(format!("http://127.0.0.1:{port}/cb?code=ok-code&state=s1"))
                .send()
                .await
                .unwrap();
            assert_eq!(r2.status().as_u16(), 200);
            let body = r2.text().await.unwrap();
            assert!(body.contains("history.replaceState(null,'','/cb')"));
        });

        let code = wait_for_callback(
            listener,
            LoopbackConfig {
                deadline: Instant::now() + Duration::from_secs(5),
                timeout_error: "timeout",
                accept_error: "accept",
                html_title: "Lumen",
                bad_request_message: "bad",
                replace_state_path: Some("/cb"),
            },
            |target| {
                let Some(parsed) = parse_target(target) else {
                    return CallbackAction::Continue {
                        status: "400 Bad Request",
                        message: "bad",
                    };
                };
                if parsed.path != "/cb" {
                    return CallbackAction::Continue {
                        status: "404 Not Found",
                        message: "not found",
                    };
                }
                if !parsed.params.state_matches("s1") {
                    return CallbackAction::FinishErr {
                        status: "400 Bad Request",
                        message: "bad state",
                        error: "bad state".into(),
                    };
                }
                CallbackAction::FinishOk {
                    status: "200 OK",
                    message: "ok",
                    value: parsed.params.one("code").unwrap().to_string(),
                }
            },
        )
        .await
        .unwrap();

        client.await.unwrap();
        assert_eq!(code, "ok-code");
    }
}
