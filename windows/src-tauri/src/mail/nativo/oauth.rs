// Login de contas Microsoft (pessoais e corporativas/escolares Microsoft 365) para o e-mail nativo:
// OAuth 2.0 com PKCE, cliente público (sem segredo), retorno num endereço local de uso único.
// O mesmo desenho do login Google (L7.1).
//
// O ID do aplicativo é o do registro que o próprio dono fez no Microsoft Entra (passo a passo na
// spec 2026-12-12-email-nativo-google.md). Tokens só no Credential Manager, por conta.

use std::collections::HashMap;
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use reqwest::Url;
use ring::digest::{self, SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use serde::Deserialize;
use subtle::ConstantTimeEq;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::{timeout_at, Instant};

use crate::net;

pub const AUTHORIZE_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
pub const TOKEN_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
/// Ler, marcar e mover; nunca `Mail.Send`.
pub const ESCOPOS: &str = "offline_access User.Read Mail.ReadWrite";
const TEMPO_LOGIN: Duration = Duration::from_secs(300);
const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_PEDIDO: usize = 16 * 1024;
const MAX_TOKEN: usize = 64 * 1024;

pub struct Pkce {
    pub verifier: String,
    pub challenge: String,
    pub state: String,
}

fn aleatorio(bytes: usize) -> Result<String, String> {
    let mut buf = vec![0u8; bytes];
    SystemRandom::new()
        .fill(&mut buf)
        .map_err(|_| "Não foi possível gerar o código do login.".to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(&buf))
}

pub fn challenge_de(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(digest::digest(&SHA256, verifier.as_bytes()).as_ref())
}

pub fn novo_pkce() -> Result<Pkce, String> {
    let verifier = aleatorio(48)?;
    Ok(Pkce {
        challenge: challenge_de(&verifier),
        verifier,
        state: aleatorio(24)?,
    })
}

/// Só aceita um ID de aplicativo no formato GUID: nada de texto livre na URL do login.
pub fn validar_client_id(raw: &str) -> Result<String, String> {
    let s = raw.trim();
    let partes: Vec<&str> = s.split('-').collect();
    let tamanhos = [8, 4, 4, 4, 12];
    let ok = partes.len() == 5
        && partes
            .iter()
            .zip(tamanhos)
            .all(|(p, n)| p.len() == n && p.chars().all(|c| c.is_ascii_hexdigit()));
    if ok {
        Ok(s.to_ascii_lowercase())
    } else {
        Err("O ID do aplicativo (cliente) tem o formato 00000000-0000-0000-0000-000000000000. Copie de Microsoft Entra → Registros de aplicativo → Visão geral.".into())
    }
}

pub fn url_autorizacao(client_id: &str, redirect: &str, pkce: &Pkce) -> String {
    let mut url = Url::parse(AUTHORIZE_URL).expect("URL fixa");
    url.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("response_type", "code")
        .append_pair("redirect_uri", redirect)
        .append_pair("response_mode", "query")
        .append_pair("scope", ESCOPOS)
        .append_pair("state", &pkce.state)
        .append_pair("code_challenge", &pkce.challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("prompt", "select_account");
    url.into()
}

#[derive(Deserialize, Debug)]
pub struct Tokens {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub expires_in: Option<i64>,
}

/// Abre a porta local, chama `abrir` com a URL do login e espera o retorno. Devolve os tokens.
pub async fn entrar(client_id: &str, abrir: impl FnOnce(&str)) -> Result<Tokens, String> {
    let pkce = novo_pkce()?;
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|_| "Não foi possível abrir o retorno local do login.".to_string())?;
    let porta = listener.local_addr().map_err(|e| e.to_string())?.port();
    // O registro do app tem `http://localhost`; a Microsoft aceita qualquer porta nesse endereço.
    let redirect = format!("http://localhost:{porta}/");
    abrir(&url_autorizacao(client_id, &redirect, &pkce));
    let code = esperar_codigo(listener, &pkce.state, Instant::now() + TEMPO_LOGIN).await?;
    trocar(&[
        ("grant_type", "authorization_code"),
        ("client_id", client_id),
        ("code", &code),
        ("redirect_uri", &redirect),
        ("code_verifier", &pkce.verifier),
        ("scope", ESCOPOS),
    ])
    .await
}

pub async fn renovar(client_id: &str, refresh: &str) -> Result<Tokens, String> {
    trocar(&[
        ("grant_type", "refresh_token"),
        ("client_id", client_id),
        ("refresh_token", refresh),
        ("scope", ESCOPOS),
    ])
    .await
}

async fn trocar(form: &[(&str, &str)]) -> Result<Tokens, String> {
    let url = Url::parse(TOKEN_URL).expect("URL fixa");
    let http = net::client(&url, TIMEOUT)?;
    let resp = http
        .post(url)
        .form(form)
        .send()
        .await
        .map_err(|e| format!("Sem resposta da Microsoft: {e}"))?;
    let status = resp.status();
    let body = net::read_capped(resp, MAX_TOKEN).await?;
    if !status.is_success() {
        let v: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
        let desc = v
            .get("error_description")
            .and_then(|d| d.as_str())
            .unwrap_or("")
            .lines()
            .next()
            .unwrap_or("")
            .to_string();
        let code = v.get("error").and_then(|d| d.as_str()).unwrap_or("erro");
        return Err(format!("A Microsoft recusou o login ({code}). {desc}"));
    }
    let t: Tokens = serde_json::from_slice(&body)
        .map_err(|_| "Resposta de token da Microsoft ilegível.".to_string())?;
    if t.access_token.trim().is_empty() {
        return Err("A Microsoft devolveu um token vazio.".into());
    }
    Ok(t)
}

/// Lê o `code` do retorno. Pedidos que não são o retorno (favicon, outra aba) são respondidos e ignorados.
async fn esperar_codigo(
    listener: TcpListener,
    state: &str,
    prazo: Instant,
) -> Result<String, String> {
    loop {
        let (mut stream, _) = timeout_at(prazo, listener.accept())
            .await
            .map_err(|_| "Tempo esgotado esperando o login da Microsoft no navegador.".to_string())?
            .map_err(|_| "Falha ao receber o retorno do login.".to_string())?;
        let Some(alvo) = ler_alvo(&mut stream).await else {
            responder(&mut stream, "400 Bad Request", "Pedido inválido.").await;
            continue;
        };
        match analisar_retorno(&alvo, state) {
            Retorno::Ignorar => responder(&mut stream, "404 Not Found", "Não encontrado.").await,
            Retorno::Codigo(code) => {
                responder(
                    &mut stream,
                    "200 OK",
                    "Conta Microsoft conectada ao Lumen. Pode fechar esta aba.",
                )
                .await;
                return Ok(code);
            }
            Retorno::Erro(e) => {
                responder(
                    &mut stream,
                    "400 Bad Request",
                    "O login não foi concluído. Pode fechar esta aba e voltar ao Lumen.",
                )
                .await;
                return Err(e);
            }
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum Retorno {
    Ignorar,
    Codigo(String),
    Erro(String),
}

pub fn analisar_retorno(alvo: &str, state: &str) -> Retorno {
    if !alvo.starts_with("/?") {
        return Retorno::Ignorar;
    }
    let Ok(url) = Url::parse(&format!("http://127.0.0.1{alvo}")) else {
        return Retorno::Ignorar;
    };
    let params: HashMap<String, String> = url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if let Some(err) = params.get("error") {
        let desc = params
            .get("error_description")
            .map(String::as_str)
            .unwrap_or("autorização cancelada");
        return Retorno::Erro(format!("Login da Microsoft recusado ({err}: {desc})."));
    }
    let got = params.get("state").map(String::as_str).unwrap_or("");
    if got.len() != state.len() || got.as_bytes().ct_eq(state.as_bytes()).unwrap_u8() != 1 {
        return Retorno::Erro(
            "Retorno do login com estado inválido. Tente de novo pelo Lumen.".into(),
        );
    }
    match params
        .get("code")
        .map(|c| c.trim())
        .filter(|c| !c.is_empty())
    {
        Some(c) => Retorno::Codigo(c.to_string()),
        None => Retorno::Erro("A Microsoft não devolveu o código do login.".into()),
    }
}

async fn ler_alvo(stream: &mut TcpStream) -> Option<String> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    loop {
        let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut chunk))
            .await
            .ok()?
            .ok()?;
        if n == 0 {
            break;
        }
        if buf.len() + n > MAX_PEDIDO {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let texto = String::from_utf8_lossy(&buf);
    let mut partes = texto.lines().next()?.split_ascii_whitespace();
    (partes.next()? == "GET").then_some(())?;
    let alvo = partes.next()?;
    alvo.starts_with('/').then(|| alvo.to_string())
}

async fn responder(stream: &mut TcpStream, status: &str, msg: &str) {
    let body = format!(
        "<!DOCTYPE html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><title>Lumen</title><style>body{{font-family:system-ui,sans-serif;background:#111214;color:#F3F4F6;display:grid;place-items:center;min-height:100vh;margin:0}}main{{max-width:440px;padding:28px;border:1px solid #2A2C32;border-radius:14px;background:#181A1F;text-align:center}}p{{color:#A1A1AA}}</style></head><body><main><h1>Lumen</h1><p>{msg}</p></main></body></html>"
    );
    let reply = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(reply.as_bytes()).await;
    let _ = stream.shutdown().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_s256_do_rfc7636() {
        assert_eq!(
            challenge_de("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn client_id_so_guid() {
        assert_eq!(
            validar_client_id(" 0A1B2C3D-0000-1111-2222-333344445555 ").unwrap(),
            "0a1b2c3d-0000-1111-2222-333344445555"
        );
        assert!(validar_client_id("abc").is_err());
        assert!(validar_client_id("0a1b2c3d-0000-1111-2222-33334444555g").is_err());
    }

    #[test]
    fn url_usa_common_e_pede_so_ler_sem_envio() {
        assert_eq!(
            AUTHORIZE_URL,
            "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"
        );
        assert_eq!(
            TOKEN_URL,
            "https://login.microsoftonline.com/common/oauth2/v2.0/token"
        );
        assert!(!AUTHORIZE_URL.contains("/consumers/"));
        assert!(!TOKEN_URL.contains("/consumers/"));
        let p = Pkce {
            verifier: "v".into(),
            challenge: "c".into(),
            state: "s".into(),
        };
        let u = url_autorizacao("id", "http://localhost:5000/", &p);
        assert!(u.starts_with("https://login.microsoftonline.com/common/oauth2/v2.0/authorize"));
        assert!(u.contains("scope=offline_access+User.Read+Mail.ReadWrite"));
        assert!(!u.contains("Send"));
        assert!(u.contains("code_challenge_method=S256"));
        assert!(u.contains("redirect_uri=http%3A%2F%2Flocalhost%3A5000%2F"));
    }

    #[test]
    fn retorno_confere_o_estado() {
        assert_eq!(analisar_retorno("/favicon.ico", "abc"), Retorno::Ignorar);
        assert_eq!(
            analisar_retorno("/?code=XYZ&state=abc", "abc"),
            Retorno::Codigo("XYZ".into())
        );
        assert!(matches!(
            analisar_retorno("/?code=XYZ&state=abd", "abc"),
            Retorno::Erro(_)
        ));
        assert!(matches!(
            analisar_retorno("/?error=access_denied&state=abc", "abc"),
            Retorno::Erro(_)
        ));
    }
}
