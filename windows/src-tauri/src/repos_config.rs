//! Configuração dos ajudantes associada a repositórios GitHub.
//! Mantém o arquivo e as regras de serialização existentes em `ajudantes.json`.
#[path = "ajudantes/config.rs"]
pub mod config;
#[path = "ajudantes/pastas.rs"]
pub mod pastas;

pub use config::{limpar_repo, RepoConfig};

/// `2026-12-06T10:20:30Z` em milissegundos desde 1970. Qualquer outro formato é `None`.
pub fn iso_para_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 20
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
        || b[19] != b'Z'
    {
        return None;
    }
    let n = |a: usize, z: usize| s.get(a..z)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (
        n(0, 4)?,
        n(5, 7)?,
        n(8, 10)?,
        n(11, 13)?,
        n(14, 16)?,
        n(17, 19)?,
    );
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 60 {
        return None;
    }
    Some(((crate::tasks::model::days_from_civil(y, mo, d) * 24 + h) * 60 + mi) * 60_000 + se * 1000)
}
