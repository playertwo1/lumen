//! Ponte com o Lumen (NW-A.2): abre o pipe do usuário, envia o token como primeiro quadro e repassa os
//! quadros nos dois sentidos entre a extensão (stdin/stdout) e o Lumen. Sem Lumen aberto, sem o token ou com
//! o prazo de 2 s estourado, responde `lumen fechado` e sai. O token nunca vai à extensão, a log nem a erro.

use std::io::{self, Read, Write};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use keyring::Entry;
use serde_json::{json, Value};
use windows::core::{HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    CloseHandle, LocalFree, ERROR_BROKEN_PIPE, ERROR_HANDLE_EOF, ERROR_IO_PENDING, ERROR_PIPE_BUSY,
    GENERIC_READ, GENERIC_WRITE, HANDLE, HLOCAL, WIN32_ERROR,
};
use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, ReadFile, WriteFile, FILE_FLAG_OVERLAPPED, FILE_SHARE_NONE, OPEN_EXISTING,
};
use windows::Win32::System::Pipes::WaitNamedPipeW;
use windows::Win32::System::Threading::{CreateEventW, GetCurrentProcess, OpenProcessToken};
use windows::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};

use crate::quadro::{escrever_quadro, ler_quadro};

/// Serviço e nome do token no Credential Manager: os mesmos de `windows/src-tauri/src/web/firefox/token.rs`.
const SERVICO: &str = "fr.louisraille.coucou";
const CHAVE: &str = "lumen-web-firefox";
/// Prazo para o pipe aparecer e aceitar a conexão.
const PRAZO: Duration = Duration::from_secs(2);

/// Dono do `HANDLE` Win32 do pipe aberto com `FILE_FLAG_OVERLAPPED`. Fecha no `Drop`.
struct HandleSeguro(HANDLE);

// SAFETY: Um named pipe aberto com FILE_FLAG_OVERLAPPED aceita ReadFile e WriteFile concorrentes
// em threads distintas desde que cada direção use seu próprio OVERLAPPED e evento.
unsafe impl Send for HandleSeguro {}
unsafe impl Sync for HandleSeguro {}

impl Drop for HandleSeguro {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

/// Evento manual-reset exclusivo de uma direção (leitura ou escrita). Fecha no `Drop`.
struct EventoSeguro(HANDLE);

// SAFETY: Cada evento pertence a um único leitor ou escritor e só é usado com `&mut self`.
unsafe impl Send for EventoSeguro {}

impl EventoSeguro {
    fn novo() -> io::Result<Self> {
        let handle = unsafe { CreateEventW(None, true, false, PCWSTR::null()) }
            .map_err(erro_win32_para_io)?;
        Ok(Self(handle))
    }
}

impl Drop for EventoSeguro {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

/// Canal nomeado aberto em modo overlapped, pronto para autenticar e depois dividir em leitura e escrita.
pub struct Pipe {
    handle: Arc<HandleSeguro>,
    evento_leitura: EventoSeguro,
    evento_escrita: EventoSeguro,
}

impl Pipe {
    fn novo(handle: HANDLE) -> io::Result<Self> {
        // Envolve o handle imediatamente para garantir CloseHandle mesmo se CreateEventW falhar.
        let handle = Arc::new(HandleSeguro(handle));
        let evento_leitura = EventoSeguro::novo()?;
        let evento_escrita = EventoSeguro::novo()?;
        Ok(Self {
            handle,
            evento_leitura,
            evento_escrita,
        })
    }

    fn dividir(self) -> (LeitorPipe, EscritorPipe) {
        let leitor = LeitorPipe {
            handle: Arc::clone(&self.handle),
            evento: self.evento_leitura,
        };
        let escritor = EscritorPipe {
            handle: self.handle,
            evento: self.evento_escrita,
        };
        (leitor, escritor)
    }
}

impl Write for Pipe {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        escrever_overlapped(self.handle.0, self.evento_escrita.0, buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

struct LeitorPipe {
    handle: Arc<HandleSeguro>,
    evento: EventoSeguro,
}

impl Read for LeitorPipe {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        ler_overlapped(self.handle.0, self.evento.0, buf)
    }
}

struct EscritorPipe {
    handle: Arc<HandleSeguro>,
    evento: EventoSeguro,
}

impl Write for EscritorPipe {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        escrever_overlapped(self.handle.0, self.evento.0, buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// A resposta que a extensão recebe quando o Lumen não atende.
pub fn lumen_fechado() -> Value {
    json!({"ok": false, "erro": "lumen fechado"})
}

/// Abre o canal com o Lumen e envia o token como primeiro quadro. `None` em qualquer falha.
pub fn abrir() -> Option<Pipe> {
    let token = ler_token()?;
    let nome = nome_do_pipe()?;
    let mut pipe = conectar(&nome, PRAZO)?;
    escrever_quadro(&mut pipe, &json!({"token": token})).ok()?;
    Some(pipe)
}

/// Repassa quadros nos dois sentidos. A extensão manda pelo stdin; o Lumen responde pelo pipe, numa thread
/// própria. Quando qualquer lado fecha, o host avisa a extensão (se ainda puder) e sai.
pub fn ponte(entrada: &mut impl Read, pipe: Pipe) {
    let _ = repassar(entrada, io::stdout(), pipe, |saida| {
        let _ = escrever_quadro(saida, &lumen_fechado());
        std::process::exit(0);
    });
}

fn repassar<S>(
    entrada: &mut impl Read,
    mut saida: S,
    pipe: Pipe,
    ao_fechar_lumen: impl FnOnce(&mut S) + Send + 'static,
) -> thread::JoinHandle<()>
where
    S: Write + Send + 'static,
{
    let (mut do_lumen, mut para_lumen) = pipe.dividir();
    let leitor = thread::spawn(move || {
        while let Ok(Some(quadro)) = ler_quadro(&mut do_lumen) {
            if escrever_quadro(&mut saida, &quadro).is_err() {
                break;
            }
        }
        ao_fechar_lumen(&mut saida);
    });
    while let Ok(Some(quadro)) = ler_quadro(entrada) {
        if escrever_quadro(&mut para_lumen, &quadro).is_err() {
            break;
        }
    }
    leitor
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

/// Espera o pipe ficar disponível e o abre com `FILE_FLAG_OVERLAPPED`, até `prazo`.
/// Sem o pipe (Lumen fechado), não espera.
fn conectar(nome: &str, prazo: Duration) -> Option<Pipe> {
    let inicio = Instant::now();
    let caminho = HSTRING::from(nome);
    loop {
        let restante = prazo.checked_sub(inicio.elapsed())?;
        let ms = restante.as_millis().min(u32::MAX as u128) as u32;
        // Bloqueia até uma instância do pipe estar livre, ou até o prazo restante. Sem laço de sleep.
        unsafe {
            let _ = WaitNamedPipeW(&caminho, ms);
        }
        let resultado = unsafe {
            CreateFileW(
                &caminho,
                (GENERIC_READ | GENERIC_WRITE).0,
                FILE_SHARE_NONE,
                None,
                OPEN_EXISTING,
                FILE_FLAG_OVERLAPPED,
                None,
            )
        };
        match resultado {
            Ok(handle) => return Pipe::novo(handle).ok(),
            Err(erro) if eh_erro_win32(&erro, ERROR_PIPE_BUSY) => continue,
            Err(_) => return None,
        }
    }
}

fn ler_overlapped(handle: HANDLE, evento: HANDLE, buf: &mut [u8]) -> io::Result<usize> {
    if buf.is_empty() {
        return Ok(0);
    }
    let limite = buf.len().min(u32::MAX as usize);
    let mut overlapped = OVERLAPPED {
        hEvent: evento,
        ..Default::default()
    };
    let inicio = unsafe {
        ReadFile(
            handle,
            Some(&mut buf[..limite]),
            None,
            Some(&mut overlapped),
        )
    };
    match finalizar_overlapped(handle, &overlapped, inicio) {
        Ok(n) => Ok(n),
        Err(erro) if eh_fim_de_pipe(&erro) => Ok(0),
        Err(erro) => Err(erro_win32_para_io(erro)),
    }
}

fn escrever_overlapped(handle: HANDLE, evento: HANDLE, buf: &[u8]) -> io::Result<usize> {
    if buf.is_empty() {
        return Ok(0);
    }
    let limite = buf.len().min(u32::MAX as usize);
    let mut overlapped = OVERLAPPED {
        hEvent: evento,
        ..Default::default()
    };
    let inicio = unsafe { WriteFile(handle, Some(&buf[..limite]), None, Some(&mut overlapped)) };
    finalizar_overlapped(handle, &overlapped, inicio).map_err(erro_win32_para_io)
}

fn finalizar_overlapped(
    handle: HANDLE,
    overlapped: &OVERLAPPED,
    inicio: windows::core::Result<()>,
) -> windows::core::Result<usize> {
    match inicio {
        Ok(()) => {}
        Err(erro) if eh_erro_win32(&erro, ERROR_IO_PENDING) => {}
        Err(erro) => return Err(erro),
    }
    let mut transferidos = 0u32;
    unsafe { GetOverlappedResult(handle, overlapped, &mut transferidos, true) }?;
    Ok(transferidos as usize)
}

fn eh_erro_win32(erro: &windows::core::Error, esperado: WIN32_ERROR) -> bool {
    WIN32_ERROR::from_error(erro) == Some(esperado)
}

fn eh_fim_de_pipe(erro: &windows::core::Error) -> bool {
    eh_erro_win32(erro, ERROR_BROKEN_PIPE) || eh_erro_win32(erro, ERROR_HANDLE_EOF)
}

fn erro_win32_para_io(erro: windows::core::Error) -> io::Error {
    match WIN32_ERROR::from_error(&erro) {
        Some(codigo) => io::Error::from_raw_os_error(codigo.0 as i32),
        None => io::Error::from_raw_os_error(erro.code().0),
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
    use std::sync::mpsc;
    use std::time::Instant;
    use windows::Win32::Foundation::ERROR_PIPE_CONNECTED;
    use windows::Win32::Storage::FileSystem::PIPE_ACCESS_DUPLEX;
    use windows::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_TYPE_BYTE, PIPE_WAIT,
    };
    use windows::Win32::System::IO::CancelIoEx;

    struct EscritorCanal(mpsc::Sender<Vec<u8>>);

    impl Write for EscritorCanal {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0
                .send(buf.to_vec())
                .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "canal fechado"))?;
            Ok(buf.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    struct LeitorCanal {
        rx: mpsc::Receiver<Vec<u8>>,
        atual: Vec<u8>,
        pos: usize,
    }

    impl Read for LeitorCanal {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if buf.is_empty() {
                return Ok(0);
            }
            while self.pos >= self.atual.len() {
                match self.rx.recv() {
                    Ok(dados) => {
                        self.atual = dados;
                        self.pos = 0;
                    }
                    Err(_) => return Ok(0),
                }
            }
            let n = (self.atual.len() - self.pos).min(buf.len());
            buf[..n].copy_from_slice(&self.atual[self.pos..self.pos + n]);
            self.pos += n;
            Ok(n)
        }
    }

    fn canal_bytes() -> (EscritorCanal, LeitorCanal) {
        let (tx, rx) = mpsc::channel();
        (
            EscritorCanal(tx),
            LeitorCanal {
                rx,
                atual: Vec::new(),
                pos: 0,
            },
        )
    }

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

    #[test]
    fn ponte_envia_e_recebe_nos_dois_sentidos_com_leitura_bloqueada() {
        let nome = format!(r"\\.\pipe\lumen-web-teste-duplex-{}", std::process::id());
        let caminho = HSTRING::from(&nome);

        let evento_conexao = EventoSeguro::novo().expect("evento de conexão");
        let mut ov_conexao = OVERLAPPED {
            hEvent: evento_conexao.0,
            ..Default::default()
        };

        let servidor_handle = unsafe {
            CreateNamedPipeW(
                &caminho,
                PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                1,
                64 * 1024,
                64 * 1024,
                0,
                None,
            )
        };
        assert!(!servidor_handle.is_invalid(), "CreateNamedPipeW falhou");
        let servidor = Pipe::novo(servidor_handle).expect("eventos do servidor");

        // Inicia a aceitação overlapped antes de conectar o cliente.
        let inicio_conexao = unsafe { ConnectNamedPipe(servidor.handle.0, Some(&mut ov_conexao)) };

        let cliente = conectar(&nome, Duration::from_secs(2)).expect("cliente conecta no pipe");

        match inicio_conexao {
            Ok(()) => {}
            Err(erro) if eh_erro_win32(&erro, ERROR_PIPE_CONNECTED) => {}
            Err(erro) if eh_erro_win32(&erro, ERROR_IO_PENDING) => {
                let mut transferidos = 0u32;
                unsafe {
                    GetOverlappedResult(servidor.handle.0, &ov_conexao, &mut transferidos, true)
                }
                .expect("servidor aceita cliente");
            }
            Err(erro) => panic!("ConnectNamedPipe falhou: {erro}"),
        }

        let (mut srv_leitor, mut srv_escritor) = servidor.dividir();
        let handle_cliente = Arc::clone(&cliente.handle);
        let (mut para_entrada, mut entrada) = canal_bytes();
        let (saida, mut da_saida) = canal_bytes();

        let ponte_thread = thread::spawn(move || repassar(&mut entrada, saida, cliente, |_| {}));

        // 1) Cliente envia enquanto a thread leitora já está bloqueada em ReadFile no pipe.
        escrever_quadro(&mut para_entrada, &json!({"tipo": "ping"})).unwrap();
        assert_eq!(
            ler_quadro(&mut srv_leitor).unwrap(),
            Some(json!({"tipo": "ping"}))
        );

        // 2) Servidor responde e acorda a thread leitora.
        escrever_quadro(&mut srv_escritor, &json!({"tipo": "pong"})).unwrap();
        assert_eq!(
            ler_quadro(&mut da_saida).unwrap(),
            Some(json!({"tipo": "pong"}))
        );

        // 3) Segundo ciclo: garante que a leitura seguinte volta a bloquear sem travar a escrita.
        thread::sleep(Duration::from_millis(20));
        escrever_quadro(&mut para_entrada, &json!({"id": 1, "ok": true})).unwrap();
        assert_eq!(
            ler_quadro(&mut srv_leitor).unwrap(),
            Some(json!({"id": 1, "ok": true}))
        );
        escrever_quadro(&mut srv_escritor, &json!({"id": 2, "cmd": "url"})).unwrap();
        assert_eq!(
            ler_quadro(&mut da_saida).unwrap(),
            Some(json!({"id": 2, "cmd": "url"}))
        );

        // Encerra o laço de escrita, cancela qualquer ReadFile pendente e aguarda as threads.
        drop(para_entrada);
        let leitor_thread = ponte_thread.join().expect("thread principal da ponte");
        unsafe {
            let _ = CancelIoEx(handle_cliente.0, None);
        }
        drop(srv_escritor);
        drop(srv_leitor);
        leitor_thread.join().expect("thread leitora da ponte");
    }
}
