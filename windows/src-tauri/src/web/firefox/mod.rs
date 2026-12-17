//! Firefox (NW-A): o host nativo do Lumen, o registro que o Firefox lê e o canal autenticado com o host.
//! A extensão e a leitura das páginas entram nas subetapas seguintes.

#[cfg(windows)]
pub mod registro;

// Canal e token (NW-A.2): nada liga o canal ainda. O Hub o liga na NW-A.8, com o Firefox escolhido.
#[cfg(windows)]
#[allow(dead_code)] // NW-A.8: o Hub liga o canal quando o dono escolhe o Firefox.
pub mod canal;
#[cfg(windows)]
#[allow(dead_code)] // NW-A.8: o Hub guarda e lê o token quando o canal ligar.
pub mod token;
