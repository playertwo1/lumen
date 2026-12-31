// Armazenamento cifrado local compartilhado (`proativo::memoria` e `whatsapp::store`):
// cifra AES-256-GCM da crate `ring`, codificação hexadecimal de chaves de 32 bytes e
// provisionamento de chave no Credential Manager com verificação de releitura.
//
// Layout em disco: `magic (8 bytes) | nonce (12 bytes) | texto cifrado + tag (16 bytes)`.
// O `magic` também entra como dado autenticado (AAD) da cifra.
// Nada daqui vai para log: nem texto em claro, nem chave, nem payload decifrado.
// Também guarda `hash_id`, o id opaco de SHA-256 que o resto do app usa (é o único hash compartilhado).

use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::rand::{SecureRandom, SystemRandom};

/// Tamanho do nonce de 96 bits usado no AES-256-GCM.
pub const NONCE_LEN: usize = ring::aead::NONCE_LEN;

/// Id opaco e estável: prefixo, `-` e os 8 primeiros bytes (16 hex) do SHA-256 da semente.
/// Não guarda a semente; serve para ids de avisos, fila e tela que não podem trazer texto do usuário.
pub fn hash_id(prefix: &str, seed: &str) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, seed.as_bytes());
    let hex: String = digest.as_ref()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("{prefix}-{hex}")
}

/// Cifra `plain` com AES-256-GCM, nonce aleatório novo de 12 bytes e `magic` como prefixo e AAD.
pub fn seal(magic: &[u8; 8], key: &[u8; 32], plain: &[u8]) -> Option<Vec<u8>> {
    let mut nonce = [0u8; NONCE_LEN];
    SystemRandom::new().fill(&mut nonce).ok()?;
    let sealing = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).ok()?);
    let mut buffer = plain.to_vec();
    sealing
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(magic),
            &mut buffer,
        )
        .ok()?;
    let mut out = Vec::with_capacity(magic.len() + NONCE_LEN + buffer.len());
    out.extend_from_slice(magic);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&buffer);
    Some(out)
}

/// Abre um arquivo selado por `seal`, validando o prefixo `magic`, o tamanho mínimo e a tag GCM.
pub fn open_sealed(magic: &[u8; 8], key: &[u8; 32], file: &[u8]) -> Option<Vec<u8>> {
    let rest = file.strip_prefix(magic.as_slice())?;
    if rest.len() < NONCE_LEN + AES_256_GCM.tag_len() {
        return None;
    }
    let (nonce, cipher) = rest.split_at(NONCE_LEN);
    let opening = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).ok()?);
    let mut buffer = cipher.to_vec();
    let plain = opening
        .open_in_place(
            Nonce::try_assume_unique_for_key(nonce).ok()?,
            Aad::from(magic),
            &mut buffer,
        )
        .ok()?;
    Some(plain.to_vec())
}

/// Codifica uma chave de 32 bytes em hexadecimal minúsculo (64 caracteres).
pub fn encode_key(key: &[u8; 32]) -> String {
    key.iter().map(|b| format!("{b:02x}")).collect()
}

/// Decodifica uma chave hexadecimal de exatos 64 dígitos ASCII hexadecimais.
pub fn decode_key(hex: &str) -> Option<[u8; 32]> {
    if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

/// Carrega uma chave já guardada ou gera 32 bytes aleatórios somente quando `read` devolve
/// `Ok(None)`, grava com `write` e só aceita a chave se a releitura devolver os mesmos bytes.
/// Quando o cofre está trancado ou com erro (`Err`), devolve `None` sem criar chave nova.
pub fn load_or_create_key_with<R, W>(mut read: R, mut write: W) -> Option<[u8; 32]>
where
    R: FnMut() -> Result<Option<[u8; 32]>, String>,
    W: FnMut(&[u8; 32]) -> Result<(), String>,
{
    match read() {
        Ok(Some(key)) => Some(key),
        Ok(None) => {
            let mut key = [0u8; 32];
            SystemRandom::new().fill(&mut key).ok()?;
            write(&key).ok()?;
            (read().ok().flatten() == Some(key)).then_some(key)
        }
        Err(_) => None,
    }
}

/// Carrega ou cria (com releitura verificada) uma chave interna no Credential Manager via `secrets`.
pub fn load_or_create_internal_key(key_name: &str) -> Option<[u8; 32]> {
    load_or_create_key_with(
        || match crate::secrets::read_internal(key_name)? {
            None => Ok(None),
            Some(hex) => decode_key(&hex)
                .map(Some)
                .ok_or_else(|| "chave guardada inválida".to_string()),
        },
        |key| crate::secrets::set_internal(key_name, &encode_key(key)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    const MAGIC_A: &[u8; 8] = b"LUMENME1";
    const MAGIC_B: &[u8; 8] = b"LUMENPS1";
    const KEY_A: [u8; 32] = [0x11; 32];
    const KEY_B: [u8; 32] = [0x22; 32];

    #[test]
    fn seal_and_open_roundtrip_and_layout() {
        let plain = b"payload sintetico de teste para o cofre";
        let sealed = seal(MAGIC_A, &KEY_A, plain).expect("seal deve funcionar");

        assert!(sealed.starts_with(MAGIC_A));
        assert_eq!(
            sealed.len(),
            MAGIC_A.len() + NONCE_LEN + plain.len() + AES_256_GCM.tag_len()
        );
        assert!(
            !String::from_utf8_lossy(&sealed).contains("payload sintetico"),
            "texto em claro não pode aparecer no arquivo selado"
        );
        assert_eq!(open_sealed(MAGIC_A, &KEY_A, &sealed), Some(plain.to_vec()));

        // Também funciona com payload vazio.
        let empty = seal(MAGIC_B, &KEY_B, b"").expect("seal vazio deve funcionar");
        assert_eq!(
            empty.len(),
            MAGIC_B.len() + NONCE_LEN + AES_256_GCM.tag_len()
        );
        assert_eq!(open_sealed(MAGIC_B, &KEY_B, &empty), Some(Vec::new()));
    }

    #[test]
    fn seal_generates_unique_nonces() {
        let plain = b"mesmo conteudo";
        let a = seal(MAGIC_A, &KEY_A, plain).unwrap();
        let b = seal(MAGIC_A, &KEY_A, plain).unwrap();
        let nonce_range = MAGIC_A.len()..MAGIC_A.len() + NONCE_LEN;

        assert_eq!(&a[..MAGIC_A.len()], MAGIC_A.as_slice());
        assert_eq!(&b[..MAGIC_A.len()], MAGIC_A.as_slice());
        assert_ne!(a[nonce_range.clone()], b[nonce_range]);
        assert_ne!(a, b);
    }

    #[test]
    fn open_sealed_rejects_wrong_key_wrong_magic_tampered_or_truncated() {
        let plain = b"dado protegido";
        let sealed = seal(MAGIC_A, &KEY_A, plain).unwrap();

        // Chave errada.
        assert_eq!(open_sealed(MAGIC_A, &KEY_B, &sealed), None);

        // Cabeçalho (magic) errado.
        assert_eq!(open_sealed(MAGIC_B, &KEY_A, &sealed), None);

        // Mesmo trocando o prefixo no arquivo, o AAD original não confere.
        let mut swapped_magic = sealed.clone();
        swapped_magic[..8].copy_from_slice(MAGIC_B);
        assert_eq!(open_sealed(MAGIC_B, &KEY_A, &swapped_magic), None);

        // Texto cifrado / tag adulterado.
        let mut tampered_tag = sealed.clone();
        let last = tampered_tag.len() - 1;
        tampered_tag[last] ^= 0xFF;
        assert_eq!(open_sealed(MAGIC_A, &KEY_A, &tampered_tag), None);

        // Nonce adulterado.
        let mut tampered_nonce = sealed.clone();
        tampered_nonce[MAGIC_A.len()] ^= 0x01;
        assert_eq!(open_sealed(MAGIC_A, &KEY_A, &tampered_nonce), None);

        // Entradas curtas ou truncadas.
        assert_eq!(open_sealed(MAGIC_A, &KEY_A, b""), None);
        assert_eq!(open_sealed(MAGIC_A, &KEY_A, MAGIC_A), None);
        let too_short = [MAGIC_A.as_slice(), &[0u8; NONCE_LEN + 15]].concat();
        assert_eq!(open_sealed(MAGIC_A, &KEY_A, &too_short), None);
    }

    #[test]
    fn encode_and_decode_key_hex_codec() {
        let mut key = [0u8; 32];
        for (i, b) in key.iter_mut().enumerate() {
            *b = i as u8 * 7;
        }
        let hex = encode_key(&key);
        assert_eq!(hex.len(), 64);
        assert!(hex
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
        assert_eq!(decode_key(&hex), Some(key));
        assert_eq!(decode_key(&hex.to_uppercase()), Some(key));

        // Entradas inválidas.
        assert_eq!(decode_key(""), None);
        assert_eq!(decode_key("abc"), None);
        assert_eq!(decode_key(&"ab".repeat(31)), None);
        assert_eq!(decode_key(&"ab".repeat(33)), None);
        assert_eq!(decode_key(&"zz".repeat(32)), None);
        assert_eq!(decode_key(&format!("+{}", "a".repeat(63))), None);
        assert_eq!(decode_key(&format!("é{}", "a".repeat(62))), None);
    }

    #[test]
    fn load_or_create_key_with_returns_existing_without_writing() {
        let writes = Cell::new(0usize);
        let key = load_or_create_key_with(
            || Ok(Some(KEY_A)),
            |_| {
                writes.set(writes.get() + 1);
                Ok(())
            },
        );
        assert_eq!(key, Some(KEY_A));
        assert_eq!(writes.get(), 0);
    }

    #[test]
    fn load_or_create_key_with_creates_and_verifies_readback_when_absent() {
        let stored: RefCell<Option<[u8; 32]>> = RefCell::new(None);
        let writes = Cell::new(0usize);
        let created = load_or_create_key_with(
            || Ok(*stored.borrow()),
            |k| {
                writes.set(writes.get() + 1);
                *stored.borrow_mut() = Some(*k);
                Ok(())
            },
        );
        let created = created.expect("deve criar e confirmar por releitura");
        assert_eq!(writes.get(), 1);
        assert_eq!(*stored.borrow(), Some(created));
        assert_eq!(encode_key(&created).len(), 64);
    }

    #[test]
    fn load_or_create_key_with_returns_none_when_locked_without_writing() {
        let writes = Cell::new(0usize);
        let key = load_or_create_key_with(
            || Err("cofre trancado".to_string()),
            |_| {
                writes.set(writes.get() + 1);
                Ok(())
            },
        );
        assert_eq!(key, None);
        assert_eq!(writes.get(), 0);
    }

    #[test]
    fn load_or_create_key_with_rejects_write_failure_and_readback_mismatch() {
        // Falha ao gravar.
        assert_eq!(
            load_or_create_key_with(|| Ok(None), |_| Err("falha ao gravar".to_string())),
            None
        );

        // Releitura devolve None (o cofre não persistiu).
        assert_eq!(load_or_create_key_with(|| Ok(None), |_| Ok(())), None);

        // Releitura devolve outra chave.
        let calls = Cell::new(0usize);
        assert_eq!(
            load_or_create_key_with(
                || {
                    let n = calls.get();
                    calls.set(n + 1);
                    if n == 0 {
                        Ok(None)
                    } else {
                        Ok(Some(KEY_B))
                    }
                },
                |_| Ok(()),
            ),
            None
        );

        // Releitura falha com erro.
        let calls = Cell::new(0usize);
        assert_eq!(
            load_or_create_key_with(
                || {
                    let n = calls.get();
                    calls.set(n + 1);
                    if n == 0 {
                        Ok(None)
                    } else {
                        Err("erro na releitura".to_string())
                    }
                },
                |_| Ok(()),
            ),
            None
        );
    }
}
