//! lumen-firefox-host: o host de Native Messaging que o Firefox inicia para a extensão do Lumen.
//!
//! NW-A.1 só responde `ping`. Lê quadros da entrada padrão, responde na saída padrão e sai quando
//! a entrada fecha (o Firefox fecha quando a extensão desconecta). Sem rede, sem arquivos, sem log
//! do conteúdo. O canal com o Lumen (pipe autenticado) entra na NW-A.2.
//!
//! Como o `coucou-hook`, é um programa de console (sem `windows_subsystem`): o Firefox entrega os
//! stdio pelos pipes dele, e o processo não tem janela.

mod quadro;

use std::io::{self, Read, Write};

use quadro::{escrever_quadro, ler_quadro, Erro};
use serde_json::{json, Value};

const VERSAO: &str = env!("CARGO_PKG_VERSION");

fn main() {
    let entrada = io::stdin();
    let saida = io::stdout();
    match atender(&mut entrada.lock(), &mut saida.lock()) {
        Ok(()) => std::process::exit(0),
        Err(erro) => {
            eprintln!("lumen-firefox-host: {erro}");
            std::process::exit(1);
        }
    }
}

/// Atende quadros até a entrada acabar. Erro de quadro ou de saída encerra o laço.
fn atender(entrada: &mut impl Read, saida: &mut impl Write) -> Result<(), Erro> {
    while let Some(pedido) = ler_quadro(entrada)? {
        escrever_quadro(saida, &responder(&pedido))?;
    }
    Ok(())
}

fn responder(pedido: &Value) -> Value {
    match pedido.get("tipo").and_then(Value::as_str) {
        Some("ping") => json!({"ok": true, "versao": VERSAO}),
        _ => json!({"ok": false, "erro": "tipo desconhecido"}),
    }
}

#[cfg(test)]
mod testes {
    use super::*;
    use std::io::Cursor;

    fn conversa(pedidos: &[Value]) -> Vec<Value> {
        let mut fio = Vec::new();
        for pedido in pedidos {
            escrever_quadro(&mut fio, pedido).unwrap();
        }
        let mut saida = Vec::new();
        atender(&mut Cursor::new(fio), &mut saida).unwrap();
        let mut leitor = Cursor::new(saida);
        let mut respostas = Vec::new();
        while let Some(valor) = ler_quadro(&mut leitor).unwrap() {
            respostas.push(valor);
        }
        respostas
    }

    #[test]
    fn ping_responde_ok_com_a_versao() {
        let respostas = conversa(&[json!({"tipo": "ping"})]);
        assert_eq!(respostas, vec![json!({"ok": true, "versao": VERSAO})]);
    }

    #[test]
    fn tipo_desconhecido_responde_erro_e_segue() {
        let respostas = conversa(&[
            json!({"tipo": "outra-coisa"}),
            json!({"sem": "tipo"}),
            json!({"tipo": "ping"}),
        ]);
        assert_eq!(
            respostas[0],
            json!({"ok": false, "erro": "tipo desconhecido"})
        );
        assert_eq!(
            respostas[1],
            json!({"ok": false, "erro": "tipo desconhecido"})
        );
        assert_eq!(respostas[2], json!({"ok": true, "versao": VERSAO}));
    }

    #[test]
    fn entrada_vazia_nao_responde_nada() {
        assert!(conversa(&[]).is_empty());
    }

    #[test]
    fn quadro_invalido_encerra_com_erro() {
        let mut entrada = Cursor::new(vec![2u8, 0, 0, 0, b'{']);
        let mut saida = Vec::new();
        let erro = atender(&mut entrada, &mut saida).unwrap_err();
        assert!(matches!(erro, Erro::Truncado));
        assert!(saida.is_empty());
    }
}
