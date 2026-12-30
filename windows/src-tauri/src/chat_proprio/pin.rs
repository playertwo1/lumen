// O PIN do risco alto pelo WhatsApp (J7.5, D4). Criado e trocado só no PC. Guardado como hash com
// sal no Credential Manager, nunca o PIN. Nada aqui escreve em log.
//
// Função lenta: PBKDF2-HMAC-SHA256 do `ring` (já na árvore; nenhuma crate nova). 4 dígitos têm só
// 10 000 combinações, então a lentidão é defesa em profundidade e a proteção real é o bloqueio:
// 3 erros seguidos travam o risco alto pelo WhatsApp até o dono destravar no PC; o bloqueio também
// mora no Credential Manager, então reiniciar o Lumen não o apaga.

use std::num::NonZeroU32;

use ring::pbkdf2;
use ring::rand::{SecureRandom, SystemRandom};

pub const ITERATIONS: u32 = 310_000;
pub const MAX_FAILS: u8 = 3;
const SALT_LEN: usize = 16;
const OUT_LEN: usize = 32;
const ALGO: pbkdf2::Algorithm = pbkdf2::PBKDF2_HMAC_SHA256;

pub fn is_valid(pin: &str) -> bool {
    pin.len() == 4 && pin.bytes().all(|b| b.is_ascii_digit())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok())
        .collect()
}

/// `v1:iterações:sal:hash` (hexadecimal).
pub fn hash(pin: &str, iterations: u32) -> Result<String, String> {
    if !is_valid(pin) {
        return Err("O PIN tem 4 dígitos.".into());
    }
    let n = NonZeroU32::new(iterations).ok_or("iterações inválidas")?;
    let mut salt = [0u8; SALT_LEN];
    SystemRandom::new()
        .fill(&mut salt)
        .map_err(|_| "sem aleatoriedade do sistema".to_string())?;
    let mut out = [0u8; OUT_LEN];
    pbkdf2::derive(ALGO, n, &salt, pin.as_bytes(), &mut out);
    Ok(format!("v1:{iterations}:{}:{}", hex(&salt), hex(&out)))
}

/// Compara em tempo constante (`pbkdf2::verify`). Registro malformado nunca confere.
pub fn verify(record: &str, pin: &str) -> bool {
    if !is_valid(pin) {
        return false;
    }
    let mut parts = record.split(':');
    let (Some("v1"), Some(iter), Some(salt), Some(hashed), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return false;
    };
    let Some(n) = iter.parse::<u32>().ok().and_then(NonZeroU32::new) else {
        return false;
    };
    let (Some(salt), Some(hashed)) = (unhex(salt), unhex(hashed)) else {
        return false;
    };
    pbkdf2::verify(ALGO, n, &salt, pin.as_bytes(), &hashed).is_ok()
}

/// Onde o hash e o bloqueio moram (o Credential Manager em produção).
pub trait Vault {
    fn hash(&self) -> Option<String>;
    fn set_hash(&mut self, record: &str) -> Result<(), String>;
    fn clear_hash(&mut self) -> Result<(), String>;
    /// Erros seguidos e se está bloqueado.
    fn lock(&self) -> (u8, bool);
    fn set_lock(&mut self, fails: u8, locked: bool) -> Result<(), String>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Check {
    Ok,
    Wrong { left: u8 },
    Locked,
    NoPin,
}

pub fn has_pin(v: &dyn Vault) -> bool {
    v.hash().is_some()
}

pub fn is_locked(v: &dyn Vault) -> bool {
    v.lock().1
}

/// Confere um PIN recebido pelo WhatsApp. Bloqueado ou sem PIN, nada é conferido. Erro soma;
/// o terceiro bloqueia; acerto zera a contagem.
pub fn check(v: &mut dyn Vault, pin: &str) -> Check {
    let (fails, locked) = v.lock();
    if locked {
        return Check::Locked;
    }
    let Some(record) = v.hash() else {
        return Check::NoPin;
    };
    if verify(&record, pin) {
        if fails > 0 {
            let _ = v.set_lock(0, false);
        }
        return Check::Ok;
    }
    let fails = fails.saturating_add(1);
    if fails >= MAX_FAILS {
        // Se o cofre não gravar, o bloqueio vale na resposta mesmo assim.
        let _ = v.set_lock(MAX_FAILS, true);
        return Check::Locked;
    }
    let _ = v.set_lock(fails, false);
    Check::Wrong {
        left: MAX_FAILS - fails,
    }
}

/// Cria ou troca o PIN (só nos Ajustes do PC). Zera erros e desbloqueia.
pub fn set(v: &mut dyn Vault, pin: &str, iterations: u32) -> Result<(), String> {
    let record = hash(pin, iterations)?;
    v.set_hash(&record)?;
    v.set_lock(0, false)
}

pub fn remove(v: &mut dyn Vault) -> Result<(), String> {
    v.clear_hash()?;
    v.set_lock(0, false)
}

/// Desbloqueia no PC (Ajustes).
pub fn unlock(v: &mut dyn Vault) -> Result<(), String> {
    v.set_lock(0, false)
}

/// O Credential Manager de verdade (chaves internas, fora da webview).
pub struct CredVault;

const KEY_PIN: &str = "chat-proprio-pin";
const KEY_LOCK: &str = "chat-proprio-lock";

impl Vault for CredVault {
    fn hash(&self) -> Option<String> {
        crate::secrets::get_internal(KEY_PIN)
    }
    fn set_hash(&mut self, record: &str) -> Result<(), String> {
        crate::secrets::set_internal(KEY_PIN, record)
    }
    fn clear_hash(&mut self) -> Result<(), String> {
        crate::secrets::clear_internal(KEY_PIN)
    }
    fn lock(&self) -> (u8, bool) {
        // Cofre ilegível com PIN criado: fecha (bloqueado). Sem registro: zero erros.
        match crate::secrets::read_internal(KEY_LOCK) {
            Ok(Some(v)) => {
                let (n, l) = v.split_once(':').unwrap_or(("0", "0"));
                (n.parse().unwrap_or(0), l == "1")
            }
            Ok(None) => (0, false),
            Err(_) => (MAX_FAILS, true),
        }
    }
    fn set_lock(&mut self, fails: u8, locked: bool) -> Result<(), String> {
        if fails == 0 && !locked {
            return crate::secrets::clear_internal(KEY_LOCK);
        }
        crate::secrets::set_internal(KEY_LOCK, &format!("{fails}:{}", u8::from(locked)))
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// Cofre em memória e iterações baixas para os testes.
    #[derive(Default)]
    pub struct MemVault {
        pub record: Option<String>,
        pub fails: u8,
        pub locked: bool,
    }

    impl Vault for MemVault {
        fn hash(&self) -> Option<String> {
            self.record.clone()
        }
        fn set_hash(&mut self, record: &str) -> Result<(), String> {
            self.record = Some(record.to_string());
            Ok(())
        }
        fn clear_hash(&mut self) -> Result<(), String> {
            self.record = None;
            Ok(())
        }
        fn lock(&self) -> (u8, bool) {
            (self.fails, self.locked)
        }
        fn set_lock(&mut self, fails: u8, locked: bool) -> Result<(), String> {
            self.fails = fails;
            self.locked = locked;
            Ok(())
        }
    }

    pub const FAST: u32 = 1_000;

    pub fn vault_with(pin: &str) -> MemVault {
        let mut v = MemVault::default();
        set(&mut v, pin, FAST).unwrap();
        v
    }

    #[test]
    fn hash_has_salt_and_is_not_the_pin() {
        let a = hash("4821", FAST).unwrap();
        let b = hash("4821", FAST).unwrap();
        assert_ne!(a, b, "sal diferente");
        // O registro só tem versão, iterações, sal e hash. Procurar "4821" no texto falharia por
        // acaso (~1 em 700), porque o sal e o hash são 96 dígitos hexadecimais aleatórios.
        let parts: Vec<&str> = a.split(':').collect();
        assert_eq!(parts.len(), 4);
        assert_eq!(parts[..2], ["v1", "1000"]);
        let salt = unhex(parts[2]).expect("sal em hexadecimal");
        let hashed = unhex(parts[3]).expect("hash em hexadecimal");
        assert_eq!((salt.len(), hashed.len()), (SALT_LEN, OUT_LEN));
        let mut expected = [0u8; OUT_LEN];
        let iterations = NonZeroU32::new(FAST).unwrap();
        pbkdf2::derive(ALGO, iterations, &salt, b"4821", &mut expected);
        assert_eq!(hashed, expected, "só o PBKDF2 do PIN é guardado");
        assert!(verify(&a, "4821") && verify(&b, "4821"));
        assert!(!verify(&a, "4822"));
        assert!(!verify("lixo", "4821") && !verify("v1:0:aa:bb", "4821") && !verify(&a, "48 1"));
        assert!(hash("123", FAST).is_err() && hash("12a4", FAST).is_err());
    }

    #[test]
    fn three_wrong_pins_lock_and_stay_locked() {
        let mut v = vault_with("4821");
        assert_eq!(check(&mut v, "0000"), Check::Wrong { left: 2 });
        assert_eq!(check(&mut v, "1111"), Check::Wrong { left: 1 });
        assert_eq!(check(&mut v, "2222"), Check::Locked);
        // Bloqueado: nem o PIN certo vale.
        assert_eq!(check(&mut v, "4821"), Check::Locked);
        assert!(is_locked(&v));
        unlock(&mut v).unwrap();
        assert_eq!(check(&mut v, "4821"), Check::Ok);
    }

    #[test]
    fn a_right_pin_resets_the_count() {
        let mut v = vault_with("4821");
        assert_eq!(check(&mut v, "0000"), Check::Wrong { left: 2 });
        assert_eq!(check(&mut v, "4821"), Check::Ok);
        assert_eq!(check(&mut v, "0000"), Check::Wrong { left: 2 });
    }

    #[test]
    fn no_pin_never_passes() {
        let mut v = MemVault::default();
        assert_eq!(check(&mut v, "4821"), Check::NoPin);
        assert!(!has_pin(&v));
    }

    #[test]
    fn changing_the_pin_unlocks() {
        let mut v = vault_with("4821");
        for p in ["0000", "1111", "2222"] {
            check(&mut v, p);
        }
        assert!(is_locked(&v));
        set(&mut v, "9999", FAST).unwrap();
        assert!(!is_locked(&v));
        assert_eq!(check(&mut v, "9999"), Check::Ok);
        remove(&mut v).unwrap();
        assert_eq!(check(&mut v, "9999"), Check::NoPin);
    }
}
