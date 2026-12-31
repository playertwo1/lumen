//! Configuração dos ajudantes associada a repositórios GitHub.
//! Mantém o arquivo e as regras de serialização existentes em `ajudantes.json`.
#[path = "ajudantes/config.rs"]
pub mod config;

pub use config::{limpar_repo, RepoConfig};
