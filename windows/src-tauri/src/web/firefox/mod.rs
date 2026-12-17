//! Firefox (NW-A): o host nativo do Lumen, o registro que o Firefox lê, o canal autenticado com o host, a leitura
//! de páginas pela extensão (NW-A.4: `pedidos`, `pagina`, `ler`), a conferência do arquivo baixado (NW-A.6:
//! `baixar`) e a ligação com o Hub (NW-A.8: `conexao` liga o canal, `estado` diz em que pé está).

#[cfg(windows)]
pub mod registro;

#[cfg(windows)]
pub mod canal;
#[cfg(windows)]
pub mod token;

pub mod baixar;
pub mod conexao;
pub mod estado;
pub mod ler;
pub mod pagina;
pub mod pedidos;

use std::sync::{Arc, Mutex};

use pedidos::Pedidos;

/// Os pedidos do canal que roda (o Hub liga com `ativar`). Enquanto nada o liga, a leitura pelo Firefox recusa com
/// "O Firefox não está conectado ao Lumen.".
static ATIVO: Mutex<Option<Arc<Pedidos>>> = Mutex::new(None);

pub fn canal_ativo() -> Option<Arc<Pedidos>> {
    ATIVO.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Liga os pedidos de um canal rodando (o Hub, ao conectar, e a partida do Lumen).
pub fn ativar(pedidos: Arc<Pedidos>) {
    *ATIVO.lock().unwrap_or_else(|e| e.into_inner()) = Some(pedidos);
}

/// Desliga os pedidos (o canal parou e o Hub percebeu).
pub fn desativar() {
    *ATIVO.lock().unwrap_or_else(|e| e.into_inner()) = None;
}
