//! API de memória compartilhada por e-mail, WhatsApp e ferramentas.
#[allow(unused_imports)]
pub use crate::proativo::memoria::{Duracao, Memoria, Origem};

pub mod hub {
    pub use crate::proativo::memoria_hub::*;
}
