//! O estado da conexão com o Firefox que o Hub mostra (NW-A.8). Decidido aqui, a partir do canal, do processo
//! `firefox.exe` e do `ping` que a extensão responde. Só leitura: nada é aberto, gravado nem enviado para fora.
//!
//! - `desligado`: o dono ainda não conectou (sem canal ativo).
//! - `firefox_fechado`: nenhum `firefox.exe` roda. Checagem só de leitura; o `ping` nem é mandado.
//! - `sem_extensao`: o Firefox roda, mas nenhuma extensão do Lumen respondeu ao `ping` no prazo.
//! - `sem_permissao`: a extensão respondeu, mas o Firefox não deu a permissão da lista (ou de "Todos os sites").
//! - `conectado`: o `ping` voltou com `permitido: true`.
//!
//! O `ping` é bloqueante (`Pedidos::pedir`): quem chama roda numa thread de bloqueio (`spawn_blocking`).

use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};

use super::pedidos::{ErroPedido, Pedidos};
use crate::web::autorizacao::Config;

/// Prazo do `ping`: a extensão responde quase na hora; sem resposta em 2 s, a conexão não está pronta.
pub const PRAZO_PING: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Estado {
    Desligado,
    Conectado,
    SemExtensao,
    SemPermissao,
    FirefoxFechado,
}

/// Decide o estado. `firefox_aberto` é a checagem de processo, passada por quem chama (no teste, um valor fixo).
/// Sem canal, nada é checado nem enviado. Com o Firefox fechado, o `ping` nem sai.
pub fn consultar_com(
    canal: Option<&Pedidos>,
    firefox_aberto: impl FnOnce() -> bool,
    config: &Config,
) -> Estado {
    let Some(pedidos) = canal else {
        return Estado::Desligado;
    };
    if !firefox_aberto() {
        return Estado::FirefoxFechado;
    }
    let dados = json!({"dominios": config.dominios, "todos": config.todos_sites});
    estado_da_resposta(pedidos.pedir("ping", dados, PRAZO_PING))
}

/// O mapeamento do `ping` para o estado (puro). Só `ok: true` com `permitido: true` é conectado; uma resposta sem
/// `ok` ou um erro conta como extensão que não respondeu.
pub fn estado_da_resposta(resposta: Result<Value, ErroPedido>) -> Estado {
    match resposta {
        Ok(v) if v.get("ok") == Some(&Value::Bool(true)) => {
            if v.get("permitido") == Some(&Value::Bool(true)) {
                Estado::Conectado
            } else {
                Estado::SemPermissao
            }
        }
        _ => Estado::SemExtensao,
    }
}

/// O processo `firefox.exe` está rodando? Só leitura da lista de processos (nada é aberto).
pub fn firefox_aberto() -> bool {
    crate::platform::process_running("firefox.exe")
}

#[cfg(test)]
mod testes {
    use super::*;
    use std::sync::Arc;
    use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};

    /// Conecta um cliente falso (a extensão) e devolve a ponta que lê os pedidos.
    fn cliente(p: &Pedidos) -> UnboundedReceiver<Value> {
        let (tx, rx) = unbounded_channel();
        p.cliente_entrou(tx);
        rx
    }

    fn com_sites() -> Config {
        Config {
            dominios: vec!["exemplo.com".to_string()],
            ..Config::default()
        }
    }

    /// Uma extensão falsa que responde ao `ping` com `resposta` (o campo `id` vem do pedido).
    fn extensao_responde(p: &Arc<Pedidos>, mut rx: UnboundedReceiver<Value>, resposta: Value) {
        let p = p.clone();
        std::thread::spawn(move || {
            let pedido = rx.blocking_recv().unwrap();
            assert_eq!(pedido["tipo"], "ping");
            let mut quadro = resposta;
            quadro["id"] = pedido["id"].clone();
            assert!(p.receber(&quadro));
        });
    }

    #[test]
    fn sem_canal_o_estado_e_desligado_e_nada_e_checado() {
        let estado = consultar_com(
            None,
            || panic!("sem canal não olha o Firefox"),
            &com_sites(),
        );
        assert_eq!(estado, Estado::Desligado);
    }

    #[test]
    fn firefox_fechado_responde_sem_mandar_ping() {
        let p = Pedidos::new();
        let mut rx = cliente(&p);
        let estado = consultar_com(Some(&p), || false, &com_sites());
        assert_eq!(estado, Estado::FirefoxFechado);
        assert!(
            rx.try_recv().is_err(),
            "nenhum ping sai com o Firefox fechado"
        );
    }

    #[test]
    fn ping_com_permissao_da_lista_e_conectado_e_leva_a_lista() {
        let p = Arc::new(Pedidos::new());
        let rx = cliente(&p);
        // A extensão recebe a lista do Lumen no ping (dominios e todos).
        let (tx, recebidos) = std::sync::mpsc::channel::<Value>();
        let p2 = p.clone();
        std::thread::spawn(move || {
            let mut rx = rx;
            let pedido = rx.blocking_recv().unwrap();
            tx.send(pedido.clone()).unwrap();
            p2.receber(&json!({"id": pedido["id"], "ok": true, "permitido": true}));
        });
        let estado = consultar_com(Some(&p), || true, &com_sites());
        assert_eq!(estado, Estado::Conectado);
        let enviado = recebidos.recv().unwrap();
        assert_eq!(enviado["dominios"], json!(["exemplo.com"]));
        assert_eq!(enviado["todos"], json!(false));
    }

    #[test]
    fn ping_sem_permissao_responde_sem_permissao() {
        let p = Arc::new(Pedidos::new());
        extensao_responde(&p, cliente(&p), json!({"ok": true, "permitido": false}));
        assert_eq!(
            consultar_com(Some(&p), || true, &com_sites()),
            Estado::SemPermissao
        );
    }

    #[test]
    fn sem_extensao_conectada_o_ping_falha_na_hora_e_o_estado_e_sem_extensao() {
        // Canal ativo, Firefox aberto, mas nenhuma extensão conectou: o pedido falha sem esperar o prazo.
        let p = Pedidos::new();
        let inicio = std::time::Instant::now();
        assert_eq!(
            consultar_com(Some(&p), || true, &com_sites()),
            Estado::SemExtensao
        );
        assert!(inicio.elapsed() < PRAZO_PING);
    }

    #[test]
    fn o_mapeamento_do_ping_e_puro() {
        assert_eq!(
            estado_da_resposta(Ok(json!({"ok": true, "permitido": true}))),
            Estado::Conectado
        );
        assert_eq!(
            estado_da_resposta(Ok(json!({"ok": true, "permitido": false}))),
            Estado::SemPermissao
        );
        // Resposta sem o campo novo (extensão antiga) conta como sem permissão, não como conectada.
        assert_eq!(
            estado_da_resposta(Ok(json!({"ok": true}))),
            Estado::SemPermissao
        );
        assert_eq!(
            estado_da_resposta(Ok(json!({"ok": false, "erro": "falha"}))),
            Estado::SemExtensao
        );
        assert_eq!(
            estado_da_resposta(Err(ErroPedido::Prazo)),
            Estado::SemExtensao
        );
        assert_eq!(
            estado_da_resposta(Err(ErroPedido::Desconectou)),
            Estado::SemExtensao
        );
    }

    #[test]
    fn os_nomes_do_estado_sao_os_que_o_hub_espera() {
        let nomes: Vec<String> = [
            Estado::Desligado,
            Estado::Conectado,
            Estado::SemExtensao,
            Estado::SemPermissao,
            Estado::FirefoxFechado,
        ]
        .iter()
        .map(|e| {
            serde_json::to_value(e)
                .unwrap()
                .as_str()
                .unwrap()
                .to_string()
        })
        .collect();
        assert_eq!(
            nomes,
            [
                "desligado",
                "conectado",
                "sem_extensao",
                "sem_permissao",
                "firefox_fechado"
            ]
        );
    }
}
