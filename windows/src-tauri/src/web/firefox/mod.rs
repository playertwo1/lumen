//! Firefox (NW-A): o host nativo do Lumen e o registro que o Firefox lê. Só `registro` por enquanto:
//! o canal, a extensão e a leitura das páginas entram nas subetapas seguintes.

#[cfg(windows)]
pub mod registro;
