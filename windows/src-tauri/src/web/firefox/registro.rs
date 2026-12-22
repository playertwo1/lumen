//! Registro do host do Firefox (NW-A.1): o manifesto em `%LOCALAPPDATA%\Lumen\firefox\lumen_web.json`
//! e o valor padrão de `HKCU\Software\Mozilla\NativeMessagingHosts\lumen_web` apontando para ele.
//!
//! `registrar` é do clique "Conectar ao Firefox" (NW-A.8, só pelo Hub). `registrado` é só leitura: a partida do
//! Lumen a usa para decidir se liga o canal sem UI.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::json;
use windows::core::{HSTRING, PCWSTR};
#[cfg(test)]
use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
use windows::Win32::Foundation::ERROR_SUCCESS;
#[cfg(test)]
use windows::Win32::System::Registry::RegDeleteTreeW;
use windows::Win32::System::Registry::{
    RegCloseKey, RegOpenKeyExW, RegSetKeyValueW, HKEY, HKEY_CURRENT_USER, KEY_READ, REG_SZ,
};

/// Nome do host, como a extensão o chama (`runtime.connectNative("lumen_web")`).
const NOME_HOST: &str = "lumen_web";
/// Subchave do Firefox para hosts nativos (HKCU).
const SUBCHAVE_FIREFOX: &str = r"Software\Mozilla\NativeMessagingHosts\lumen_web";
/// ID fixo da extensão: só ela pode falar com o host (`allowed_extensions`).
pub const EXTENSAO_ID: &str = "lumen-web@playertwo1.github.io";

/// Grava o manifesto e o valor da chave apontando para ele. Devolve o caminho do manifesto. Repetir é seguro.
pub fn registrar(caminho_host: &Path) -> Result<PathBuf, String> {
    registrar_em(&pasta_padrao()?, SUBCHAVE_FIREFOX, caminho_host)
}

/// O host já está registrado (a chave do Firefox existe). Só leitura: nada é gravado.
pub fn registrado() -> bool {
    chave_existe(SUBCHAVE_FIREFOX)
}

fn pasta_padrao() -> Result<PathBuf, String> {
    let local = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .ok_or_else(|| "LOCALAPPDATA não definido".to_string())?;
    Ok(local.join("Lumen").join("firefox"))
}

/// Versão com a pasta e a subchave como parâmetros, para os testes usarem valores temporários.
fn registrar_em(pasta: &Path, subchave: &str, caminho_host: &Path) -> Result<PathBuf, String> {
    if !caminho_host.is_absolute() {
        return Err("o caminho do host precisa ser absoluto".to_string());
    }
    let caminho_texto = caminho_host
        .to_str()
        .ok_or_else(|| "o caminho do host não é texto válido".to_string())?;
    let manifesto = json!({
        "name": NOME_HOST,
        "description": "Lumen",
        "path": caminho_texto,
        "type": "stdio",
        "allowed_extensions": [EXTENSAO_ID],
    });
    let corpo = serde_json::to_vec_pretty(&manifesto).map_err(|e| e.to_string())?;

    fs::create_dir_all(pasta).map_err(|e| format!("pasta do manifesto: {e}"))?;
    let arquivo = pasta.join(format!("{NOME_HOST}.json"));
    fs::write(&arquivo, corpo).map_err(|e| format!("manifesto do Firefox: {e}"))?;

    let caminho_manifesto = arquivo
        .to_str()
        .ok_or_else(|| "o caminho do manifesto não é texto válido".to_string())?;
    gravar_padrao(subchave, caminho_manifesto)?;
    Ok(arquivo)
}

#[cfg(test)]
fn remover_em(pasta: &Path, subchave: &str) -> Result<(), String> {
    apagar_arvore(subchave)?;
    match fs::remove_file(pasta.join(format!("{NOME_HOST}.json"))) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("manifesto do Firefox: {e}")),
    }
}

/// Valor padrão (REG_SZ, UTF-16 com nulo final) em HKCU. Cria a subchave e as pais se faltarem.
fn gravar_padrao(subchave: &str, valor: &str) -> Result<(), String> {
    let caminho = HSTRING::from(subchave);
    let dados: Vec<u8> = valor
        .encode_utf16()
        .chain(Some(0))
        .flat_map(u16::to_le_bytes)
        .collect();
    unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            &caminho,
            PCWSTR::null(),
            REG_SZ.0,
            Some(dados.as_ptr().cast()),
            dados.len() as u32,
        )
        .ok()
        .map_err(|e| format!("registro do Firefox: {e}"))
    }
}

/// A subchave existe? Só leitura (abre com acesso de leitura e fecha logo).
fn chave_existe(subchave: &str) -> bool {
    let caminho = HSTRING::from(subchave);
    let mut chave = HKEY::default();
    let codigo = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, &caminho, None, KEY_READ, &mut chave) };
    if codigo == ERROR_SUCCESS {
        unsafe {
            let _ = RegCloseKey(chave);
        }
        true
    } else {
        false
    }
}

/// Apaga a subchave e tudo dentro dela. Não apaga a pai (`NativeMessagingHosts`), que é compartilhada.
#[cfg(test)]
fn apagar_arvore(subchave: &str) -> Result<(), String> {
    let caminho = HSTRING::from(subchave);
    let codigo = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, &caminho) };
    if codigo == ERROR_SUCCESS || codigo == ERROR_FILE_NOT_FOUND {
        return Ok(());
    }
    codigo.ok().map_err(|e| format!("registro do Firefox: {e}"))
}

#[cfg(test)]
mod testes {
    use super::*;
    use windows::Win32::System::Registry::{RegGetValueW, RRF_RT_REG_SZ};

    const SUBCHAVE_TESTE: &str = r"Software\Mozilla\NativeMessagingHosts\lumen_web_teste";
    /// Outra chave: os testes rodam em paralelo e cada um apaga a sua.
    const SUBCHAVE_RECUSA: &str = r"Software\Mozilla\NativeMessagingHosts\lumen_web_teste_recusa";

    /// Apaga o que o teste criou, mesmo se uma asserção falhar.
    struct Limpeza(PathBuf, &'static str);
    impl Drop for Limpeza {
        fn drop(&mut self) {
            let _ = remover_em(&self.0, self.1);
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn valor_padrao(subchave: &str) -> Option<String> {
        let caminho = HSTRING::from(subchave);
        let mut tamanho: u32 = 0;
        unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                &caminho,
                PCWSTR::null(),
                RRF_RT_REG_SZ,
                None,
                None,
                Some(&mut tamanho),
            )
            .ok()
            .ok()?;
        }
        let mut buf = vec![0u16; tamanho as usize / 2 + 1];
        let mut tamanho_lido = (buf.len() * 2) as u32;
        unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                &caminho,
                PCWSTR::null(),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr().cast()),
                Some(&mut tamanho_lido),
            )
            .ok()
            .ok()?;
        }
        let texto = String::from_utf16_lossy(&buf);
        Some(texto.trim_end_matches('\0').to_string())
    }

    #[test]
    fn grava_confere_e_remove_sem_sobras() {
        let pasta = std::env::temp_dir().join(format!("lumen-nwa1-{}", std::process::id()));
        let _limpeza = Limpeza(pasta.clone(), SUBCHAVE_TESTE);
        let host = pasta.join("lumen-firefox-host.exe");

        let manifesto = registrar_em(&pasta, SUBCHAVE_TESTE, &host).unwrap();

        let texto = fs::read_to_string(&manifesto).unwrap();
        let json: serde_json::Value = serde_json::from_str(&texto).unwrap();
        assert_eq!(json["name"], "lumen_web");
        assert_eq!(json["type"], "stdio");
        assert_eq!(json["path"], host.to_str().unwrap());
        assert_eq!(json["allowed_extensions"], json!([EXTENSAO_ID]));
        assert_eq!(valor_padrao(SUBCHAVE_TESTE).as_deref(), manifesto.to_str());

        remover_em(&pasta, SUBCHAVE_TESTE).unwrap();
        assert!(!manifesto.exists());
        assert!(!chave_existe(SUBCHAVE_TESTE));
        // Remover de novo, sem nada, não é erro.
        remover_em(&pasta, SUBCHAVE_TESTE).unwrap();
    }

    #[test]
    fn caminho_relativo_do_host_e_recusado() {
        let pasta = std::env::temp_dir().join(format!("lumen-nwa1-rel-{}", std::process::id()));
        let _limpeza = Limpeza(pasta.clone(), SUBCHAVE_RECUSA);
        let erro = registrar_em(&pasta, SUBCHAVE_RECUSA, Path::new("lumen-firefox-host.exe"));
        assert!(erro.is_err());
        assert!(!pasta.join("lumen_web.json").exists());
        assert!(!chave_existe(SUBCHAVE_RECUSA));
    }
}
