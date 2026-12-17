//! A página aberta no Firefox do dono (NW-A.4 a NW-A.6): a `Pagina` que a leitura e as ações usam, falando com a
//! extensão pelo `Pedidos`. Lê (`url_atual`, `snapshot`, `esperar_conteudo`, `atributo`, `valor`), age (`clicar`,
//! `preencher`) e baixa (`baixar_no_lumen`, NW-A.6). O `baixar` da trait não serve ao Firefox: a extensão escolhe
//! o lugar do arquivo, então o download passa por `baixar_no_lumen` (quem o chama é `download.rs`).
//!
//! As referências (`@eN`) são do último `snapshot` da aba: a extensão as guarda no escopo da aba
//! (`firefox-extension/conteudo.js`) e age sobre elas em `firefox-extension/acao.js`. Uma referência que a
//! extensão não conhece volta como `ref_desconhecida` e a ação para, sem clicar em outro elemento.
//!
//! Quem chama é a leitura ou a ação, numa thread de bloqueio (`spawn_blocking`): cada método espera a resposta da
//! extensão até o prazo. Nenhum texto de página, endereço ou texto digitado entra em erro ou em log.
//!
//! NW-A.7: todo pedido de aba leva `dominios` (a lista da Config) e `todos` ("Todos os sites"). A extensão confere
//! de novo com eles antes de operar. Quem decide que o pedido sai é `Config::autoriza`, antes de a página existir.

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::pedidos::{ErroPedido, Pedidos};
use crate::web::adaptador::{ref_valida, ErroNavegador, PRAZO_DOWNLOAD};
use crate::web::autorizacao::Config;
use crate::web::pagina::Pagina;

/// Abrir a aba e esperar a página carregar (a extensão espera até 15 s e responde antes deste prazo).
pub const PRAZO_ABERTURA: Duration = Duration::from_secs(20);
/// O resto (endereço, snapshot, ações, fechar): uma resposta rápida da extensão.
pub const PRAZO_CURTO: Duration = Duration::from_secs(5);

/// O arquivo que a extensão gravou: o caminho dela (que o Lumen confere em `firefox/baixar.rs`) e o tamanho.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Baixado {
    pub caminho: String,
    pub bytes: u64,
}

/// A lista de domínios e a opção "Todos os sites" da Config (NW-A.7), mandadas à extensão em cada pedido de aba.
/// Não é uma decisão: a extensão confere o endereço e a permissão com isso, e o Lumen já decidiu com
/// `Config::autoriza` antes de chegar aqui.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Escopo {
    pub dominios: Vec<String>,
    pub todos: bool,
}

impl Escopo {
    pub fn de(cfg: &Config) -> Escopo {
        Escopo {
            dominios: cfg.dominios.clone(),
            todos: cfg.todos_sites,
        }
    }

    /// Põe `dominios` e `todos` no pedido (um objeto JSON).
    fn no_pedido(&self, dados: &mut Value) {
        dados["dominios"] = json!(self.dominios);
        dados["todos"] = json!(self.todos);
    }
}

/// Uma aba que a extensão abriu para o Lumen, identificada pelo id dela, com o escopo que a extensão confere.
pub struct PaginaFirefox<'a> {
    pedidos: &'a Pedidos,
    aba: u64,
    escopo: Escopo,
}

/// Fecha a aba quando sai de escopo, em qualquer caminho: a guarda das leituras (`ler`) e das ações (`acao`).
/// Uma falha ao fechar não tem o que fazer; a extensão também fecha as abas do Lumen quando o canal cai.
pub struct Fechar<'a, 'b>(pub &'b PaginaFirefox<'a>);

impl Drop for Fechar<'_, '_> {
    fn drop(&mut self) {
        self.0.fechar();
    }
}

impl<'a> PaginaFirefox<'a> {
    /// Abre `url` numa aba de segundo plano e espera a página carregar. Devolve a aba aberta. O escopo (a lista e
    /// "Todos os sites") é o de `cfg` e vai em todo pedido desta aba.
    pub fn abrir(
        pedidos: &'a Pedidos,
        url: &str,
        cfg: &Config,
    ) -> Result<PaginaFirefox<'a>, ErroNavegador> {
        let escopo = Escopo::de(cfg);
        let mut dados = json!({ "url": url });
        escopo.no_pedido(&mut dados);
        let resposta = pedir(pedidos, "abrir", dados, PRAZO_ABERTURA)?;
        let aba = resposta
            .get("aba")
            .and_then(Value::as_u64)
            .ok_or(ErroNavegador::SaidaInvalida)?;
        Ok(PaginaFirefox {
            pedidos,
            aba,
            escopo,
        })
    }

    /// Fecha a aba. A falha é ignorada: a aba pode já ter sumido, e quem chama não tem o que fazer com isso.
    pub fn fechar(&self) {
        let _ = self.na_aba("fechar", json!({}), PRAZO_CURTO);
    }

    fn na_aba(&self, tipo: &str, dados: Value, prazo: Duration) -> Result<Value, ErroNavegador> {
        let mut dados = dados;
        dados["aba"] = json!(self.aba);
        self.escopo.no_pedido(&mut dados);
        pedir(self.pedidos, tipo, dados, prazo)
    }
}

/// A referência que vai à extensão: só o formato `@eN`, como o snapshot a devolve.
fn ref_segura(ref_id: &str) -> Result<&str, ErroNavegador> {
    if ref_valida(ref_id) {
        Ok(ref_id)
    } else {
        Err(ErroNavegador::FirefoxFalhou("referência inválida".into()))
    }
}

/// O campo `valor` da resposta: texto, ou `null` quando a extensão não o devolve (campo protegido ou sem valor).
fn valor_da_resposta(resposta: &Value) -> Result<Option<String>, ErroNavegador> {
    match resposta.get("valor") {
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(Value::Null) => Ok(None),
        _ => Err(ErroNavegador::SaidaInvalida),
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

/// Os códigos curtos que a extensão devolve. Textos fixos, sem endereço nem texto de página. Qualquer outro
/// código vira uma falha genérica.
fn erro_da_extensao(resposta: &Value) -> ErroNavegador {
    match resposta.get("erro").and_then(Value::as_str) {
        Some("lento") => ErroNavegador::Lento,
        Some("sem_aba") => ErroNavegador::Fechou,
        Some("ref_desconhecida") => ErroNavegador::FirefoxFalhou(
            "o controle não está mais na página; leia a página de novo".into(),
        ),
        Some("campo_protegido") => {
            ErroNavegador::FirefoxFalhou("campo de senha ou de cartão; o Lumen não preenche".into())
        }
        Some("nao_e_campo") => {
            ErroNavegador::FirefoxFalhou("o controle não é um campo de texto".into())
        }
        Some("atributo_recusado") => {
            ErroNavegador::FirefoxFalhou("atributo que o Lumen não lê".into())
        }
        Some("grande_demais") => {
            ErroNavegador::FirefoxFalhou("o arquivo passa do limite; nada foi guardado".into())
        }
        Some("interrompido") => ErroNavegador::FirefoxFalhou("o download foi interrompido".into()),
        Some("sem_endereco") => {
            ErroNavegador::FirefoxFalhou("o controle não tem um endereço de download".into())
        }
        Some("esquema_recusado") => {
            ErroNavegador::FirefoxFalhou("o endereço do download não é http nem https".into())
        }
        // NW-A.7: a extensão confere a lista e a permissão antes de cada operação e recusa com estes códigos.
        Some("dominio_fora_da_lista") => ErroNavegador::FirefoxFalhou(
            "o site não está na lista de domínios permitidos nos Ajustes; o Lumen não agiu".into(),
        ),
        Some("sem_permissao") => ErroNavegador::FirefoxFalhou(
            "o Firefox não deu permissão para este site; permita os sites na página da extensão do Lumen".into(),
        ),
        _ => ErroNavegador::FirefoxFalhou("falha ao ler a aba".into()),
    }
}

impl Pagina for PaginaFirefox<'_> {
    fn url_atual(&self) -> Result<String, ErroNavegador> {
        let resposta = self.na_aba("url", json!({}), PRAZO_CURTO)?;
        resposta
            .get("url")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or(ErroNavegador::SaidaInvalida)
    }

    fn snapshot(&self) -> Result<String, ErroNavegador> {
        let resposta = self.na_aba("snapshot", json!({}), PRAZO_CURTO)?;
        resposta
            .get("texto")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or(ErroNavegador::SaidaInvalida)
    }

    fn esperar_conteudo(&self) -> bool {
        self.na_aba("esperar", json!({}), PRAZO_ABERTURA)
            .is_ok_and(|r| r.get("pronta") == Some(&Value::Bool(true)))
    }

    fn atributo(&self, ref_id: &str, nome: &str) -> Result<Option<String>, ErroNavegador> {
        let dados = json!({ "ref": ref_segura(ref_id)?, "nome": nome });
        let resposta = self.na_aba("atributo", dados, PRAZO_CURTO)?;
        valor_da_resposta(&resposta)
    }

    fn valor(&self, ref_id: &str) -> Result<Option<String>, ErroNavegador> {
        let resposta = self.na_aba("valor", json!({ "ref": ref_segura(ref_id)? }), PRAZO_CURTO)?;
        valor_da_resposta(&resposta)
    }

    fn clicar(&self, ref_id: &str) -> Result<(), ErroNavegador> {
        self.na_aba("clicar", json!({ "ref": ref_segura(ref_id)? }), PRAZO_CURTO)
            .map(|_| ())
    }

    fn preencher(&self, ref_id: &str, texto: &str) -> Result<(), ErroNavegador> {
        let dados = json!({ "ref": ref_segura(ref_id)?, "texto": texto });
        self.na_aba("preencher", dados, PRAZO_CURTO).map(|_| ())
    }

    fn baixar(&self, _ref_id: &str, _destino: &Path) -> Result<(), ErroNavegador> {
        // O Firefox não grava no destino que o Lumen escolhe: o download passa por `baixar_no_lumen`.
        Err(ErroNavegador::FirefoxIndisponivel)
    }
}

impl PaginaFirefox<'_> {
    /// Baixa o link `ref_id` pela extensão (NW-A.6). A extensão grava em `Downloads\Lumen` com o `nome` (que vem
    /// como `Lumen/<nome seguro>`), recusa o que passa de `limite` bytes e devolve o caminho e o tamanho. Quem
    /// chama confere o caminho antes de usar o arquivo.
    pub fn baixar_no_lumen(
        &self,
        ref_id: &str,
        nome: &str,
        limite: u64,
    ) -> Result<Baixado, ErroNavegador> {
        let dados = json!({ "ref": ref_segura(ref_id)?, "nome": nome, "limite": limite });
        let resposta = self.na_aba("baixar", dados, PRAZO_DOWNLOAD)?;
        let caminho = resposta
            .get("caminho")
            .and_then(Value::as_str)
            .filter(|c| !c.is_empty() && c.len() <= 1000)
            .ok_or(ErroNavegador::SaidaInvalida)?;
        let bytes = resposta
            .get("bytes")
            .and_then(Value::as_u64)
            .ok_or(ErroNavegador::SaidaInvalida)?;
        Ok(Baixado {
            caminho: caminho.to_string(),
            bytes,
        })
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
            erro_da_extensao(&json!({"ok": false, "erro": "campo_protegido"})),
            ErroNavegador::FirefoxFalhou(
                "campo de senha ou de cartão; o Lumen não preenche".into()
            )
        );
        assert_eq!(
            erro_do_pedido(ErroPedido::SemCliente),
            ErroNavegador::FirefoxDesconectado
        );
        assert_eq!(erro_do_pedido(ErroPedido::Prazo), ErroNavegador::Lento);
    }

    #[test]
    fn o_baixar_da_trait_nao_serve_ao_firefox() {
        let p = Pedidos::new();
        let pagina = PaginaFirefox {
            pedidos: &p,
            aba: 1,
            escopo: Escopo::default(),
        };
        assert_eq!(
            pagina.baixar("@e1", Path::new("x")),
            Err(ErroNavegador::FirefoxIndisponivel)
        );
    }

    #[test]
    fn baixar_no_lumen_manda_ref_nome_e_limite_e_devolve_caminho_e_bytes() {
        let agora = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let caminho = std::env::temp_dir().join(format!("lumen-nwa6-pagina-{agora}.bin"));
        let caminho_txt = caminho.to_string_lossy().into_owned();
        let canal = falso::Canal::novo(falso::Estado {
            linhas: vec!["@e2 [link] \"Baixar\" href=\"https://exemplo.com/a.pdf\"".into()],
            baixa: Some((caminho_txt.clone(), b"conteudo".to_vec())),
            ..Default::default()
        });
        let pagina = PaginaFirefox {
            pedidos: &canal.pedidos,
            aba: 7,
            escopo: Escopo::default(),
        };
        // O falso grava o arquivo no caminho dele: aqui só a forma do pedido e da resposta importam.
        let r = pagina.baixar_no_lumen("@e2", "Lumen/a.pdf", 1000);
        assert_eq!(
            r,
            Ok(Baixado {
                caminho: caminho_txt,
                bytes: 8
            })
        );
        let quadros = canal.quadros();
        assert_eq!(quadros[0]["tipo"], "baixar");
        assert_eq!(quadros[0]["aba"], 7);
        assert_eq!(quadros[0]["ref"], "@e2");
        assert_eq!(quadros[0]["nome"], "Lumen/a.pdf");
        assert_eq!(quadros[0]["limite"], 1000);
        let _ = std::fs::remove_file(&caminho);
        canal.encerrar();
    }

    #[test]
    fn baixar_no_lumen_recusa_ref_fora_do_formato_e_resposta_sem_caminho() {
        let canal = falso::Canal::novo(falso::Estado {
            linhas: vec!["@e2 [link] \"Baixar\"".into()],
            ..Default::default()
        });
        let pagina = PaginaFirefox {
            pedidos: &canal.pedidos,
            aba: 7,
            escopo: Escopo::default(),
        };
        assert!(pagina.baixar_no_lumen("--x", "Lumen/a.pdf", 1).is_err());
        assert!(canal.tipos().is_empty());
        // Sem arquivo para baixar, a extensão responde erro: vira falha, sem o texto da página.
        let e = pagina.baixar_no_lumen("@e2", "Lumen/a.pdf", 1).unwrap_err();
        assert_eq!(
            e,
            ErroNavegador::FirefoxFalhou("o download foi interrompido".into())
        );
        canal.encerrar();
    }

    #[test]
    fn referencia_fora_do_formato_nao_vai_a_extensao() {
        let canal = falso::Canal::novo(falso::Estado::default());
        let pagina = PaginaFirefox {
            pedidos: &canal.pedidos,
            aba: 1,
            escopo: Escopo::default(),
        };
        for ruim in ["", "@e", "e1", "@e1234567", "@e1; x", "--help", "#id"] {
            assert!(pagina.clicar(ruim).is_err(), "{ruim}");
            assert!(pagina.valor(ruim).is_err(), "{ruim}");
            assert!(pagina.atributo(ruim, "type").is_err(), "{ruim}");
            assert!(pagina.preencher(ruim, "x").is_err(), "{ruim}");
        }
        // Nenhuma ação chegou à extensão: a referência já foi recusada aqui.
        assert!(canal.tipos().is_empty());
        canal.encerrar();
    }

    #[test]
    fn cada_acao_manda_o_tipo_a_aba_a_referencia_e_so_o_texto_estruturado() {
        let canal = falso::Canal::novo(falso::Estado {
            linhas: vec!["@e4 [input] \"Nome\" type=\"text\"".into()],
            ..Default::default()
        });
        let pagina = PaginaFirefox {
            pedidos: &canal.pedidos,
            aba: 7,
            escopo: Escopo::default(),
        };
        pagina.preencher("@e4", "texto-sintetico").unwrap();
        pagina.clicar("@e4").unwrap();
        assert_eq!(pagina.atributo("@e4", "type").unwrap(), None);
        // O valor lido é o que foi digitado (a página sintética guarda o campo).
        assert_eq!(
            pagina.valor("@e4").unwrap().as_deref(),
            Some("texto-sintetico")
        );
        // Sem `abrir` antes: a página foi montada direto, então os quadros começam no `preencher`.
        let quadros = canal.quadros();
        assert_eq!(quadros[0]["tipo"], "preencher");
        assert_eq!(quadros[0]["aba"], 7);
        assert_eq!(quadros[0]["ref"], "@e4");
        assert_eq!(quadros[0]["texto"], "texto-sintetico");
        assert_eq!(quadros[1]["tipo"], "clicar");
        assert!(quadros[1].get("texto").is_none());
        assert_eq!(quadros[2]["tipo"], "atributo");
        assert_eq!(quadros[2]["nome"], "type");
        assert_eq!(quadros[3]["tipo"], "valor");
        canal.encerrar();
    }

    #[test]
    fn a_extensao_recusa_campo_protegido_e_o_erro_nao_leva_o_texto() {
        let canal = falso::Canal::novo(falso::Estado {
            linhas: vec!["@e6 [input] \"\" type=\"password\"".into()],
            atributos: [(
                ("@e6".to_string(), "type".to_string()),
                "password".to_string(),
            )]
            .into_iter()
            .collect(),
            ..Default::default()
        });
        let pagina = PaginaFirefox {
            pedidos: &canal.pedidos,
            aba: 7,
            escopo: Escopo::default(),
        };
        let e = pagina.preencher("@e6", "segredo-sintetico").unwrap_err();
        assert!(matches!(e, ErroNavegador::FirefoxFalhou(_)));
        assert!(!format!("{e:?}").contains("segredo-sintetico"));
        canal.encerrar();
    }

    #[test]
    fn valor_nulo_da_extensao_e_none_e_resposta_sem_valor_e_saida_invalida() {
        assert_eq!(
            valor_da_resposta(&json!({"ok": true, "valor": null})),
            Ok(None)
        );
        assert_eq!(
            valor_da_resposta(&json!({"ok": true, "valor": "x"})),
            Ok(Some("x".into()))
        );
        assert_eq!(
            valor_da_resposta(&json!({"ok": true})),
            Err(ErroNavegador::SaidaInvalida)
        );
    }

    // ── NW-A.7: a lista e "Todos os sites" vão em todo pedido de aba ──

    fn cfg_com(dominios: &[&str], todos: bool) -> Config {
        Config {
            ligado: true,
            dominios: dominios.iter().map(|d| d.to_string()).collect(),
            todos_sites: todos,
            ..Default::default()
        }
    }

    #[test]
    fn todo_pedido_de_aba_leva_a_lista_e_todos_sites_da_config() {
        let canal = falso::Canal::novo(falso::Estado {
            linhas: vec!["@e1 [heading] \"Oi\"".into()],
            ..Default::default()
        });
        let pagina = PaginaFirefox::abrir(
            &canal.pedidos,
            "https://exemplo.com/",
            &cfg_com(&["exemplo.com", "outro.org"], true),
        )
        .unwrap();
        pagina.url_atual().unwrap();
        pagina.snapshot().unwrap();
        pagina.fechar();
        let quadros = canal.quadros();
        let tipos: Vec<&str> = quadros
            .iter()
            .map(|q| q["tipo"].as_str().unwrap())
            .collect();
        assert_eq!(tipos, ["abrir", "url", "snapshot", "fechar"]);
        for q in &quadros {
            assert_eq!(
                q["dominios"],
                json!(["exemplo.com", "outro.org"]),
                "{}",
                q["tipo"]
            );
            assert_eq!(q["todos"], true, "{}", q["tipo"]);
        }
        canal.encerrar();

        // Sem "Todos os sites", o quadro leva `todos: false` e a mesma lista.
        let canal = falso::Canal::novo(falso::Estado::default());
        let pagina = PaginaFirefox::abrir(
            &canal.pedidos,
            "https://exemplo.com/",
            &cfg_com(&["exemplo.com"], false),
        )
        .unwrap();
        pagina.fechar();
        let quadros = canal.quadros();
        assert_eq!(quadros[0]["dominios"], json!(["exemplo.com"]));
        assert_eq!(quadros[0]["todos"], false);
        canal.encerrar();
    }

    #[test]
    fn recusa_de_dominio_ou_permissao_da_extensao_vira_texto_fixo_sem_endereco() {
        for (codigo, texto) in [
            (
                "dominio_fora_da_lista",
                "o site não está na lista de domínios permitidos nos Ajustes; o Lumen não agiu",
            ),
            (
                "sem_permissao",
                "o Firefox não deu permissão para este site; permita os sites na página da extensão do Lumen",
            ),
        ] {
            let e = erro_da_extensao(
                &json!({"ok": false, "erro": codigo, "url": "https://segredo-sintetico.test/?a=b"}),
            );
            assert_eq!(e, ErroNavegador::FirefoxFalhou(texto.into()), "{codigo}");
            assert!(!format!("{e:?}").contains("segredo-sintetico"), "{codigo}");
        }
    }
}

/// Um cliente falso da extensão: responde os pedidos sobre uma página de mentira (linhas de snapshot, valores,
/// atributos e efeitos de clique) e guarda cada quadro recebido. Só para os testes do Lumen; a extensão real
/// (`firefox-extension/acao.js`) recusa o campo protegido, e este falso faz o mesmo.
#[cfg(test)]
pub(crate) mod falso {
    use super::*;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    use tokio::sync::mpsc::unbounded_channel;

    pub enum Efeito {
        Linha(String),
        Url(String),
    }

    #[derive(Default)]
    pub struct Estado {
        pub url: String,
        pub linhas: Vec<String>,
        pub valores: HashMap<String, String>,
        pub atributos: HashMap<(String, String), String>,
        pub efeitos: HashMap<String, Efeito>,
        /// O tipo de pedido que responde com o erro `lento`.
        pub falha_em: Option<&'static str>,
        /// O download sintético: o caminho que o falso grava e o conteúdo. Sem ele, o download falha.
        pub baixa: Option<(String, Vec<u8>)>,
        pub quadros: Vec<Value>,
    }

    pub struct Canal {
        pub pedidos: Arc<Pedidos>,
        pub estado: Arc<Mutex<Estado>>,
    }

    impl Canal {
        pub fn novo(estado: Estado) -> Canal {
            let estado = Arc::new(Mutex::new(estado));
            let pedidos = Arc::new(Pedidos::new());
            let (saida, mut fila) = unbounded_channel::<Value>();
            pedidos.cliente_entrou(saida);
            let (p, e) = (pedidos.clone(), estado.clone());
            std::thread::spawn(move || {
                while let Some(quadro) = fila.blocking_recv() {
                    let mut corpo = responder(&e, &quadro);
                    corpo["id"] = quadro["id"].clone();
                    p.receber(&corpo);
                }
            });
            Canal { pedidos, estado }
        }

        /// Os tipos de pedido recebidos, na ordem.
        pub fn tipos(&self) -> Vec<String> {
            self.quadros()
                .iter()
                .map(|q| q["tipo"].as_str().unwrap_or("").to_string())
                .collect()
        }

        pub fn quadros(&self) -> Vec<Value> {
            self.estado.lock().unwrap().quadros.clone()
        }

        /// Encerra o cliente: a thread de resposta termina e os pedidos em curso falham.
        pub fn encerrar(self) {
            self.pedidos.cliente_saiu();
        }
    }

    fn responder(estado: &Mutex<Estado>, q: &Value) -> Value {
        let mut e = estado.lock().unwrap();
        e.quadros.push(q.clone());
        let tipo = q["tipo"].as_str().unwrap_or("").to_string();
        let ref_id = q["ref"].as_str().unwrap_or("").to_string();
        if e.falha_em == Some(tipo.as_str()) {
            return json!({"ok": false, "erro": "lento"});
        }
        match tipo.as_str() {
            "abrir" => {
                e.url = q["url"].as_str().unwrap_or("").to_string();
                json!({"ok": true, "aba": 7, "pronta": true})
            }
            "url" => json!({"ok": true, "url": e.url}),
            "esperar" => json!({"ok": true, "pronta": true}),
            "snapshot" => json!({"ok": true, "texto": e.linhas.join("\n")}),
            "fechar" => json!({"ok": true}),
            _ if !existe(&e.linhas, &ref_id) => {
                json!({"ok": false, "erro": "ref_desconhecida"})
            }
            "atributo" => {
                let nome = q["nome"].as_str().unwrap_or("").to_string();
                let valor = e.atributos.get(&(ref_id, nome)).cloned();
                json!({"ok": true, "valor": valor})
            }
            "valor" => json!({"ok": true, "valor": e.valores.get(&ref_id).cloned()}),
            "baixar" => match e.baixa.clone() {
                Some((caminho, conteudo)) if std::fs::write(&caminho, &conteudo).is_ok() => {
                    json!({"ok": true, "caminho": caminho, "bytes": conteudo.len()})
                }
                _ => json!({"ok": false, "erro": "interrompido"}),
            },
            "clicar" => {
                let efeito = match e.efeitos.get(&ref_id) {
                    Some(Efeito::Linha(l)) => Some((Some(l.clone()), None)),
                    Some(Efeito::Url(u)) => Some((None, Some(u.clone()))),
                    None => None,
                };
                if let Some((linha, url)) = efeito {
                    if let Some(l) = linha {
                        e.linhas.push(l);
                    }
                    if let Some(u) = url {
                        e.url = u;
                        e.linhas.push("@e90 [heading] \"Outra página\"".into());
                    }
                }
                json!({"ok": true})
            }
            "preencher" => {
                let protegido = e.atributos.get(&(ref_id.clone(), "type".into()))
                    == Some(&"password".to_string());
                if protegido {
                    return json!({"ok": false, "erro": "campo_protegido"});
                }
                let texto = q["texto"].as_str().unwrap_or("").to_string();
                e.valores.insert(ref_id, texto);
                json!({"ok": true})
            }
            _ => json!({"ok": false, "erro": "tipo_desconhecido"}),
        }
    }

    /// A referência existe no snapshot (`@eN [papel] ...`).
    fn existe(linhas: &[String], ref_id: &str) -> bool {
        linhas
            .iter()
            .any(|l| l.trim_start().split(' ').next() == Some(ref_id))
    }
}
