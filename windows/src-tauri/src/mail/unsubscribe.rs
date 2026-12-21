// Descadastro em lote de newsletters (RFC 2369 + RFC 8058) com proteções de SSRF e fallbacks seguros.
//
// Regras invioláveis:
// - Nenhum POST externo ou abertura de link acontece em segundo plano, na sincronização ou na triagem.
//   Somente um clique explícito do usuário aciona `send_one_click_post` ou abertura de URL.
// - Nunca envia e-mail `mailto:`: entradas `mailto:` são apenas sinalizadas (`has_mailto`) para
//   oferecer o fallback seguro de auto-arquivamento.
// - Nunca raspa links de HTML do corpo do e-mail (somente cabeçalhos `List-Unsubscribe` e
//   `List-Unsubscribe-Post`).
// - Endereços VIP (`Settings.vip`) são sinalizados (`is_vip`) e bloqueados de descadastro em lote.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::outlook::Message;
use super::triage::{self, Action, Field, Settings};
use crate::net;

const ONE_CLICK_TIMEOUT: Duration = Duration::from_secs(10);
const ONE_CLICK_BODY: &str = "List-Unsubscribe=One-Click";

/// Capacidade de descadastro detectada nos cabeçalhos do remetente.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
#[serde(rename_all = "camelCase")]
pub enum UnsubscribeCapability {
    /// Sem URL `https://` válida (só `mailto:`, URL insegura ou sem cabeçalho).
    AutoArchiveOnly,
    /// Possui URL `https://` válida em `List-Unsubscribe`, mas sem `List-Unsubscribe=One-Click`.
    OpenLink,
    /// Possui URL `https://` válida e `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058).
    OneClick,
}

/// Resultado puro da leitura de `List-Unsubscribe` e `List-Unsubscribe-Post` de uma mensagem.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ParsedUnsubscribe {
    pub https_url: Option<String>,
    pub has_mailto: bool,
    pub one_click: bool,
    pub has_header: bool,
}

impl ParsedUnsubscribe {
    pub fn capability(&self) -> UnsubscribeCapability {
        if self.https_url.is_some() && self.one_click {
            UnsubscribeCapability::OneClick
        } else if self.https_url.is_some() {
            UnsubscribeCapability::OpenLink
        } else {
            UnsubscribeCapability::AutoArchiveOnly
        }
    }
}

/// Retorna verdadeiro quando o cabeçalho `List-Unsubscribe` existe e não está vazio.
/// Mantém o comportamento de `followup.rs` para filtrar newsletters de cobranças de resposta.
pub fn has_list_unsubscribe(raw: Option<&str>) -> bool {
    raw.map(str::trim).is_some_and(|v| !v.is_empty())
}

/// Extrai as entradas delimitadas por `<...>` de um cabeçalho RFC 2369 `List-Unsubscribe`.
fn extract_angle_entries(raw: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = raw;
    while let Some(start) = rest.find('<') {
        let after = &rest[start + 1..];
        let Some(end) = after.find('>') else {
            break;
        };
        let candidate = after[..end].trim();
        if !candidate.is_empty() {
            out.push(candidate);
        }
        rest = &after[end + 1..];
    }
    out
}

/// Detecta `List-Unsubscribe=One-Click` no cabeçalho RFC 8058 `List-Unsubscribe-Post`.
pub fn is_one_click_post_header(raw: Option<&str>) -> bool {
    let Some(raw) = raw else {
        return false;
    };
    raw.split([';', ',']).any(|part| {
        let Some((k, v)) = part.split_once('=') else {
            return false;
        };
        k.trim().eq_ignore_ascii_case("list-unsubscribe")
            && v.trim().eq_ignore_ascii_case("one-click")
    })
}

/// Analisa os cabeçalhos RFC 2369 (`List-Unsubscribe`) e RFC 8058 (`List-Unsubscribe-Post`).
/// Valida qualquer URL `https://` contra SSRF/credenciais e ignora `http://` ou outros esquemas.
pub fn parse_headers(
    list_unsubscribe: Option<&str>,
    list_unsubscribe_post: Option<&str>,
) -> ParsedUnsubscribe {
    let Some(raw) = list_unsubscribe.map(str::trim).filter(|s| !s.is_empty()) else {
        return ParsedUnsubscribe::default();
    };
    let mut parsed = ParsedUnsubscribe {
        has_header: true,
        one_click: is_one_click_post_header(list_unsubscribe_post),
        ..ParsedUnsubscribe::default()
    };

    let entries = extract_angle_entries(raw);
    for entry in entries {
        let lower = entry.to_ascii_lowercase();
        if lower.starts_with("mailto:") {
            parsed.has_mailto = true;
            continue;
        }
        if lower.starts_with("https://") && parsed.https_url.is_none() {
            if let Ok(valid) = net::validate_external_https_url(entry) {
                parsed.https_url = Some(valid.to_string());
            }
        }
    }

    // `one_click` só é acionável quando há uma URL `https://` validada.
    if parsed.https_url.is_none() {
        parsed.one_click = false;
    }
    parsed
}

/// Mensagem da caixa de entrada acompanhada dos cabeçalhos de descadastro já analisados.
#[derive(Clone, Debug)]
pub struct SenderMessage {
    pub message: Message,
    pub unsubscribe: ParsedUnsubscribe,
}

/// Remetente recorrente agrupado por endereço normalizado para a visualização de Newsletters.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NewsletterSender {
    pub address: String,
    pub sender_name: String,
    pub account: String,
    pub message_count: usize,
    pub latest_subject: String,
    pub latest_date: i64,
    pub capability: UnsubscribeCapability,
    pub unsubscribe_url: Option<String>,
    pub has_mailto: bool,
    pub is_vip: bool,
    pub has_auto_archive_rule: bool,
    pub entry_ids: Vec<String>,
}

/// Normaliza um endereço de e-mail para agrupamento e comparação de regras.
pub fn normalize_address(raw: &str) -> String {
    raw.trim().to_ascii_lowercase()
}

/// Verifica se já existe uma regra ativa de auto-arquivamento para este endereço em `Settings`.
pub fn has_auto_archive_rule_for(settings: &Settings, address: &str) -> bool {
    let target = triage::normalize(address);
    if target.is_empty() {
        return false;
    }
    settings.rules.iter().any(|rule| {
        rule.enabled
            && matches!(&rule.action, Action::Move(folder) if triage::normalize(folder) == "arquivo")
            && rule.conditions.iter().any(|c| {
                c.field == Field::Sender && triage::normalize(&c.value) == target
            })
    })
}

/// Agrupa mensagens por endereço normalizado, incluindo remetentes com `List-Unsubscribe` ou
/// recorrentes (2+ mensagens). Marca VIPs e regras de auto-arquivo já existentes.
pub fn group_senders(messages: &[SenderMessage], settings: &Settings) -> Vec<NewsletterSender> {
    struct Acc {
        address: String,
        sender_name: String,
        account: String,
        latest_subject: String,
        latest_date: i64,
        best_capability: UnsubscribeCapability,
        best_url: Option<String>,
        best_url_date: i64,
        has_mailto: bool,
        has_header: bool,
        entry_ids: Vec<String>,
    }

    let mut map: HashMap<String, Acc> = HashMap::new();

    for sm in messages {
        let addr = normalize_address(&sm.message.address);
        if addr.is_empty() || !addr.contains('@') {
            continue;
        }
        let cap = sm.unsubscribe.capability();
        let entry = map.entry(addr.clone()).or_insert_with(|| Acc {
            address: addr,
            sender_name: sm.message.sender_name.trim().to_string(),
            account: sm.message.account.clone(),
            latest_subject: sm.message.subject.clone(),
            latest_date: sm.message.date,
            best_capability: cap,
            best_url: sm.unsubscribe.https_url.clone(),
            best_url_date: sm.message.date,
            has_mailto: sm.unsubscribe.has_mailto,
            has_header: sm.unsubscribe.has_header,
            entry_ids: Vec::new(),
        });

        if !entry.entry_ids.contains(&sm.message.entry_id) {
            entry.entry_ids.push(sm.message.entry_id.clone());
        }
        entry.has_mailto |= sm.unsubscribe.has_mailto;
        entry.has_header |= sm.unsubscribe.has_header;

        if sm.message.date >= entry.latest_date {
            entry.latest_date = sm.message.date;
            if !sm.message.subject.trim().is_empty() {
                entry.latest_subject = sm.message.subject.clone();
            }
            if !sm.message.sender_name.trim().is_empty() {
                entry.sender_name = sm.message.sender_name.trim().to_string();
            }
            if !sm.message.account.trim().is_empty() {
                entry.account = sm.message.account.clone();
            }
        } else if entry.sender_name.is_empty() && !sm.message.sender_name.trim().is_empty() {
            entry.sender_name = sm.message.sender_name.trim().to_string();
        }

        if cap > entry.best_capability
            || (cap == entry.best_capability
                && sm.unsubscribe.https_url.is_some()
                && sm.message.date >= entry.best_url_date)
        {
            entry.best_capability = cap;
            if let Some(url) = &sm.unsubscribe.https_url {
                entry.best_url = Some(url.clone());
                entry.best_url_date = sm.message.date;
            }
        }
    }

    let mut out: Vec<NewsletterSender> = map
        .into_values()
        .filter(|acc| acc.has_header || acc.entry_ids.len() >= 2)
        .map(|acc| {
            let facts = triage::Facts {
                sender_name: acc.sender_name.clone(),
                address: acc.address.clone(),
                subject: acc.latest_subject.clone(),
                account: acc.account.clone(),
                text: None,
            };
            let is_vip = triage::vip_hit(&facts, &settings.vip).is_some();
            let has_auto_archive_rule = has_auto_archive_rule_for(settings, &acc.address);
            NewsletterSender {
                address: acc.address,
                sender_name: acc.sender_name,
                account: acc.account,
                message_count: acc.entry_ids.len(),
                latest_subject: acc.latest_subject,
                latest_date: acc.latest_date,
                capability: acc.best_capability,
                unsubscribe_url: acc.best_url,
                has_mailto: acc.has_mailto,
                is_vip,
                has_auto_archive_rule,
                entry_ids: acc.entry_ids,
            }
        })
        .collect();

    // Não-VIPs primeiro; depois maior quantidade de mensagens; depois mais recente; desempate por endereço.
    out.sort_by(|a, b| {
        a.is_vip
            .cmp(&b.is_vip)
            .then_with(|| b.message_count.cmp(&a.message_count))
            .then_with(|| b.latest_date.cmp(&a.latest_date))
            .then_with(|| a.address.cmp(&b.address))
    });
    out
}

/// Estado retornado por remetente ao executar o descadastro em lote.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum UnsubscribeStatus {
    Unsubscribed,
    OpenUrl,
    FallbackArchive,
    Failed,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UnsubscribeOutcome {
    pub address: String,
    pub status: UnsubscribeStatus,
    pub detail: String,
    pub url: Option<String>,
    pub archived_count: usize,
    pub rule_saved: bool,
}

/// Resolve o host e recusa qualquer destino cujo DNS aponte para IP privado, loopback ou reservado.
async fn resolve_public_addr(host: &str, port: u16) -> Result<SocketAddr, String> {
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| "Não foi possível resolver o servidor de descadastro.".to_string())?
        .collect();
    if addrs.is_empty() {
        return Err("Servidor de descadastro sem endereço DNS válido.".into());
    }
    if addrs
        .iter()
        .any(|addr| net::is_private_or_special_ip(addr.ip()))
    {
        return Err("O servidor de descadastro aponta para um IP interno e foi bloqueado.".into());
    }
    Ok(addrs[0])
}

/// Executa o POST RFC 8058 (`List-Unsubscribe=One-Click`) com proteções contra SSRF:
/// - somente `https://`, sem credenciais e sem IPs privados/loopback (inclusive após DNS);
/// - redirecionamentos desativados;
/// - timeout curto (10 s) e leitura de resposta limitada a 64 KB.
pub async fn send_one_click_post(url_str: &str) -> Result<(), String> {
    let url = net::validate_external_https_url(url_str)?;
    let host = url
        .host_str()
        .ok_or_else(|| "Endereço de descadastro sem host.".to_string())?;
    let port = url.port_or_known_default().unwrap_or(443);
    let pinned = resolve_public_addr(host, port).await?;

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(ONE_CLICK_TIMEOUT)
        .connect_timeout(Duration::from_secs(5))
        .resolve(host, pinned)
        .build()
        .map_err(|_| "Não foi possível preparar o pedido HTTP de descadastro.".to_string())?;

    let resp = client
        .post(url)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(ONE_CLICK_BODY)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "Tempo esgotado ao contatar o servidor de descadastro.".to_string()
            } else {
                "Não foi possível concluir o pedido de descadastro.".to_string()
            }
        })?;

    let status = resp.status();
    // Lê resposta com teto para liberar a conexão com segurança sem alocar memória sem limite.
    let _ = net::read_capped(resp, net::MAX_ERROR_BODY).await;

    if status.is_success() {
        Ok(())
    } else if status.is_redirection() {
        Err(
            "O servidor tentou redirecionar o pedido de descadastro (bloqueado por segurança)."
                .into(),
        )
    } else {
        Err(format!(
            "O servidor respondeu HTTP {} ao descadastro automático.",
            status.as_u16()
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mail::triage::{Condition, Rule};

    fn sample_msg(id: &str, addr: &str, name: &str, subject: &str, date: i64) -> Message {
        Message {
            entry_id: id.to_string(),
            store_id: "nativo".to_string(),
            account: "pessoal@example.com".to_string(),
            sender_name: name.to_string(),
            address: addr.to_string(),
            subject: subject.to_string(),
            date,
            unread: true,
            flagged: false,
            local: "2026-12-18 09:00".to_string(),
        }
    }

    #[test]
    fn parses_rfc8058_one_click_with_mailto_and_https() {
        let parsed = parse_headers(
            Some("<mailto:unsub@news.example.com?subject=unsubscribe>, <https://news.example.com/u/123>"),
            Some("List-Unsubscribe=One-Click"),
        );
        assert!(parsed.has_header);
        assert!(parsed.has_mailto);
        assert!(parsed.one_click);
        assert_eq!(
            parsed.https_url.as_deref(),
            Some("https://news.example.com/u/123")
        );
        assert_eq!(parsed.capability(), UnsubscribeCapability::OneClick);
    }

    #[test]
    fn parses_https_only_as_open_link_without_one_click_header() {
        let parsed = parse_headers(Some("<https://news.example.com/optout>"), None);
        assert!(parsed.has_header);
        assert!(!parsed.has_mailto);
        assert!(!parsed.one_click);
        assert_eq!(parsed.capability(), UnsubscribeCapability::OpenLink);
    }

    #[test]
    fn mailto_only_and_unsafe_urls_fall_back_to_auto_archive_only() {
        let mailto = parse_headers(
            Some("<mailto:leave@news.example.com>"),
            Some("List-Unsubscribe=One-Click"),
        );
        assert!(mailto.has_header);
        assert!(mailto.has_mailto);
        assert!(!mailto.one_click);
        assert_eq!(mailto.https_url, None);
        assert_eq!(mailto.capability(), UnsubscribeCapability::AutoArchiveOnly);

        let ssrf = parse_headers(
            Some(
                "<https://127.0.0.1/unsub>, <http://news.example.com/plain>, <https://10.0.0.1/x>",
            ),
            Some("List-Unsubscribe=One-Click"),
        );
        assert!(ssrf.has_header);
        assert!(!ssrf.one_click);
        assert_eq!(ssrf.https_url, None);
        assert_eq!(ssrf.capability(), UnsubscribeCapability::AutoArchiveOnly);
    }

    #[test]
    fn groups_senders_by_normalized_address_and_flags_vips_and_rules() {
        let settings = Settings {
            vip: vec!["vip@example.com".to_string()],
            rules: vec![Rule {
                id: "r1".to_string(),
                name: "Auto-arquivar loja".to_string(),
                enabled: true,
                conditions: vec![Condition {
                    field: Field::Sender,
                    value: "ofertas@loja.example.com".to_string(),
                }],
                action: Action::Move("Arquivo".to_string()),
            }],
            ..Settings::default()
        };

        let messages = vec![
            SenderMessage {
                message: sample_msg("m1", "News@Digest.Example.com", "Digest", "Edição 1", 100),
                unsubscribe: parse_headers(Some("<https://digest.example.com/u1>"), None),
            },
            SenderMessage {
                message: sample_msg("m2", "news@digest.example.com", "Digest", "Edição 2", 200),
                unsubscribe: parse_headers(
                    Some("<https://digest.example.com/u2>"),
                    Some("List-Unsubscribe=One-Click"),
                ),
            },
            SenderMessage {
                message: sample_msg("m3", "ofertas@loja.example.com", "Loja", "Promo", 150),
                unsubscribe: parse_headers(Some("<mailto:sair@loja.example.com>"), None),
            },
            SenderMessage {
                message: sample_msg("m4", "vip@example.com", "VIP", "Boletim VIP", 300),
                unsubscribe: parse_headers(
                    Some("<https://vip.example.com/u>"),
                    Some("List-Unsubscribe=One-Click"),
                ),
            },
            // Remetente único sem cabeçalho List-Unsubscribe não deve entrar na lista.
            SenderMessage {
                message: sample_msg("m5", "amigo@example.com", "Amigo", "Oi", 400),
                unsubscribe: ParsedUnsubscribe::default(),
            },
        ];

        let grouped = group_senders(&messages, &settings);
        assert_eq!(grouped.len(), 3);

        // Não-VIP com 2 mensagens vem primeiro e herda capacidade OneClick mais forte.
        assert_eq!(grouped[0].address, "news@digest.example.com");
        assert_eq!(grouped[0].message_count, 2);
        assert_eq!(grouped[0].latest_subject, "Edição 2");
        assert_eq!(grouped[0].capability, UnsubscribeCapability::OneClick);
        assert_eq!(
            grouped[0].unsubscribe_url.as_deref(),
            Some("https://digest.example.com/u2")
        );
        assert!(!grouped[0].is_vip);

        // Remetente com regra existente fica sinalizado.
        assert_eq!(grouped[1].address, "ofertas@loja.example.com");
        assert_eq!(
            grouped[1].capability,
            UnsubscribeCapability::AutoArchiveOnly
        );
        assert!(grouped[1].has_mailto);
        assert!(grouped[1].has_auto_archive_rule);

        // VIP fica claramente sinalizado e no final da ordenação.
        assert_eq!(grouped[2].address, "vip@example.com");
        assert!(grouped[2].is_vip);
    }

    #[test]
    fn one_click_post_rejects_loopback_and_http_before_network() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        assert!(rt
            .block_on(send_one_click_post("http://news.example.com/unsub"))
            .is_err());
        assert!(rt
            .block_on(send_one_click_post("https://127.0.0.1/unsub"))
            .is_err());
        assert!(rt
            .block_on(send_one_click_post("https://localhost/unsub"))
            .is_err());
    }
}
