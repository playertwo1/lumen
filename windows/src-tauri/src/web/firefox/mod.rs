//! Firefox (NW-A): o host nativo do Lumen, o registro que o Firefox lê, o canal autenticado com o host, a
//! leitura de páginas pela extensão (NW-A.4: `pedidos`, `pagina`, `ler`) e a conferência do arquivo baixado
//! (NW-A.6: `baixar`).

#[cfg(windows)]
pub mod registro;

// Canal e token (NW-A.2): nada liga o canal ainda. O Hub o liga na NW-A.8, com o Firefox escolhido.
#[cfg(windows)]
#[allow(dead_code)] // NW-A.8: o Hub liga o canal quando o dono escolhe o Firefox.
pub mod canal;
#[cfg(windows)]
#[allow(dead_code)] // NW-A.8: o Hub guarda e lê o token quando o canal ligar.
pub mod token;

pub mod baixar;
pub mod ler;
pub mod pagina;
pub mod pedidos;

use std::sync::{Arc, Mutex};

use pedidos::Pedidos;

/// O canal de pedidos que o Hub liga (NW-A.8). Enquanto nada o liga, a leitura pelo Firefox recusa com
/// "O Firefox não está conectado ao Lumen.".
static ATIVO: Mutex<Option<Arc<Pedidos>>> = Mutex::new(None);

pub fn canal_ativo() -> Option<Arc<Pedidos>> {
    ATIVO.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Liga os pedidos de um canal rodando (o Hub chama, na NW-A.8).
#[allow(dead_code)] // NW-A.8: o Hub liga o canal com o Firefox escolhido.
pub fn ativar(pedidos: Arc<Pedidos>) {
    *ATIVO.lock().unwrap_or_else(|e| e.into_inner()) = Some(pedidos);
}

/// Desliga os pedidos (o canal parou).
#[allow(dead_code)] // NW-A.8: o Hub desliga quando o canal para.
pub fn desativar() {
    *ATIVO.lock().unwrap_or_else(|e| e.into_inner()) = None;
}
