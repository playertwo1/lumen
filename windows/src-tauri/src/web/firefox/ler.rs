//! A leitura de uma página pelo Firefox do dono (NW-A.4): abre uma aba em segundo plano, espera carregar,
//! confere o endereço em que ela parou (o mesmo `destino_permitido` do leitor do Agent Browser), lê o snapshot
//! e fecha a aba. A aba é fechada em qualquer desfecho (`Fechar`, com `Drop`), inclusive em erro.
//!
//! Chamada pela `leitura` depois da chave geral e da lista de domínios; o resultado tem o mesmo formato e o
//! mesmo registro de auditoria do leitor atual.

use serde_json::Value;

use super::pagina::{Fechar, PaginaFirefox};
use super::pedidos::Pedidos;
use crate::mochi::registry::ToolError;
use crate::web::autorizacao::{Alvo, Config};
use crate::web::leitura;
use crate::web::pagina::Pagina;

/// Lê `alvo` pela extensão do Firefox. Quem chama já conferiu a chave e o domínio do endereço pedido.
/// `bloqueios` e `detectar_corte_linha` são do radar; o chat passa a lista vazia e `false`.
pub fn executar(
    alvo: &Alvo,
    cfg: &Config,
    bloqueios: &[String],
    detectar_corte_linha: bool,
    pedidos: &Pedidos,
) -> Result<Value, ToolError> {
    let pagina = PaginaFirefox::abrir(pedidos, &alvo.url, cfg).map_err(leitura::erro)?;
    let _fechar = Fechar(&pagina);

    // Um redirecionamento logo no começo já pode ter levado a aba para fora da lista.
    let inicial = pagina.url_atual().map_err(leitura::erro)?;
    leitura::destino_permitido_com_bloqueios(&inicial, cfg, bloqueios)?;

    let apareceu = pagina.esperar_conteudo();
    let bruto = pagina.snapshot().map_err(leitura::erro)?;
    // O texto só sai daqui se a aba ainda está num site da lista (um redirecionamento atrasado não passa).
    let final_url = pagina.url_atual().map_err(leitura::erro)?;
    let final_alvo = leitura::destino_permitido_com_bloqueios(&final_url, cfg, bloqueios)?;
    leitura::montar_resultado(&final_alvo.url, &bruto, apareceu, detectar_corte_linha)
}

#[cfg(test)]
mod testes {
    use super::*;
    use crate::web::autorizacao::analisar_url;
    use serde_json::json;
    use std::sync::{Arc, Mutex};
    use tokio::sync::mpsc::unbounded_channel;

    const PAGINA: &str = "Page: Exemplo - Início\nURL: https://exemplo.com/\n\n@e1 [heading] \"Bem-vindo\"\n  [text] \"Texto sintetico da pagina.\"\n  @e2 [link] \"Documentacao\" href=\"https://exemplo.com/docs\"\n";

    /// Um cliente falso: responde cada pedido com o corpo que `responder` devolve para o tipo, e guarda a
    /// ordem dos tipos recebidos. Sem resposta para um tipo, o teste não o usa.
    struct Falso {
        pedidos: Arc<Pedidos>,
        tipos: Arc<Mutex<Vec<String>>>,
    }

    fn falso(responder: impl Fn(&str) -> Value + Send + 'static) -> Falso {
        let pedidos = Arc::new(Pedidos::new());
        let (saida, mut fila) = unbounded_channel::<Value>();
        pedidos.cliente_entrou(saida);
        let tipos = Arc::new(Mutex::new(Vec::new()));
        let (p, t) = (pedidos.clone(), tipos.clone());
        std::thread::spawn(move || {
            while let Some(quadro) = fila.blocking_recv() {
                let tipo = quadro["tipo"].as_str().unwrap_or("").to_string();
                t.lock().unwrap().push(tipo.clone());
                let mut corpo = responder(&tipo);
                corpo["id"] = quadro["id"].clone();
                p.receber(&corpo);
            }
        });
        Falso { pedidos, tipos }
    }

    /// A resposta de uma leitura que dá certo, com a aba parando em `url_final` e o snapshot `texto`.
    fn bom(
        url_final: &'static str,
        texto: &'static str,
    ) -> impl Fn(&str) -> Value + Send + 'static {
        move |tipo| match tipo {
            "abrir" => json!({"ok": true, "aba": 7}),
            "url" => json!({"ok": true, "url": url_final}),
            "esperar" => json!({"ok": true, "pronta": true}),
            "snapshot" => json!({"ok": true, "texto": texto}),
            _ => json!({"ok": true}),
        }
    }

    fn cfg() -> Config {
        Config {
            ligado: true,
            dominios: vec!["exemplo.com".into()],
            ..Default::default()
        }
    }

    fn alvo(url: &str) -> Alvo {
        analisar_url(url).unwrap()
    }

    fn tipos(f: &Falso) -> Vec<String> {
        f.tipos.lock().unwrap().clone()
    }

    #[test]
    fn le_a_pagina_com_a_fonte_e_fecha_a_aba_no_fim() {
        let f = falso(bom("https://www.exemplo.com/", PAGINA));
        let r = executar(
            &alvo("https://exemplo.com/inicio"),
            &cfg(),
            &[],
            false,
            &f.pedidos,
        )
        .unwrap();
        assert_eq!(r["fonte"], "https://www.exemplo.com/");
        assert_eq!(r["completo"], true);
        let texto = r["texto"].as_str().unwrap();
        assert!(texto.contains("Bem-vindo") && texto.contains("Documentacao"));
        assert!(!texto.contains("@e1") && !texto.contains("@e2"));
        assert_eq!(
            tipos(&f),
            vec!["abrir", "url", "esperar", "snapshot", "url", "fechar"]
        );
        f.pedidos.cliente_saiu();
    }

    #[test]
    fn erro_no_snapshot_ainda_fecha_a_aba() {
        let f = falso(|tipo| match tipo {
            "snapshot" => json!({"ok": false, "erro": "lento"}),
            _ => bom("https://exemplo.com/", PAGINA)(tipo),
        });
        let e = executar(
            &alvo("https://exemplo.com/"),
            &cfg(),
            &[],
            false,
            &f.pedidos,
        )
        .unwrap_err();
        assert!(matches!(e, ToolError::ExecutionFailed(_)), "{e:?}");
        assert_eq!(tipos(&f).last().map(String::as_str), Some("fechar"));
        f.pedidos.cliente_saiu();
    }

    #[test]
    fn redirecionamento_para_fora_nao_le_nada_e_fecha_a_aba() {
        let f = falso(bom("https://outro.org/login", PAGINA));
        let e = executar(
            &alvo("https://exemplo.com/"),
            &cfg(),
            &[],
            false,
            &f.pedidos,
        )
        .unwrap_err();
        assert!(
            matches!(&e, ToolError::PermissionDenied(m) if m.contains("redirecionou") && m.contains("não li nada")),
            "{e:?}"
        );
        let t = tipos(&f);
        assert!(
            !t.iter().any(|x| x == "snapshot" || x == "esperar"),
            "{t:?}"
        );
        assert_eq!(t.last().map(String::as_str), Some("fechar"));
        f.pedidos.cliente_saiu();
    }

    #[test]
    fn radar_para_no_bloqueio_antes_do_snapshot_e_marca_linha_cortada() {
        let f = falso(bom("https://sub.exemplo.com/", PAGINA));
        let bloqueios = ["sub.exemplo.com".to_string()];
        let e = executar(
            &alvo("https://exemplo.com/"),
            &cfg(),
            &bloqueios,
            true,
            &f.pedidos,
        )
        .unwrap_err();
        assert!(matches!(e, ToolError::PermissionDenied(_)), "{e:?}");
        assert_eq!(tipos(&f), vec!["abrir", "url", "fechar"]);
        f.pedidos.cliente_saiu();

        let longa: &'static str =
            Box::leak(format!("[text] {}\n", "a".repeat(700)).into_boxed_str());
        let f = falso(bom("https://exemplo.com/", longa));
        let r = executar(&alvo("https://exemplo.com/"), &cfg(), &[], true, &f.pedidos).unwrap();
        assert_eq!(r["completo"], false);
        f.pedidos.cliente_saiu();
    }

    #[test]
    fn redirecionamento_atrasado_durante_a_leitura_nao_devolve_o_texto() {
        // A aba parece estar no site da lista na primeira conferência e sai dele depois do snapshot.
        let contador = Arc::new(Mutex::new(0));
        let c = contador.clone();
        let f = falso(move |tipo| match tipo {
            "url" => {
                let mut n = c.lock().unwrap();
                *n += 1;
                let url = if *n == 1 {
                    "https://exemplo.com/"
                } else {
                    "https://outro.org/caixa"
                };
                json!({"ok": true, "url": url})
            }
            _ => bom("https://exemplo.com/", "@e1 [text] \"caixa sintetica\"\n")(tipo),
        });
        let e = executar(
            &alvo("https://exemplo.com/"),
            &cfg(),
            &[],
            false,
            &f.pedidos,
        )
        .unwrap_err();
        assert!(
            matches!(&e, ToolError::PermissionDenied(m) if m.contains("outro.org") && !m.contains("caixa sintetica")),
            "{e:?}"
        );
        assert_eq!(tipos(&f).last().map(String::as_str), Some("fechar"));
        f.pedidos.cliente_saiu();
    }

    #[test]
    fn rede_local_no_redirecionamento_e_recusada() {
        let f = falso(bom("http://127.0.0.1:9222/", PAGINA));
        let e = executar(
            &alvo("https://exemplo.com/"),
            &cfg(),
            &[],
            false,
            &f.pedidos,
        )
        .unwrap_err();
        assert!(matches!(e, ToolError::PermissionDenied(_)), "{e:?}");
        assert!(!tipos(&f).iter().any(|x| x == "snapshot"));
        f.pedidos.cliente_saiu();
    }

    #[test]
    fn falha_ao_abrir_nao_fecha_aba_porque_nao_ha_aba() {
        let f = falso(|tipo| match tipo {
            "abrir" => json!({"ok": false, "erro": "falha"}),
            _ => json!({"ok": true}),
        });
        let e = executar(
            &alvo("https://exemplo.com/"),
            &cfg(),
            &[],
            false,
            &f.pedidos,
        )
        .unwrap_err();
        assert!(matches!(e, ToolError::ExecutionFailed(_)), "{e:?}");
        assert_eq!(tipos(&f), vec!["abrir"]);
        f.pedidos.cliente_saiu();
    }

    #[test]
    fn sem_extensao_conectada_recusa_sem_nada_a_fechar() {
        let p = Pedidos::new();
        let e = executar(&alvo("https://exemplo.com/"), &cfg(), &[], false, &p).unwrap_err();
        assert!(
            matches!(&e, ToolError::PrerequisiteMissing(m) if m == "O Firefox não está conectado ao Lumen."),
            "{e:?}"
        );
    }

    #[test]
    fn a_guarda_fecha_a_aba_quando_sai_de_escopo() {
        let f = falso(bom("https://exemplo.com/", PAGINA));
        {
            let pagina = PaginaFirefox::abrir(&f.pedidos, "https://exemplo.com/", &cfg()).unwrap();
            let _fechar = Fechar(&pagina);
        }
        assert_eq!(tipos(&f), vec!["abrir", "fechar"]);
        f.pedidos.cliente_saiu();
    }
}
