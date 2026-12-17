//! Ponte com o Lumen (NW-A.2): abre o pipe do usuário, envia o token como primeiro quadro e repassa os
//! quadros nos dois sentidos entre a extensão (stdin/stdout) e o Lumen. Sem Lumen aberto, sem o token ou com
//! o prazo de 2 s estourado, responde `lumen fechado` e sai. O token nunca vai à extensão, a log nem a erro.

use std::fs::{File, OpenOptions};
use std::io::{self, Read};
use std::thread;
use std::time::{Duration, Instant};

use keyring::Entry;
use serde_json::{json, Value};
use windows::core::{HSTRING, PWSTR};
use windows::Win32::Foundation::{CloseHandle, LocalFree, HANDLE, HLOCAL};
use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
use windows::Win32::System::Pipes::WaitNamedPipeW;
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

use crate::quadro::{escrever_quadro, ler_quadro};

/// Serviço e nome do token no Credential Manager: os mesmos de `windows/src-tauri/src/web/firefox/token.rs`.
const SERVICO: &str = "fr.louisraille.coucou";
const CHAVE: &str = "lumen-web-firefox";
/// Prazo para o pipe aparecer e aceitar a conexão.
const PRAZO: Duration = Duration::from_secs(2);
/// `ERROR_PIPE_BUSY`: o servidor está ocupado com outro cliente; vale esperar de novo até o prazo.
const ERRO_PIPE_OCUPADO: i32 = 231;

/// A resposta que a extensão recebe quando o Lumen não atende.
pub fn lumen_fechado() -> Value {
    json!({"ok": false, "erro": "lumen fechado"})
}

/// Abre o canal com o Lumen e envia o token como primeiro quadro. `None` em qualquer falha.
pub fn abrir() -> Option<File> {
    let token = ler_token()?;
    let nome = nome_do_pipe()?;
    let mut pipe = conectar(&nome, PRAZO)?;
    escrever_quadro(&mut pipe, &json!({"token": token})).ok()?;
    Some(pipe)
}

/// Repassa quadros nos dois sentidos. A extensão manda pelo stdin; o Lumen responde pelo pipe, numa thread
/// própria. Quando qualquer lado fecha, o host avisa a extensão (se ainda puder) e sai.
pub fn ponte(entrada: &mut impl Read, mut pipe: File) {
    let Ok(mut do_lumen) = pipe.try_clone() else {
        let _ = escrever_quadro(&mut io::stdout(), &lumen_fechado());
        return;
    };
    thread::spawn(move || {
        while let Ok(Some(quadro)) = ler_quadro(&mut do_lumen) {
            if escrever_quadro(&mut io::stdout(), &quadro).is_err() {
                break;
            }
        }
        let _ = escrever_quadro(&mut io::stdout(), &lumen_fechado());
        std::process::exit(0);
    });
    while let Ok(Some(quadro)) = ler_quadro(entrada) {
        if escrever_quadro(&mut pipe, &quadro).is_err() {
            break;
        }
    }
}

/// O token guardado pelo Lumen. Falha de leitura ou item vazio vira `None`.
fn ler_token() -> Option<String> {
    Entry::new(SERVICO, CHAVE)
        .ok()?
        .get_password()
        .ok()
        .filter(|t| !t.is_empty())
}

/// `\\.\pipe\lumen-web-<SID>`: o mesmo nome que o Lumen cria (`web/firefox/canal.rs`).
fn nome_do_pipe() -> Option<String> {
    sid_do_usuario().map(|sid| format!(r"\\.\pipe\lumen-web-{sid}"))
}

/// Espera o pipe ficar disponível e o abre, até `prazo`. Sem o pipe (Lumen fechado), não espera.
fn conectar(nome: &str, prazo: Duration) -> Option<File> {
    let inicio = Instant::now();
    let caminho = HSTRING::from(nome);
    loop {
        let restante = prazo.checked_sub(inicio.elapsed())?;
        let ms = restante.as_millis().min(u32::MAX as u128) as u32;
        // Bloqueia até uma instância do pipe estar livre, ou até o prazo restante. Sem laço de sleep.
        unsafe {
            let _ = WaitNamedPipeW(&caminho, ms);
        }
        match OpenOptions::new().read(true).write(true).open(nome) {
            Ok(pipe) => return Some(pipe),
            Err(erro) if erro.raw_os_error() == Some(ERRO_PIPE_OCUPADO) => continue,
            Err(_) => return None,
        }
    }
}

/// O SID do usuário que roda o host (o mesmo do Lumen, que roda como o mesmo usuário).
fn sid_do_usuario() -> Option<String> {
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).ok()?;
        let sid = sid_do_token(token);
        let _ = CloseHandle(token);
        sid
    }
}

unsafe fn sid_do_token(token: HANDLE) -> Option<String> {
    let mut necessario = 0u32;
    let _ = GetTokenInformation(token, TokenUser, None, 0, &mut necessario);
    if necessario == 0 {
        return None;
    }
    let mut buf = vec![0u64; (necessario as usize).div_ceil(std::mem::size_of::<u64>())];
    GetTokenInformation(
        token,
        TokenUser,
        Some(buf.as_mut_ptr().cast()),
        necessario,
        &mut necessario,
    )
    .ok()?;
    let usuario = &*buf.as_ptr().cast::<TOKEN_USER>();
    let mut texto = PWSTR::null();
    ConvertSidToStringSidW(usuario.User.Sid, &mut texto).ok()?;
    let sid = texto.to_string().ok();
    let _ = LocalFree(Some(HLOCAL(texto.0 as *mut _)));
    sid
}

#[cfg(test)]
mod testes {
    use super::*;
    use std::time::Instant;

    #[test]
    fn nome_do_pipe_e_o_do_usuario() {
        let nome = nome_do_pipe().unwrap();
        assert!(nome.starts_with(r"\\.\pipe\lumen-web-S-1-"));
    }

    #[test]
    fn pipe_inexistente_desiste_no_prazo_sem_esperar_mais() {
        let nome = format!(
            r"\\.\pipe\lumen-web-teste-inexistente-{}",
            std::process::id()
        );
        let inicio = Instant::now();
        assert!(conectar(&nome, Duration::from_secs(2)).is_none());
        assert!(inicio.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn resposta_sem_lumen_nao_traz_detalhes() {
        assert_eq!(
            lumen_fechado(),
            json!({"ok": false, "erro": "lumen fechado"})
        );
    }
}
