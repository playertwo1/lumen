//! A página aberta no Firefox do dono (NW-A.4): a `Pagina` que a leitura usa, falando com a extensão pelo
//! `Pedidos`. Só lê: `url_atual`, `snapshot` e `esperar_conteudo`. `atributo`, `valor`, `clicar`, `preencher`
//! e `baixar` ainda não existem com o Firefox (NW-A.5 e NW-A.6) e devolvem `FirefoxIndisponivel`.
//!
//! Quem chama é a leitura, numa thread de bloqueio (`spawn_blocking`): cada método espera a resposta da
//! extensão até o prazo. Nenhum texto de página nem endereço entra em erro ou em log.

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::pedidos::{ErroPedido, Pedidos};
use crate::web::adaptador::ErroNavegador;
use crate::web::pagina::Pagina;

/// Abrir a aba e esperar a página carregar (a extensão espera até 15 s e responde antes deste prazo).
pub const PRAZO_ABERTURA: Duration = Duration::from_secs(20);
/// O resto (endereço, snapshot, fechar): uma resposta rápida da extensão.
pub const PRAZO_CURTO: Duration = Duration::from_secs(5);

/// Uma aba que a extensão abriu para o Lumen, identificada pelo id dela.
pub struct PaginaFirefox<'a> {
    pedidos: &'a Pedidos,
    aba: u64,
}

impl<'a> PaginaFirefox<'a> {
    /// Abre `url` numa aba de segundo plano e espera a página carregar. Devolve a aba aberta.
    pub fn abrir(pedidos: &'a Pedidos, url: &str) -> Result<PaginaFirefox<'a>, ErroNavegador> {
        let resposta = pedir(pedidos, "abrir", json!({ "url": url }), PRAZO_ABERTURA)?;
        let aba = resposta
            .get("aba")
            .and_then(Value::as_u64)
            .ok_or(ErroNavegador::SaidaInvalida)?;
        Ok(PaginaFirefox { pedidos, aba })
    }

    /// Fecha a aba. A falha é ignorada: a aba pode já ter sumido, e quem chama não tem o que fazer com isso.
    pub fn fechar(&self) {
        let _ = self.na_aba("fechar", PRAZO_CURTO);
    }

    fn na_aba(&self, tipo: &str, prazo: Duration) -> Result<Value, ErroNavegador> {
        pedir(self.pedidos, tipo, json!({ "aba": self.aba }), prazo)
    }
}

/// Manda o pedido e confere a resposta: só `ok: true` passa.
fn pedir(
    pedidos: &Pedidos,
    tipo: &str,
    dados: Value,
    prazo: Duration,
) -> Result<Value, ErroNavegador> {
    let resposta = pedidos.pedir(tipo, dados, prazo).map_err(erro_do_pedido)?;
    if resposta.get("ok") == Some(&Value::Bool(true)) {
        Ok(resposta)
    } else {
        Err(erro_da_extensao(&resposta))
    }
}

fn erro_do_pedido(erro: ErroPedido) -> ErroNavegador {
    match erro {
        ErroPedido::SemCliente | ErroPedido::Desconectou => ErroNavegador::FirefoxDesconectado,
        ErroPedido::Prazo => ErroNavegador::Lento,
    }
}

/// Os códigos curtos que a extensão devolve. Qualquer outro vira uma falha genérica.
fn erro_da_extensao(resposta: &Value) -> ErroNavegador {
    match resposta.get("erro").and_then(Value::as_str) {
        Some("lento") => ErroNavegador::Lento,
        Some("sem_aba") => ErroNavegador::Fechou,
        _ => ErroNavegador::FirefoxFalhou("falha ao ler a aba".into()),
    }
}

impl Pagina for PaginaFirefox<'_> {
    fn url_atual(&self) -> Result<String, ErroNavegador> {
        let resposta = self.na_aba("url", PRAZO_CURTO)?;
        resposta
            .get("url")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or(ErroNavegador::SaidaInvalida)
    }

    fn snapshot(&self) -> Result<String, ErroNavegador> {
        let resposta = self.na_aba("snapshot", PRAZO_CURTO)?;
        resposta
            .get("texto")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or(ErroNavegador::SaidaInvalida)
    }

    fn esperar_conteudo(&self) -> bool {
        self.na_aba("esperar", PRAZO_ABERTURA)
            .is_ok_and(|r| r.get("pronta") == Some(&Value::Bool(true)))
    }

    fn atributo(&self, _ref_id: &str, _nome: &str) -> Result<Option<String>, ErroNavegador> {
        Err(ErroNavegador::FirefoxIndisponivel)
    }

    fn valor(&self, _ref_id: &str) -> Result<Option<String>, ErroNavegador> {
        Err(ErroNavegador::FirefoxIndisponivel)
    }

    fn clicar(&self, _ref_id: &str) -> Result<(), ErroNavegador> {
        Err(ErroNavegador::FirefoxIndisponivel)
    }

    fn preencher(&self, _ref_id: &str, _texto: &str) -> Result<(), ErroNavegador> {
        Err(ErroNavegador::FirefoxIndisponivel)
    }

    fn baixar(&self, _ref_id: &str, _destino: &Path) -> Result<(), ErroNavegador> {
        Err(ErroNavegador::FirefoxIndisponivel)
    }
}

#[cfg(test)]
mod testes {
    use super::*;
    use crate::web::pagina::elementos;

    /// O snapshot que a extensão gera para a fixture sintética (o arquivo é o mesmo que o teste JS confere).
    const GOLDEN: &str = include_str!("../../../../tests/fixtures/firefox/snapshot-esperado.txt");

    #[test]
    fn cada_linha_do_snapshot_da_extensao_passa_no_parse_linha() {
        let linhas_de_controle: Vec<&str> = GOLDEN
            .lines()
            .filter(|l| l.trim_start().starts_with("@e"))
            .collect();
        assert!(linhas_de_controle.len() >= 6, "{linhas_de_controle:?}");
        let controles = elementos(GOLDEN);
        // Todo controle com `@e` vira um item; nenhum se perde no caminho.
        assert_eq!(controles.len(), linhas_de_controle.len());
        // As referências são sequenciais a partir de @e1, como a extensão as emite.
        for (i, c) in controles.iter().enumerate() {
            assert_eq!(c.ref_id, format!("@e{}", i + 1));
        }
        let senha = controles
            .iter()
            .find(|c| c.attr("type") == Some("password"))
            .expect("campo de senha no snapshot");
        assert!(senha.nome.is_empty() || !senha.nome.contains("SENHA"));
        assert!(!GOLDEN.contains("SENHA-SINTETICA"));
        assert!(!GOLDEN.contains("4111 1111 1111 1111"));
    }

    #[test]
    fn o_limite_do_snapshot_da_extensao_e_o_mesmo_da_leitura() {
        let js = include_str!("../../../../firefox-extension/conteudo.js");
        assert!(
            js.contains(&format!(
                "const LIMITE = {};",
                crate::web::leitura::MAX_TEXTO
            )),
            "conteudo.js tem de limitar o snapshot a leitura::MAX_TEXTO"
        );
    }

    #[test]
    fn erros_da_extensao_viram_erros_do_navegador_sem_texto_da_pagina() {
        assert_eq!(
            erro_da_extensao(&json!({"ok": false, "erro": "lento"})),
            ErroNavegador::Lento
        );
        assert_eq!(
            erro_da_extensao(&json!({"ok": false, "erro": "sem_aba"})),
            ErroNavegador::Fechou
        );
        assert_eq!(
            erro_da_extensao(
                &json!({"ok": false, "erro": "qualquer coisa do site https://x.test/?a=b"})
            ),
            ErroNavegador::FirefoxFalhou("falha ao ler a aba".into())
        );
        assert_eq!(
            erro_do_pedido(ErroPedido::SemCliente),
            ErroNavegador::FirefoxDesconectado
        );
        assert_eq!(erro_do_pedido(ErroPedido::Prazo), ErroNavegador::Lento);
    }

    #[test]
    fn o_que_ainda_nao_existe_com_o_firefox_recusa_sem_chamar_a_extensao() {
        let p = Pedidos::new();
        let pagina = PaginaFirefox {
            pedidos: &p,
            aba: 1,
        };
        assert_eq!(
            pagina.atributo("@e1", "href"),
            Err(ErroNavegador::FirefoxIndisponivel)
        );
        assert_eq!(pagina.valor("@e1"), Err(ErroNavegador::FirefoxIndisponivel));
        assert_eq!(
            pagina.clicar("@e1"),
            Err(ErroNavegador::FirefoxIndisponivel)
        );
        assert_eq!(
            pagina.preencher("@e1", "x"),
            Err(ErroNavegador::FirefoxIndisponivel)
        );
        assert_eq!(
            pagina.baixar("@e1", Path::new("x")),
            Err(ErroNavegador::FirefoxIndisponivel)
        );
    }
}
