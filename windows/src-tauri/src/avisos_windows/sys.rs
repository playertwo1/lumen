// Avisos do Windows: o lado do Windows. Três coisas, todas sem laço de consulta:
//
// - o ouvinte (UserNotificationListener): quem pode ler os avisos e a lista deles;
// - o vigia da pasta de notificações: o Lumen não é um app empacotado, então o Windows não dispara
//   NotificationChanged para ele. O Windows escreve em %LOCALAPPDATA%\Microsoft\Windows\Notifications
//   (wpndatabase.db e wpndatabase.db-wal) quando mostra um aviso; um ReadDirectoryChangesW preso
//   numa espera do sistema (0 % de CPU parado) acorda o Lumen, que então relê a lista e compara os ids;
// - a sessão: bloqueio e desbloqueio da tela (WTS) e o estado "não perturbe" (SHQueryUserNotificationState).
//
// A ideia de vigiar wpndatabase.db* e depois chamar GetNotificationsAsync vem do WindowsNoticeSource.cs
// e do WindowsNoticeDatabase.cs do BrimDeck (Apache-2.0). Aqui é reescrito em Rust com o Win32 direto,
// sem a leitura periódica nem o banco SQLite dele.

#[cfg(windows)]
pub use imp::*;
#[cfg(not(windows))]
pub use stub::*;

/// O que o Windows entregou de um aviso. O texto fica só na memória.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cru {
    /// Id do aviso mais a hora de criação: o Windows reaproveita ids.
    pub chave: String,
    pub app_id: String,
    pub app_nome: String,
    pub titulo: String,
    pub corpo: String,
    pub em_ms: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Acesso {
    /// O Windows ainda não perguntou ao dono.
    NaoPerguntado,
    Permitido,
    Negado,
    /// Esta máquina não tem o recurso (Linux, ou um Windows sem ele).
    Indisponivel,
}

impl Acesso {
    pub fn codigo(self) -> &'static str {
        match self {
            Acesso::NaoPerguntado => "unspecified",
            Acesso::Permitido => "allowed",
            Acesso::Negado => "denied",
            Acesso::Indisponivel => "unavailable",
        }
    }
}

/// Os 100 ns desde 1601 (DateTime do WinRT) em milissegundos Unix.
pub fn ms_unix(universal_time: i64) -> i64 {
    universal_time / 10_000 - 11_644_473_600_000
}

/// O código de SHQueryUserNotificationState em "o que impede de aparecer".
pub fn ocupado_do_codigo(codigo: i32) -> Option<&'static str> {
    match codigo {
        2 | 3 => Some("tela-cheia"),
        4 => Some("apresentacao"),
        6 => Some("nao-perturbe"),
        _ => None,
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, OnceLock};
    use std::thread::JoinHandle;

    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_IO_PENDING, HANDLE, HWND, LPARAM, LRESULT, WAIT_OBJECT_0,
        WPARAM,
    };
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, ReadDirectoryChangesW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED,
        FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE,
        FILE_NOTIFY_INFORMATION, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        OPEN_EXISTING,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::RemoteDesktop::{
        WTSRegisterSessionNotification, WTSUnRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
    };
    use windows::Win32::System::Threading::{
        CreateEventW, SetEvent, WaitForMultipleObjects, INFINITE,
    };
    use windows::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows::Win32::UI::Shell::SHQueryUserNotificationState;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
        RegisterClassW, TranslateMessage, HWND_MESSAGE, MSG, WINDOW_EX_STYLE, WINDOW_STYLE,
        WM_WTSSESSION_CHANGE, WNDCLASSW,
    };
    use windows::UI::Notifications::Management::{
        UserNotificationListener, UserNotificationListenerAccessStatus,
    };
    use windows::UI::Notifications::{KnownNotificationBindings, NotificationKinds};

    fn traduz(status: UserNotificationListenerAccessStatus) -> Acesso {
        if status == UserNotificationListenerAccessStatus::Allowed {
            Acesso::Permitido
        } else if status == UserNotificationListenerAccessStatus::Denied {
            Acesso::Negado
        } else {
            Acesso::NaoPerguntado
        }
    }

    pub fn acesso() -> Acesso {
        match UserNotificationListener::Current().and_then(|l| l.GetAccessStatus()) {
            Ok(status) => traduz(status),
            Err(_) => Acesso::Indisponivel,
        }
    }

    /// Pede o acesso ao Windows. Só o primeiro pedido abre a janelinha do sistema; depois o Windows
    /// responde com a escolha anterior (que se muda em Configurações → Privacidade → Notificações).
    /// Volta na hora; `pronto` roda numa thread própria quando o dono responde.
    pub fn pedir_acesso(pronto: impl FnOnce(Acesso) + Send + 'static) {
        let op = match UserNotificationListener::Current().and_then(|l| l.RequestAccessAsync()) {
            Ok(op) => op,
            Err(_) => {
                pronto(Acesso::Indisponivel);
                return;
            }
        };
        std::thread::spawn(move || {
            let resultado = op.get().map(traduz).unwrap_or(Acesso::Indisponivel);
            pronto(resultado);
        });
    }

    /// Todos os avisos que o Windows guarda agora. Bloqueia: chamar de uma thread de trabalho.
    pub fn ler_todos() -> Result<Vec<Cru>, String> {
        let escuta = UserNotificationListener::Current().map_err(|e| e.to_string())?;
        let lista = escuta
            .GetNotificationsAsync(NotificationKinds::Toast)
            .map_err(|e| e.to_string())?
            .get()
            .map_err(|e| e.to_string())?;
        let generico = KnownNotificationBindings::ToastGeneric().ok();
        let mut saida = Vec::new();
        for aviso in lista {
            let Ok(id) = aviso.Id() else { continue };
            let em = aviso
                .CreationTime()
                .map(|t| ms_unix(t.UniversalTime))
                .unwrap_or(0);
            // Alguns remetentes não têm AppInfo (programas sem pacote): o app fica sem id.
            let (app_id, app_nome) = match aviso.AppInfo() {
                Ok(app) => {
                    let id = app
                        .AppUserModelId()
                        .map(|s| s.to_string())
                        .unwrap_or_default();
                    let nome = app
                        .DisplayInfo()
                        .and_then(|d| d.DisplayName())
                        .map(|s| s.to_string())
                        .unwrap_or_default();
                    (id, nome)
                }
                Err(_) => (String::new(), String::new()),
            };
            let mut textos: Vec<String> = Vec::new();
            if let Ok(visual) = aviso.Notification().and_then(|n| n.Visual()) {
                let binding = generico.as_ref().and_then(|g| visual.GetBinding(g).ok());
                if let Some(binding) = binding {
                    if let Ok(itens) = binding.GetTextElements() {
                        for item in itens {
                            if let Ok(texto) = item.Text() {
                                let texto = texto.to_string();
                                let texto = texto.trim();
                                if !texto.is_empty() {
                                    textos.push(texto.to_string());
                                }
                            }
                        }
                    }
                }
            }
            let titulo = if textos.is_empty() {
                String::new()
            } else {
                textos.remove(0)
            };
            saida.push(Cru {
                chave: format!("{id}:{em}"),
                app_id,
                app_nome,
                titulo,
                corpo: textos.join("\n"),
                em_ms: em,
            });
        }
        Ok(saida)
    }

    // ── O vigia da pasta ──────────────────────────────────────────────────────

    /// Para o vigia ao ser solto.
    pub struct Vigia {
        parar: HANDLE,
        fio: Option<JoinHandle<()>>,
    }

    // Os handles do Windows são só números; cada um é usado por um fio só.
    unsafe impl Send for Vigia {}

    impl Drop for Vigia {
        fn drop(&mut self) {
            unsafe {
                let _ = SetEvent(self.parar);
            }
            if let Some(fio) = self.fio.take() {
                let _ = fio.join();
            }
            unsafe {
                let _ = CloseHandle(self.parar);
            }
        }
    }

    fn pasta_de_notificacoes() -> Option<std::path::PathBuf> {
        let base = std::env::var_os("LOCALAPPDATA")?;
        let pasta = std::path::PathBuf::from(base)
            .join("Microsoft")
            .join("Windows")
            .join("Notifications");
        pasta.is_dir().then_some(pasta)
    }

    /// O nome do arquivo que o Windows escreve quando mostra um aviso (o -shm fica de fora: ler o banco o toca).
    pub fn nome_importa(nome: &str) -> bool {
        let n = nome.to_ascii_lowercase();
        n == "wpndatabase.db" || n == "wpndatabase.db-wal"
    }

    /// Vigia a pasta; chama `mudou` (numa thread própria) a cada escrita do Windows no banco. Fica
    /// parado numa espera do sistema entre uma escrita e outra. `None` se a pasta não existe.
    pub fn vigiar(mudou: impl Fn() + Send + 'static) -> Option<Vigia> {
        let pasta = pasta_de_notificacoes()?;
        let parar = unsafe { CreateEventW(None, true, false, PCWSTR::null()) }.ok()?;
        let pasta_w = HSTRING::from(pasta.as_os_str());
        let alvo = unsafe {
            CreateFileW(
                &pasta_w,
                FILE_LIST_DIRECTORY.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                None,
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED,
                None,
            )
        };
        let Ok(alvo) = alvo else {
            unsafe {
                let _ = CloseHandle(parar);
            }
            return None;
        };
        let parar_fio = SendHandle(parar);
        let alvo_fio = SendHandle(alvo);
        let fio = std::thread::Builder::new()
            .name("avisos-windows-vigia".into())
            .spawn(move || {
                let (parar, alvo) = (parar_fio, alvo_fio);
                laco(parar.0, alvo.0, &mudou);
                unsafe {
                    let _ = CloseHandle(alvo.0);
                }
            });
        match fio {
            Ok(fio) => Some(Vigia {
                parar,
                fio: Some(fio),
            }),
            Err(_) => {
                unsafe {
                    let _ = CloseHandle(alvo);
                    let _ = CloseHandle(parar);
                }
                None
            }
        }
    }

    struct SendHandle(HANDLE);
    unsafe impl Send for SendHandle {}

    fn laco(parar: HANDLE, alvo: HANDLE, mudou: &dyn Fn()) {
        unsafe {
            let Ok(evento) = CreateEventW(None, true, false, PCWSTR::null()) else {
                return;
            };
            // Buffer alinhado a DWORD (u32), como ReadDirectoryChangesW exige.
            let mut buffer = vec![0u32; 4 * 1024];
            let buf_bytes = std::mem::size_of_val(buffer.as_slice());
            let align = std::mem::align_of::<FILE_NOTIFY_INFORMATION>();
            let min_entry = std::mem::size_of::<FILE_NOTIFY_INFORMATION>();
            let name_offset = std::mem::offset_of!(FILE_NOTIFY_INFORMATION, FileName);
            loop {
                let mut sobreposto = OVERLAPPED {
                    hEvent: evento,
                    ..Default::default()
                };
                let pedido = ReadDirectoryChangesW(
                    alvo,
                    buffer.as_mut_ptr().cast(),
                    buf_bytes as u32,
                    false,
                    FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_SIZE,
                    None,
                    Some(&mut sobreposto),
                    None,
                );
                if pedido.is_err() && GetLastError() != ERROR_IO_PENDING {
                    break;
                }
                let espera = WaitForMultipleObjects(&[evento, parar], false, INFINITE);
                if espera.0 != WAIT_OBJECT_0.0 {
                    // O dono desligou (ou algo falhou): cancela o pedido e sai.
                    let _ = CancelIoEx(alvo, Some(&sobreposto));
                    let mut ignorado = 0u32;
                    let _ = GetOverlappedResult(alvo, &sobreposto, &mut ignorado, true);
                    break;
                }
                let mut recebidos = 0u32;
                if GetOverlappedResult(alvo, &sobreposto, &mut recebidos, false).is_err() {
                    break;
                }
                let _ = windows::Win32::System::Threading::ResetEvent(evento);
                let recebidos_len = (recebidos as usize).min(buf_bytes);
                // Estouro do buffer (recebidos == 0): algo mudou, vale ler.
                let mut importa = recebidos_len == 0;
                let base = buffer.as_ptr().cast::<u8>();
                let mut deslocamento = 0usize;
                while !importa && deslocamento < recebidos_len {
                    if !deslocamento.is_multiple_of(align)
                        || recebidos_len.saturating_sub(deslocamento) < min_entry
                    {
                        break;
                    }
                    let info = base.add(deslocamento) as *const FILE_NOTIFY_INFORMATION;
                    let name_bytes = (*info).FileNameLength as usize;
                    let max_name_bytes = recebidos_len.saturating_sub(deslocamento + name_offset);
                    if name_bytes > max_name_bytes {
                        break;
                    }
                    let tamanho = name_bytes / 2;
                    let nome = std::slice::from_raw_parts((*info).FileName.as_ptr(), tamanho);
                    if nome_importa(&String::from_utf16_lossy(nome)) {
                        importa = true;
                    }
                    let proximo = (*info).NextEntryOffset as usize;
                    if proximo == 0 {
                        break;
                    }
                    match deslocamento.checked_add(proximo) {
                        Some(next) if next > deslocamento => deslocamento = next,
                        _ => break,
                    }
                }
                if importa {
                    mudou();
                }
            }
            let _ = CloseHandle(evento);
        }
    }

    // ── A sessão: bloqueio da tela e "não perturbe" ───────────────────────────

    static BLOQUEADA: AtomicBool = AtomicBool::new(false);
    static AO_MUDAR: OnceLock<Arc<dyn Fn(bool) + Send + Sync>> = OnceLock::new();

    pub fn tela_bloqueada() -> bool {
        BLOQUEADA.load(Ordering::Relaxed)
    }

    /// O estado de "ocupado" do Windows (tela cheia, apresentação, não perturbe), na hora em que se pergunta.
    pub fn ocupado() -> Option<&'static str> {
        unsafe { SHQueryUserNotificationState() }
            .ok()
            .and_then(|estado| ocupado_do_codigo(estado.0))
    }

    unsafe extern "system" fn proc_da_janela(
        janela: HWND,
        mensagem: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if mensagem == WM_WTSSESSION_CHANGE {
            // WTS_SESSION_LOCK = 7, WTS_SESSION_UNLOCK = 8.
            let bloqueou = match wparam.0 {
                7 => Some(true),
                8 => Some(false),
                _ => None,
            };
            if let Some(bloqueou) = bloqueou {
                BLOQUEADA.store(bloqueou, Ordering::Relaxed);
                if let Some(f) = AO_MUDAR.get() {
                    f(bloqueou);
                }
            }
            return LRESULT(0);
        }
        DefWindowProcW(janela, mensagem, wparam, lparam)
    }

    /// Escuta o bloqueio e o desbloqueio da tela numa janela escondida, que só dorme no GetMessage.
    pub fn escutar_sessao(ao_mudar: impl Fn(bool) + Send + Sync + 'static) {
        if AO_MUDAR.set(Arc::new(ao_mudar)).is_err() {
            return;
        }
        let _ = std::thread::Builder::new()
            .name("avisos-windows-sessao".into())
            .spawn(|| unsafe {
                let Ok(instancia) = GetModuleHandleW(None) else {
                    return;
                };
                let classe = w!("LumenSessaoAvisos");
                let registro = WNDCLASSW {
                    lpfnWndProc: Some(proc_da_janela),
                    hInstance: instancia.into(),
                    lpszClassName: classe,
                    ..Default::default()
                };
                if RegisterClassW(&registro) == 0 {
                    return;
                }
                let Ok(janela) = CreateWindowExW(
                    WINDOW_EX_STYLE(0),
                    classe,
                    w!("Lumen sessão"),
                    WINDOW_STYLE(0),
                    0,
                    0,
                    0,
                    0,
                    Some(HWND_MESSAGE),
                    None,
                    Some(instancia.into()),
                    None,
                ) else {
                    return;
                };
                if WTSRegisterSessionNotification(janela, NOTIFY_FOR_THIS_SESSION).is_err() {
                    let _ = DestroyWindow(janela);
                    return;
                }
                let mut mensagem = MSG::default();
                while GetMessageW(&mut mensagem, None, 0, 0).0 > 0 {
                    let _ = TranslateMessage(&mensagem);
                    DispatchMessageW(&mensagem);
                }
                let _ = WTSUnRegisterSessionNotification(janela);
                let _ = DestroyWindow(janela);
            });
    }

    /// Põe o texto na área de transferência (só no clique do dono, sem entrar no histórico do Windows).
    pub fn copiar(texto: &str) -> bool {
        use arboard::SetExtWindows;
        arboard::Clipboard::new()
            .and_then(|mut c| c.set().exclude_from_history().text(texto.to_string()))
            .is_ok()
    }
}

#[cfg(not(windows))]
mod stub {
    use super::*;

    pub fn acesso() -> Acesso {
        Acesso::Indisponivel
    }
    pub fn pedir_acesso(pronto: impl FnOnce(Acesso) + Send + 'static) {
        pronto(Acesso::Indisponivel);
    }
    pub fn ler_todos() -> Result<Vec<Cru>, String> {
        Err("indisponível nesta máquina".into())
    }
    pub struct Vigia;
    pub fn vigiar(_mudou: impl Fn() + Send + 'static) -> Option<Vigia> {
        None
    }
    pub fn tela_bloqueada() -> bool {
        false
    }
    pub fn ocupado() -> Option<&'static str> {
        None
    }
    pub fn escutar_sessao(_ao_mudar: impl Fn(bool) + Send + Sync + 'static) {}
    pub fn copiar(texto: &str) -> bool {
        arboard::Clipboard::new()
            .and_then(|mut c| c.set_text(texto.to_string()))
            .is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hora_do_windows_vira_hora_unix() {
        // 1970-01-01 em ticks de 100 ns desde 1601.
        assert_eq!(ms_unix(116_444_736_000_000_000), 0);
        assert_eq!(ms_unix(116_444_736_000_000_000 + 10_000 * 1500), 1500);
    }

    #[test]
    fn estados_que_calam_a_ilha() {
        assert_eq!(ocupado_do_codigo(2), Some("tela-cheia"));
        assert_eq!(ocupado_do_codigo(3), Some("tela-cheia"));
        assert_eq!(ocupado_do_codigo(4), Some("apresentacao"));
        assert_eq!(ocupado_do_codigo(6), Some("nao-perturbe"));
        assert_eq!(ocupado_do_codigo(5), None);
        assert_eq!(ocupado_do_codigo(7), None);
    }

    #[cfg(windows)]
    #[test]
    fn so_o_banco_e_o_wal_acordam_o_vigia() {
        assert!(nome_importa("wpndatabase.db"));
        assert!(nome_importa("WPNDATABASE.DB-WAL"));
        assert!(!nome_importa("wpndatabase.db-shm"));
        assert!(!nome_importa("outra.db"));
    }
}
