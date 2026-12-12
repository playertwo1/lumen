// Os processos auxiliares que o Lumen mesmo inicia (ponte do WhatsApp, GOWA, servidores MCP, CLIs de
// chat, ajudante do computador) morrem junto com ele, mesmo se o Lumen cair sem avisar: num Job Object
// do Windows com KILL_ON_JOB_CLOSE, que o sistema fecha quando o processo do Lumen acaba.
//
// Fora do job ficam os programas que devem sobreviver ao Lumen: terminais e apps que o usuário mandou
// abrir, CLIs de agentes rodando no terminal dele, instaladores da atualização e o MailCraft aberto
// para o usuário. Por isso nada entra sozinho: cada ponto de início dos auxiliares chama `adopt_*`.
// Fora do Windows isto não faz nada.

/// Cria o job do Lumen. Chamar uma vez, cedo, na partida. Sem job (falha do sistema) os auxiliares
/// continuam como antes: nada quebra.
pub fn init() {
    #[cfg(windows)]
    imp::init();
}

/// Põe um processo auxiliar (std) no job do Lumen. `false` quando não deu; o processo segue normal.
pub fn adopt_std(child: &std::process::Child) -> bool {
    adopt_pid(child.id())
}

/// O mesmo para um processo do tokio (já iniciado; `id()` some depois que ele termina).
pub fn adopt_tokio(child: &tokio::process::Child) -> bool {
    child.id().is_some_and(adopt_pid)
}

pub fn adopt_pid(pid: u32) -> bool {
    #[cfg(windows)]
    {
        imp::adopt(pid)
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
        false
    }
}

#[cfg(windows)]
mod imp {
    use std::sync::OnceLock;

    use ::windows::Win32::Foundation::{CloseHandle, HANDLE};
    use ::windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use ::windows::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

    /// O handle do job (guardado como número para ser Send e Sync). Fechar o handle mata o que está nele.
    pub struct Job(isize);

    impl Job {
        pub fn new() -> Option<Job> {
            unsafe {
                let handle = CreateJobObjectW(None, None).ok()?;
                let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let set = SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const _,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if set.is_err() {
                    let _ = CloseHandle(handle);
                    return None;
                }
                Some(Job(handle.0 as isize))
            }
        }

        pub fn adopt(&self, pid: u32) -> bool {
            unsafe {
                let Ok(process) = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid)
                else {
                    return false;
                };
                let done = AssignProcessToJobObject(HANDLE(self.0 as *mut _), process).is_ok();
                let _ = CloseHandle(process);
                done
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(HANDLE(self.0 as *mut _));
            }
        }
    }

    fn global() -> &'static OnceLock<Option<Job>> {
        static JOB: OnceLock<Option<Job>> = OnceLock::new();
        &JOB
    }

    pub fn init() {
        global().get_or_init(|| {
            let job = Job::new();
            if job.is_none() {
                crate::log::line(
                    "job: could not create the Job Object; helpers will not die with Lumen",
                );
            }
            job
        });
    }

    pub fn adopt(pid: u32) -> bool {
        // Sem `init` antes, cria na primeira vez (testes, ou um início fora de ordem).
        let job = global().get_or_init(Job::new);
        job.as_ref().is_some_and(|j| j.adopt(pid))
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};

        fn sleeper() -> std::process::Child {
            Command::new("ping")
                .args(["-n", "60", "127.0.0.1"])
                .stdout(Stdio::null())
                .creation_flags(0x0800_0000)
                .spawn()
                .expect("ping")
        }

        #[test]
        fn closing_the_job_kills_what_is_in_it() {
            let job = Job::new().expect("job");
            let mut inside = sleeper();
            let mut outside = sleeper();
            assert!(job.adopt(inside.id()));
            assert!(inside.try_wait().unwrap().is_none());
            drop(job);
            let deadline = Instant::now() + Duration::from_secs(5);
            while inside.try_wait().unwrap().is_none() {
                assert!(
                    Instant::now() < deadline,
                    "the process in the job should have been killed"
                );
                std::thread::sleep(Duration::from_millis(50));
            }
            // O que não foi adotado segue vivo.
            assert!(outside.try_wait().unwrap().is_none());
            let _ = outside.kill();
            let _ = outside.wait();
        }

        #[test]
        fn a_missing_process_is_refused() {
            let job = Job::new().expect("job");
            assert!(!job.adopt(u32::MAX - 1));
        }
    }
}
