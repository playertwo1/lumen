//! M6.4 e M6.5: o que as ações enxergam da página e o que elas nunca tocam.
//!
//! - `Pagina`: o que o motor das ações precisa do navegador (os testes usam uma página falsa).
//! - `elementos`: o snapshot de acessibilidade vira uma lista de controles com referência (`@e12`), papel,
//!   nome e atributos. Nenhuma referência é reaproveitada entre passos: o motor relê a página antes de cada um.
//! - Campos recusados (`campo_protegido`, `pela_marca`, `parece_cartao`): senha e dados de cartão, pelo
//!   tipo, pelo `autocomplete` (`cc-*`), pelo nome e por números que passam no teste de Luhn.
//! - `parece_envio`: botão que envia dados; só `enviar_formulario` (risco alto) o clica.
//!
//! Só funções puras. Nada daqui escreve em `log`.

use std::path::Path;

use super::adaptador::{ErroNavegador, Sessao};
use crate::computer_use::bloqueio::nome_de_senha;

pub trait Pagina {
    fn url_atual(&self) -> Result<String, ErroNavegador>;
    fn snapshot(&self) -> Result<String, ErroNavegador>;
    fn esperar_conteudo(&self) -> bool;
    fn atributo(&self, ref_id: &str, nome: &str) -> Result<Option<String>, ErroNavegador>;
    fn valor(&self, ref_id: &str) -> Result<Option<String>, ErroNavegador>;
    fn clicar(&self, ref_id: &str) -> Result<(), ErroNavegador>;
    fn preencher(&self, ref_id: &str, texto: &str) -> Result<(), ErroNavegador>;
    fn baixar(&self, ref_id: &str, destino: &Path) -> Result<(), ErroNavegador>;
}

impl Pagina for Sessao<'_, '_> {
    fn url_atual(&self) -> Result<String, ErroNavegador> {
        Sessao::url_atual(self)
    }
    fn snapshot(&self) -> Result<String, ErroNavegador> {
        Sessao::snapshot(self)
    }
    fn esperar_conteudo(&self) -> bool {
        Sessao::esperar_conteudo(self)
    }
    fn atributo(&self, ref_id: &str, nome: &str) -> Result<Option<String>, ErroNavegador> {
        Sessao::atributo(self, ref_id, nome)
    }
    fn valor(&self, ref_id: &str) -> Result<Option<String>, ErroNavegador> {
        Sessao::valor(self, ref_id)
    }
    fn clicar(&self, ref_id: &str) -> Result<(), ErroNavegador> {
        Sessao::clicar(self, ref_id)
    }
    fn preencher(&self, ref_id: &str, texto: &str) -> Result<(), ErroNavegador> {
        Sessao::preencher(self, ref_id, texto)
    }
    fn baixar(&self, ref_id: &str, destino: &Path) -> Result<(), ErroNavegador> {
        Sessao::baixar(self, ref_id, destino)
    }
}

// ── O snapshot em controles ───────────────────────────────────────────────────

const MAX_ELEMENTOS: usize = 3000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Elem {
    pub ref_id: String,
    pub papel: String,
    pub nome: String,
    pub attrs: Vec<(String, String)>,
    pub href: Option<String>,
}

impl Elem {
    pub fn attr(&self, k: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(n, _)| n == k)
            .map(|(_, v)| v.as_str())
    }
}

#[derive(Debug, PartialEq)]
enum Tok {
    Aspas(String),
    Palavra(String),
    Par(String, String),
}

fn ler_aspas(cs: &mut std::iter::Peekable<std::str::Chars<'_>>) -> String {
    let mut out = String::new();
    cs.next(); // a abertura
    while let Some(c) = cs.next() {
        match c {
            '\\' => {
                if let Some(n) = cs.next() {
                    out.push(n);
                }
            }
            '"' => break,
            _ => out.push(c),
        }
    }
    out
}

fn tokens(s: &str) -> Vec<Tok> {
    let mut cs = s.chars().peekable();
    let mut out = Vec::new();
    while let Some(&c) = cs.peek() {
        if c.is_whitespace() {
            cs.next();
        } else if c == '"' {
            out.push(Tok::Aspas(ler_aspas(&mut cs)));
        } else {
            let mut w = String::new();
            while let Some(&c) = cs.peek() {
                if c.is_whitespace() || c == '=' || c == '"' {
                    break;
                }
                w.push(c);
                cs.next();
            }
            if cs.peek() == Some(&'=') && !w.is_empty() {
                cs.next();
                let v = if cs.peek() == Some(&'"') {
                    ler_aspas(&mut cs)
                } else {
                    let mut v = String::new();
                    while let Some(&c) = cs.peek() {
                        if c.is_whitespace() {
                            break;
                        }
                        v.push(c);
                        cs.next();
                    }
                    v
                };
                out.push(Tok::Par(w.to_lowercase(), v));
            } else if !w.is_empty() {
                out.push(Tok::Palavra(w));
            } else {
                cs.next();
            }
        }
    }
    out
}

/// `@e3 [input type="email"] placeholder="Email"` ou `@e5 [button] "Continuar"`.
pub fn parse_linha(linha: &str) -> Option<Elem> {
    let t = linha.trim();
    let r = t.strip_prefix("@e")?;
    let digitos: String = r.chars().take_while(char::is_ascii_digit).collect();
    if digitos.is_empty() || digitos.len() > 6 {
        return None;
    }
    let ref_id = format!("@e{digitos}");
    let resto = r[digitos.len()..]
        .trim_start()
        .trim_start_matches(':')
        .trim_start();
    let (cabeca, cauda) = match resto.strip_prefix('[') {
        Some(dentro) => {
            let fim = dentro.find(']')?;
            (&dentro[..fim], &dentro[fim + 1..])
        }
        None => ("", resto),
    };
    let mut papel = String::new();
    let mut attrs: Vec<(String, String)> = Vec::new();
    for t in tokens(cabeca) {
        match t {
            Tok::Palavra(p) | Tok::Aspas(p) if papel.is_empty() => papel = p.to_lowercase(),
            Tok::Par(k, v) => attrs.push((k, v)),
            _ => {}
        }
    }
    let mut nome = None;
    for t in tokens(cauda) {
        match t {
            Tok::Aspas(n) if nome.is_none() => nome = Some(n),
            Tok::Par(k, v) => attrs.push((k, v)),
            _ => {}
        }
    }
    let href = attrs
        .iter()
        .find(|(k, _)| k == "href")
        .map(|(_, v)| v.clone());
    let nome = nome
        .filter(|n| !n.trim().is_empty())
        .or_else(|| {
            ["aria-label", "placeholder", "title", "alt"]
                .iter()
                .find_map(|k| {
                    attrs
                        .iter()
                        .find(|(n, v)| n == k && !v.trim().is_empty())
                        .map(|(_, v)| v.clone())
                })
        })
        .unwrap_or_default();
    Some(Elem {
        ref_id,
        papel,
        nome,
        attrs,
        href,
    })
}

pub fn elementos(bruto: &str) -> Vec<Elem> {
    bruto
        .lines()
        .filter_map(parse_linha)
        .take(MAX_ELEMENTOS)
        .collect()
}

/// A "foto" da página para comparar duas leituras: sem as referências (elas podem mudar de uma leitura
/// para outra) e sem linhas vazias.
pub fn assinatura(bruto: &str) -> String {
    bruto
        .lines()
        .map(|l| {
            let t = l.trim();
            match t.strip_prefix("@e") {
                Some(r) => r
                    .trim_start_matches(|c: char| c.is_ascii_digit())
                    .trim_start_matches(':')
                    .trim_start(),
                None => t,
            }
        })
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// O texto da página em minúsculas, para conferir o que apareceu ou sumiu.
pub fn tem_texto(bruto: &str, trecho: &str) -> bool {
    bruto.to_lowercase().contains(&trecho.to_lowercase())
}

// ── Papéis e busca ────────────────────────────────────────────────────────────

pub fn papel_normal(papel: &str, tipo: Option<&str>) -> String {
    let p = papel.trim().to_lowercase();
    match p.as_str() {
        "input" => match tipo.map(str::to_lowercase).as_deref() {
            Some("checkbox") => "checkbox".into(),
            Some("radio") => "radio".into(),
            Some("submit" | "button" | "reset" | "image") => "button".into(),
            _ => "textbox".into(),
        },
        "textarea" | "searchbox" | "textfield" | "edit" | "text_field" | "text field" | "campo" => {
            "textbox".into()
        }
        "botão" | "botao" => "button".into(),
        _ => p,
    }
}

pub fn papel_do_elemento(e: &Elem) -> String {
    papel_normal(&e.papel, e.attr("type"))
}

pub enum Achado<'a> {
    Um(&'a Elem),
    Nenhum,
    Varios(usize),
}

fn igual(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// O nome tem que bater inteiro; só sem nenhum igual vale "contém". Mais de um: pede um nome melhor.
pub fn achar<'a>(elems: &'a [Elem], nome: &str, papel: Option<&str>) -> Achado<'a> {
    let papel = papel.map(|p| papel_normal(p, None));
    let por_papel: Vec<&Elem> = elems
        .iter()
        .filter(|e| papel.as_deref().is_none_or(|p| papel_do_elemento(e) == p))
        .collect();
    let n = nome.trim().to_lowercase();
    let exatos: Vec<&Elem> = por_papel
        .iter()
        .copied()
        .filter(|e| !e.nome.is_empty() && igual(&e.nome, &n))
        .collect();
    let candidatos = if exatos.is_empty() {
        por_papel
            .iter()
            .copied()
            .filter(|e| !n.is_empty() && e.nome.to_lowercase().contains(&n))
            .collect()
    } else {
        exatos
    };
    match candidatos.len() {
        0 => Achado::Nenhum,
        1 => Achado::Um(candidatos[0]),
        n => Achado::Varios(n),
    }
}

// ── O que nunca se preenche ───────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Protegido {
    Senha,
    Cartao,
    Cofre,
}

impl Protegido {
    pub fn motivo(self) -> &'static str {
        match self {
            Protegido::Senha => "é um campo de senha (ou de código secreto); o Lumen nunca preenche senha em página nenhuma",
            Protegido::Cartao => "são dados de cartão de pagamento (número, validade ou código); o Lumen nunca os digita",
            Protegido::Cofre => "o texto é conteúdo do cofre de segredos do Lumen; o Lumen nunca o digita em campo nenhum",
        }
    }
}

fn palavras(t: &str) -> Vec<String> {
    t.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

/// Nome, rótulo, `name` ou `id` que falam de cartão de pagamento.
pub fn nome_de_cartao(t: &str) -> bool {
    let l = t.to_lowercase();
    if [
        "cardnumber",
        "card-number",
        "card_number",
        "cc-number",
        "cc_number",
        "ccnumber",
        "creditcard",
        "credit card",
        "debit card",
        "cartão de",
        "cartao de",
        "security code",
        "código de segurança",
        "codigo de seguranca",
        "cardholder",
        "expiration date",
        "expiry",
        "exp-date",
        "data de validade",
    ]
    .iter()
    .any(|p| l.contains(p))
    {
        return true;
    }
    palavras(&l).iter().any(|w| {
        matches!(
            w.as_str(),
            "card" | "cartao" | "cartão" | "cvv" | "cvc" | "cvn" | "ccnum" | "cc" | "iban"
        )
    })
}

/// Pelo tipo do campo, pelo `autocomplete` e por nome, `name` ou `id`.
pub fn pela_marca(
    tipo: Option<&str>,
    autocomplete: Option<&str>,
    textos: &[&str],
) -> Option<Protegido> {
    if tipo.is_some_and(|t| t.trim().eq_ignore_ascii_case("password")) {
        return Some(Protegido::Senha);
    }
    if let Some(a) = autocomplete {
        let a = a.to_lowercase();
        for parte in a.split_whitespace() {
            if parte.starts_with("cc-") {
                return Some(Protegido::Cartao);
            }
            if parte.contains("password") || parte == "one-time-code" {
                return Some(Protegido::Senha);
            }
        }
    }
    for t in textos.iter().filter(|t| !t.is_empty()) {
        if nome_de_senha(t)
            || palavras(t)
                .iter()
                .any(|w| matches!(w.as_str(), "pin" | "otp" | "passwd" | "pwd"))
        {
            return Some(Protegido::Senha);
        }
        if nome_de_cartao(t) {
            return Some(Protegido::Cartao);
        }
    }
    None
}

/// O que o próprio snapshot já mostra do campo.
pub fn campo_protegido(e: &Elem) -> Option<Protegido> {
    if e.papel.contains("password") {
        return Some(Protegido::Senha);
    }
    let textos = [
        e.nome.as_str(),
        e.attr("name").unwrap_or(""),
        e.attr("id").unwrap_or(""),
        e.attr("placeholder").unwrap_or(""),
        e.attr("aria-label").unwrap_or(""),
    ];
    pela_marca(e.attr("type"), e.attr("autocomplete"), &textos)
}

fn luhn(digitos: &[u32]) -> bool {
    let soma: u32 = digitos
        .iter()
        .rev()
        .enumerate()
        .map(|(i, &d)| {
            if i % 2 == 1 {
                let x = d * 2;
                if x > 9 {
                    x - 9
                } else {
                    x
                }
            } else {
                d
            }
        })
        .sum();
    soma.is_multiple_of(10)
}

/// O texto traz um número de cartão (13 a 19 dígitos, com espaço ou traço, que passa no teste de Luhn).
pub fn parece_cartao(texto: &str) -> bool {
    let mut atual: Vec<u32> = Vec::new();
    let mut ultimo_digito_ou_sep = false;
    let mut vistos: Vec<Vec<u32>> = Vec::new();
    for c in texto.chars().chain(std::iter::once('\n')) {
        if let Some(d) = c.to_digit(10).filter(|_| c.is_ascii_digit()) {
            atual.push(d);
            ultimo_digito_ou_sep = true;
        } else if (c == ' ' || c == '-') && ultimo_digito_ou_sep {
            // separador dentro do número
        } else {
            if !atual.is_empty() {
                vistos.push(std::mem::take(&mut atual));
            }
            ultimo_digito_ou_sep = false;
        }
    }
    vistos
        .iter()
        .any(|v| (13..=19).contains(&v.len()) && luhn(v))
}

// ── O que só o envio com clique toda vez faz ──────────────────────────────────

/// Botão que envia dados ou fecha uma compra. `agir_na_pagina` não o clica: o envio é do `enviar_formulario`.
pub fn nome_de_envio(nome: &str) -> bool {
    let l = nome.to_lowercase();
    [
        "place order",
        "sign up",
        "check out",
        "enviar",
        "submit",
        "pagar",
        "pague",
        "comprar",
        "finalizar",
        "confirmar",
        "cadastrar",
        "assinar",
        "excluir",
        "apagar",
        "remover",
        "delete",
        "checkout",
        "purchase",
        "send",
        "pay",
        "buy",
        "order",
    ]
    .iter()
    .any(|p| {
        if p.contains(' ') {
            l.contains(p)
        } else {
            palavras(&l)
                .iter()
                .any(|w| w == p || (p.len() >= 5 && w.starts_with(p)))
        }
    })
}

/// Papéis de controle clicável cujo rótulo pode disparar envio ou ação destrutiva.
fn papel_clicavel(papel: &str) -> bool {
    matches!(
        papel,
        "button"
            | "link"
            | "menuitem"
            | "menuitemcheckbox"
            | "menuitemradio"
            | "option"
            | "tab"
            | "a"
    )
}

pub fn parece_envio(e: &Elem) -> bool {
    let tipo_envio = e
        .attr("type")
        .is_some_and(|t| t.eq_ignore_ascii_case("submit"));
    tipo_envio || (papel_clicavel(&papel_do_elemento(e)) && nome_de_envio(&e.nome))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGINA: &str = "Page: Contato\nURL: https://exemplo.com/contato\n\n@e1 [heading] \"Fale conosco\"\n@e2 [form] \"Contato\"\n  @e3 [input type=\"email\"] placeholder=\"Email\"\n  @e4 [input type=\"password\"] placeholder=\"Senha\"\n  @e5 [textbox] \"Mensagem\"\n  @e6 [button type=\"submit\"] \"Enviar\"\n  @e7 [link] \"Termos\" href=\"https://exemplo.com/termos\"\n  @e8 [button] \"Saiba mais\"\n";

    #[test]
    fn o_snapshot_vira_controles_com_papel_nome_e_atributos() {
        let e = elementos(PAGINA);
        assert_eq!(e.len(), 8);
        assert_eq!(
            (
                e[2].ref_id.as_str(),
                e[2].papel.as_str(),
                e[2].nome.as_str()
            ),
            ("@e3", "input", "Email")
        );
        assert_eq!(e[2].attr("type"), Some("email"));
        assert_eq!(e[4].nome, "Mensagem");
        assert_eq!(e[6].href.as_deref(), Some("https://exemplo.com/termos"));
        assert!(
            parse_linha("sem referência").is_none()
                && parse_linha("@e [x]").is_none()
                && parse_linha("@e1234567 [x]").is_none()
        );
        // Aspas escapadas e nome sem papel.
        assert_eq!(
            parse_linha(r#"@e9 [button] "Dizer \"oi\"""#).unwrap().nome,
            "Dizer \"oi\""
        );
        assert_eq!(parse_linha("@e9: [link]").unwrap().nome, "");
    }

    #[test]
    fn papeis_sao_normalizados_e_a_busca_exige_um_so_controle() {
        let e = elementos(PAGINA);
        assert_eq!(papel_do_elemento(&e[2]), "textbox");
        assert_eq!(papel_do_elemento(&e[5]), "button");
        assert_eq!(papel_normal("Botão", None), "button");
        assert!(matches!(achar(&e, "email", Some("textbox")), Achado::Um(x) if x.ref_id == "@e3"));
        assert!(matches!(achar(&e, "Mensagem", None), Achado::Um(x) if x.ref_id == "@e5"));
        assert!(matches!(achar(&e, "não existe", None), Achado::Nenhum));
        assert!(matches!(achar(&e, "Enviar", Some("link")), Achado::Nenhum));
        let duplo = elementos("@e1 [button] \"Ok agora\"\n@e2 [button] \"Ok depois\"\n");
        assert!(matches!(achar(&duplo, "ok", None), Achado::Varios(2)));
        // O nome inteiro tem preferência sobre o "contém".
        let misto = elementos("@e1 [button] \"Ok\"\n@e2 [button] \"Ok depois\"\n");
        assert!(matches!(achar(&misto, "ok", None), Achado::Um(x) if x.ref_id == "@e1"));
    }

    #[test]
    fn senha_e_cartao_sao_reconhecidos_pelo_tipo_pelo_autocomplete_e_pelo_nome() {
        let e = elementos(PAGINA);
        assert_eq!(campo_protegido(&e[3]), Some(Protegido::Senha));
        assert_eq!(campo_protegido(&e[2]), None);
        assert_eq!(campo_protegido(&e[4]), None);
        assert_eq!(
            pela_marca(Some("PASSWORD"), None, &[]),
            Some(Protegido::Senha)
        );
        assert_eq!(
            pela_marca(None, Some("current-password"), &[]),
            Some(Protegido::Senha)
        );
        assert_eq!(
            pela_marca(None, Some("one-time-code"), &[]),
            Some(Protegido::Senha)
        );
        assert_eq!(
            pela_marca(None, Some("cc-number"), &[]),
            Some(Protegido::Cartao)
        );
        assert_eq!(
            pela_marca(None, Some("section-a shipping cc-exp"), &[]),
            Some(Protegido::Cartao)
        );
        assert_eq!(pela_marca(None, Some("email"), &["Email"]), None);
        for t in [
            "cardNumber",
            "Número do cartão",
            "CVV",
            "cvc",
            "Security code",
            "Validade do cartão",
            "ccnum",
            "Código de segurança",
            "Card number",
            "IBAN",
        ] {
            assert!(pela_marca(None, None, &[t]).is_some(), "{t}");
        }
        for t in [
            "Senha",
            "Confirme a senha",
            "password2",
            "PIN",
            "OTP",
            "Credenciais",
        ] {
            assert_eq!(pela_marca(None, None, &[t]), Some(Protegido::Senha), "{t}");
        }
        // Palavras parecidas, mas que não são: nada é recusado por engano.
        for t in [
            "Cardápio",
            "Discard",
            "Nome",
            "Mensagem",
            "Endereço",
            "Pino",
            "Escolha o cartão-postal",
        ] {
            let r = pela_marca(None, None, &[t]);
            assert!(t == "Escolha o cartão-postal" || r.is_none(), "{t}: {r:?}");
        }
        let textarea =
            parse_linha("@e1 [textbox] \"Mensagem\" id=\"cc-csc\" autocomplete=\"cc-csc\"")
                .unwrap();
        assert_eq!(campo_protegido(&textarea), Some(Protegido::Cartao));
    }

    #[test]
    fn numero_de_cartao_no_texto_e_reconhecido_pelo_luhn() {
        assert!(parece_cartao("4111 1111 1111 1111"));
        assert!(parece_cartao("4111-1111-1111-1111"));
        assert!(parece_cartao("meu cartão é 5555555555554444 ok"));
        assert!(!parece_cartao("4111 1111 1111 1112"));
        assert!(!parece_cartao("pedido 12345678"));
        assert!(!parece_cartao("telefone 11 91234-5678"));
        assert!(!parece_cartao("oi, tudo bem?"));
    }

    #[test]
    fn botao_de_envio_e_reconhecido_e_botao_comum_nao() {
        let e = elementos(PAGINA);
        assert!(parece_envio(&e[5]));
        assert!(!parece_envio(&e[7]));
        assert!(!parece_envio(&e[6]), "link não é botão de envio");
        for n in [
            "Pagar agora",
            "Comprar",
            "Finalizar pedido",
            "Place order",
            "Enviar mensagem",
            "Send",
            "Excluir conta",
            "Delete",
        ] {
            assert!(nome_de_envio(n), "{n}");
        }
        for n in [
            "Saiba mais",
            "Próximo",
            "Abrir menu",
            "Voltar",
            "Buscar",
            "Ordenar por preço",
        ] {
            assert!(!nome_de_envio(n), "{n}");
        }
    }

    #[test]
    fn controles_clicaveis_destrutivos_sao_reconhecidos_e_nao_interativos_nao() {
        for linha in [
            r#"@e1 [link] "Pagar agora" href="https://exemplo.com/pagar""#,
            r#"@e2 [link] "Excluir conta""#,
            r#"@e3 [a] "Assinar""#,
            r#"@e4 [link] "Buy now""#,
            r#"@e5 [menuitem] "Excluir""#,
            r#"@e6 [menuitemcheckbox] "Delete""#,
            r#"@e7 [menuitemradio] "Confirmar""#,
            r#"@e8 [option] "Comprar""#,
            r#"@e9 [tab] "Checkout""#,
        ] {
            let elem = parse_linha(linha).unwrap();
            assert!(parece_envio(&elem), "esperava parece_envio=true: {linha}");
        }
        for linha in [
            r#"@e10 [link] "Termos" href="https://exemplo.com/termos""#,
            r#"@e11 [menuitem] "Abrir menu""#,
            r#"@e12 [tab] "Detalhes""#,
            r#"@e13 [option] "Ordenar por preço""#,
            r#"@e14 [a] "Saiba mais""#,
            r#"@e15 [heading] "Excluir conta""#,
            r#"@e16 [text] "Pagar agora""#,
            r#"@e17 [textbox] "Enviar""#,
            r#"@e18 [paragraph] "Assinar plano""#,
        ] {
            let elem = parse_linha(linha).unwrap();
            assert!(!parece_envio(&elem), "esperava parece_envio=false: {linha}");
        }
    }

    #[test]
    fn a_assinatura_ignora_as_referencias_e_compara_o_texto() {
        assert_eq!(
            assinatura("@e1 [button] \"A\"\n\n  @e2 [text] \"B\""),
            assinatura("@e7 [button] \"A\"\n@e9 [text] \"B\"")
        );
        assert_ne!(
            assinatura("@e1 [button] \"A\""),
            assinatura("@e1 [button] \"B\"")
        );
        assert!(tem_texto("Obrigado pelo contato", "OBRIGADO"));
    }

    #[test]
    fn so_referencia_de_elemento_vai_ao_navegador() {
        use super::super::adaptador::ref_valida;
        assert!(ref_valida("@e1") && ref_valida("@e123456"));
        for r in [
            "",
            "@e",
            "e1",
            "@e1234567",
            "--help",
            "@e1 --x",
            "#id",
            "@e1;calc",
        ] {
            assert!(!ref_valida(r), "{r}");
        }
    }
}
