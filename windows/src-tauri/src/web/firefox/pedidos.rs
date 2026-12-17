//! Pedidos do Lumen à extensão do Firefox (NW-A.4), sem pipe: a fila de saída do cliente conectado e as
//! respostas esperadas, pelo `id`.
//!
//! - `pedir` manda `{"id":N,"tipo":"...",...}` ao cliente e espera a resposta com o mesmo `id`, até um prazo.
//!   É bloqueante (a `Pagina` é síncrona): quem chama precisa estar numa thread de bloqueio
//!   (`spawn_blocking`), nunca no runtime do tokio. O envio para o cliente é `send` sem espera, então o
//!   bloqueio fica só no recebimento da resposta.
//! - `receber` fecha só o pedido com o mesmo `id`; um `id` que não está esperando é ignorado.
//! - Quando o cliente sai, todos os pedidos em curso falham na hora (sem esperar o prazo).
//!
//! Nada daqui escreve em log nem guarda o conteúdo dos pedidos (URLs e textos de página passam por aqui).

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, MutexGuard};
use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::sync::mpsc::UnboundedSender;

/// Por que um pedido não virou resposta.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErroPedido {
    /// Nenhum cliente (a extensão) está conectado.
    SemCliente,
    /// A resposta não chegou no prazo.
    Prazo,
    /// O cliente saiu enquanto o pedido esperava.
    Desconectou,
}

#[derive(Default)]
pub struct Pedidos {
    saida: Mutex<Option<UnboundedSender<Value>>>,
    esperando: Mutex<HashMap<u64, mpsc::SyncSender<Value>>>,
    proximo: AtomicU64,
}

impl Pedidos {
    pub fn new() -> Pedidos {
        Pedidos::default()
    }

    /// Um cliente autenticado conectou: os pedidos passam a sair por `saida`.
    pub(super) fn cliente_entrou(&self, saida: UnboundedSender<Value>) {
        *travar(&self.saida) = Some(saida);
    }

    /// O cliente saiu: some a saída e cada pedido em curso falha agora.
    pub(super) fn cliente_saiu(&self) {
        travar(&self.saida).take();
        travar(&self.esperando).clear();
    }

    /// Guarda a resposta do cliente se o `id` for de um pedido em curso. Devolve `false` para os demais.
    pub(super) fn receber(&self, quadro: &Value) -> bool {
        let Some(id) = quadro.get("id").and_then(Value::as_u64) else {
            return false;
        };
        let Some(espera) = travar(&self.esperando).remove(&id) else {
            return false;
        };
        // Cabe uma resposta só; se já houver uma, o pedido já foi fechado.
        let _ = espera.try_send(quadro.clone());
        true
    }

    /// Manda `tipo` com os campos de `dados` ao cliente e espera a resposta do mesmo `id`.
    /// `dados` é um objeto; `id` e `tipo` do próprio pedido ganham de qualquer campo igual em `dados`.
    pub fn pedir(&self, tipo: &str, dados: Value, prazo: Duration) -> Result<Value, ErroPedido> {
        let id = self.proximo.fetch_add(1, Ordering::Relaxed);
        let mut quadro = Map::new();
        if let Value::Object(campos) = dados {
            quadro.extend(campos);
        }
        quadro.insert("id".into(), json!(id));
        quadro.insert("tipo".into(), json!(tipo));

        let (espera, resposta) = mpsc::sync_channel(1);
        travar(&self.esperando).insert(id, espera);
        let enviado = travar(&self.saida)
            .as_ref()
            .is_some_and(|saida| saida.send(Value::Object(quadro)).is_ok());
        if !enviado {
            travar(&self.esperando).remove(&id);
            return Err(ErroPedido::SemCliente);
        }
        match resposta.recv_timeout(prazo) {
            Ok(valor) => Ok(valor),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                travar(&self.esperando).remove(&id);
                Err(ErroPedido::Prazo)
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(ErroPedido::Desconectou),
        }
    }
}

/// Um trava que não entra em pânico se outra thread morreu com ela (o estado continua válido).
fn travar<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod testes {
    use super::*;
    use std::sync::Arc;
    use std::time::Instant;
    use tokio::sync::mpsc::unbounded_channel;

    /// Conecta um cliente falso e devolve a ponta que lê os pedidos.
    fn cliente(p: &Pedidos) -> tokio::sync::mpsc::UnboundedReceiver<Value> {
        let (tx, rx) = unbounded_channel();
        p.cliente_entrou(tx);
        rx
    }

    /// Roda `pedir` numa thread (como o `spawn_blocking` de quem chama) e devolve o resultado.
    fn pedir_em_thread(
        p: &Arc<Pedidos>,
        prazo: Duration,
    ) -> std::thread::JoinHandle<Result<Value, ErroPedido>> {
        let p = p.clone();
        std::thread::spawn(move || p.pedir("abrir", json!({"url": "https://exemplo.com/"}), prazo))
    }

    #[test]
    fn sem_cliente_o_pedido_falha_na_hora() {
        let p = Pedidos::new();
        let inicio = Instant::now();
        assert_eq!(
            p.pedir("ping", json!({}), Duration::from_secs(5)),
            Err(ErroPedido::SemCliente)
        );
        assert!(inicio.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn o_pedido_sai_com_id_e_tipo_e_a_resposta_do_mesmo_id_fecha_o_pedido() {
        let p = Arc::new(Pedidos::new());
        let mut rx = cliente(&p);
        let espera = pedir_em_thread(&p, Duration::from_secs(5));
        let enviado = rx.blocking_recv().unwrap();
        assert_eq!(enviado["tipo"], "abrir");
        assert_eq!(enviado["url"], "https://exemplo.com/");
        let id = enviado["id"].as_u64().unwrap();
        assert!(p.receber(&json!({"id": id, "ok": true, "aba": 7})));
        assert_eq!(
            espera.join().unwrap(),
            Ok(json!({"id": id, "ok": true, "aba": 7}))
        );
    }

    #[test]
    fn id_errado_e_ignorado_e_o_pedido_continua_esperando_o_certo() {
        let p = Arc::new(Pedidos::new());
        let mut rx = cliente(&p);
        let espera = pedir_em_thread(&p, Duration::from_secs(5));
        let id = rx.blocking_recv().unwrap()["id"].as_u64().unwrap();
        assert!(!p.receber(&json!({"id": id + 100, "ok": true})));
        assert!(!p.receber(&json!({"ok": true})));
        assert!(!p.receber(&json!({"id": "texto", "ok": true})));
        assert!(p.receber(&json!({"id": id, "ok": true})));
        assert_eq!(espera.join().unwrap(), Ok(json!({"id": id, "ok": true})));
    }

    #[test]
    fn resposta_repetida_do_mesmo_id_nao_fecha_outro_pedido() {
        let p = Arc::new(Pedidos::new());
        let mut rx = cliente(&p);
        let espera = pedir_em_thread(&p, Duration::from_secs(5));
        let id = rx.blocking_recv().unwrap()["id"].as_u64().unwrap();
        assert!(p.receber(&json!({"id": id, "ok": true})));
        assert!(!p.receber(&json!({"id": id, "ok": false})));
        assert!(espera.join().unwrap().is_ok());
    }

    #[test]
    fn prazo_estourado_falha_e_a_resposta_atrasada_e_ignorada() {
        let p = Pedidos::new();
        let mut rx = cliente(&p);
        let inicio = Instant::now();
        let r = p.pedir("snapshot", json!({"aba": 1}), Duration::from_millis(60));
        assert_eq!(r, Err(ErroPedido::Prazo));
        assert!(inicio.elapsed() >= Duration::from_millis(60));
        let id = rx.try_recv().unwrap()["id"].as_u64().unwrap();
        assert!(!p.receber(&json!({"id": id, "ok": true})));
    }

    #[test]
    fn cliente_que_sai_no_meio_derruba_o_pedido_sem_esperar_o_prazo() {
        let p = Arc::new(Pedidos::new());
        let mut rx = cliente(&p);
        let espera = pedir_em_thread(&p, Duration::from_secs(30));
        rx.blocking_recv().unwrap();
        let inicio = Instant::now();
        p.cliente_saiu();
        assert_eq!(espera.join().unwrap(), Err(ErroPedido::Desconectou));
        assert!(inicio.elapsed() < Duration::from_secs(5));
        assert_eq!(
            p.pedir("ping", json!({}), Duration::from_secs(1)),
            Err(ErroPedido::SemCliente)
        );
    }

    #[test]
    fn dados_nao_trocam_id_nem_tipo_do_pedido() {
        let p = Pedidos::new();
        let mut rx = cliente(&p);
        let _ = p.pedir(
            "url",
            json!({"id": 999, "tipo": "outro", "aba": 3}),
            Duration::from_millis(10),
        );
        let quadro = rx.try_recv().unwrap();
        assert_eq!(quadro["tipo"], "url");
        assert_ne!(quadro["id"], 999);
        assert_eq!(quadro["aba"], 3);
    }

    #[test]
    fn ids_crescem_a_cada_pedido() {
        let p = Pedidos::new();
        let mut rx = cliente(&p);
        for _ in 0..3 {
            let _ = p.pedir("ping", json!({}), Duration::from_millis(1));
        }
        let ids: Vec<u64> = (0..3)
            .map(|_| rx.try_recv().unwrap()["id"].as_u64().unwrap())
            .collect();
        assert!(ids.windows(2).all(|w| w[0] < w[1]));
    }
}
