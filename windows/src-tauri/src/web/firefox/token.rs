//! Token do canal com o host do Firefox (NW-A.2): 32 bytes aleatórios, em hexadecimal, guardados no Credential
//! Manager sob `lumen-web-firefox` (o mesmo serviço de `secrets.rs`, mas com chave própria: o Hub nunca lê nem
//! grava este valor, por isso ele não entra em `KNOWN_KEYS`). Nunca vão a arquivo, a log, a mensagem de erro
//! nem à extensão. O host lê o mesmo item pelo mesmo nome.

use keyring::{Entry, Error};
use ring::rand::{SecureRandom, SystemRandom};

/// Serviço do Credential Manager: o mesmo de `secrets.rs`.
pub const SERVICO: &str = "fr.louisraille.coucou";
/// Nome do item do token. O host do Firefox (`firefox-host/src/pipe.rs`) usa o mesmo par.
pub const CHAVE: &str = "lumen-web-firefox";

/// Um token novo: 32 bytes do gerador do sistema (`ring`), em 64 letras hexadecimais.
pub fn gerar() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "o gerador de números aleatórios do sistema não respondeu".to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn entrada() -> Result<Entry, String> {
    Entry::new(SERVICO, CHAVE).map_err(|_| "o Credential Manager não abriu".to_string())
}

/// O token guardado, se houver. Qualquer falha de leitura vira `None`.
pub fn ler() -> Option<String> {
    entrada()
        .ok()?
        .get_password()
        .ok()
        .filter(|t| !t.is_empty())
}

/// O token guardado; se o item ainda não existe, gera e guarda um novo. Uma falha que não seja "item ausente"
/// aborta em vez de sobrescrever o token atual.
pub fn garantir() -> Result<String, String> {
    let entrada = entrada()?;
    match entrada.get_password() {
        Ok(token) if !token.is_empty() => Ok(token),
        Ok(_) | Err(Error::NoEntry) => {
            let token = gerar()?;
            entrada.set_password(&token).map_err(|_| {
                "não foi possível guardar o token no Credential Manager".to_string()
            })?;
            Ok(token)
        }
        Err(_) => Err("não foi possível ler o token no Credential Manager".to_string()),
    }
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn token_tem_64_hexadecimais_e_muda_a_cada_geracao() {
        let a = gerar().unwrap();
        let b = gerar().unwrap();
        assert_eq!(a.len(), 64);
        assert!(a
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_ne!(a, b);
    }
}
