//! Shared synchronous subprocess runner with console suppression, optional Job Object
//! adoption, threaded stdin/stdout/stderr piping, optional output byte cap, and deadline
//! polling with kill + reap on timeout.

use std::io::{Read, Write};
use std::process::{Command, ExitStatus, Stdio};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// Configuration for [`run`]. Every field is explicit so callers preserve their exact
/// polling interval, pipe capture, output cap, and job adoption contracts.
#[derive(Debug)]
pub struct RunOptions {
    pub timeout: Duration,
    pub poll_interval: Duration,
    pub stdin: Option<Vec<u8>>,
    pub capture_stderr: bool,
    pub max_output_bytes: Option<usize>,
    pub adopt_job: bool,
}

/// Output returned by [`run`] when the child exits before the deadline.
#[derive(Debug)]
pub struct RunOutput {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
}

/// Failure modes for [`run`].
#[derive(Debug)]
pub enum SubprocessError {
    /// Failed to spawn the child process.
    Spawn(std::io::Error),
    /// Failed while polling the child process status.
    Wait(std::io::Error),
    /// The child exceeded `RunOptions::timeout` and was killed and reaped.
    Timeout,
}

fn spawn_reader<R: Read + Send + 'static>(
    pipe: Option<R>,
    max_bytes: Option<usize>,
) -> JoinHandle<(Vec<u8>, bool)> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let Some(mut pipe) = pipe else {
            return (buf, false);
        };
        match max_bytes {
            Some(limit) => {
                let take_len = (limit as u64).saturating_add(1);
                let _ = pipe.by_ref().take(take_len).read_to_end(&mut buf);
                if buf.len() > limit {
                    buf.truncate(limit);
                    (buf, true)
                } else {
                    (buf, false)
                }
            }
            None => {
                let _ = pipe.read_to_end(&mut buf);
                (buf, false)
            }
        }
    })
}

/// Runs a pre-configured [`Command`] synchronously with timeout and threaded pipe draining.
///
/// Applies [`crate::platform::no_console`] before spawning, configures `stdin`/`stdout`/`stderr`,
/// optionally adopts the child into the platform Job Object via [`crate::platform::job::adopt_std`],
/// writes optional `stdin` bytes on a dedicated thread (closing the pipe on completion), drains
/// `stdout` and optional `stderr` on background threads, and polls `try_wait` until `timeout`.
pub fn run(mut cmd: Command, opts: RunOptions) -> Result<RunOutput, SubprocessError> {
    cmd.stdin(if opts.stdin.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(if opts.capture_stderr {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    crate::platform::no_console(&mut cmd);

    let mut child = cmd.spawn().map_err(SubprocessError::Spawn)?;
    if opts.adopt_job {
        crate::platform::job::adopt_std(&child);
    }

    let writer = opts.stdin.and_then(|bytes| {
        let mut pipe = child.stdin.take()?;
        Some(std::thread::spawn(move || {
            let _ = pipe.write_all(&bytes);
        }))
    });

    let stdout_reader = spawn_reader(child.stdout.take(), opts.max_output_bytes);
    let stderr_reader = if opts.capture_stderr {
        Some(spawn_reader(child.stderr.take(), opts.max_output_bytes))
    } else {
        None
    };

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() >= opts.timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(SubprocessError::Timeout);
            }
            Ok(None) => std::thread::sleep(opts.poll_interval),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(SubprocessError::Wait(e));
            }
        }
    };

    if let Some(handle) = writer {
        let _ = handle.join();
    }
    let (stdout, stdout_truncated) = stdout_reader.join().unwrap_or_default();
    let (stderr, stderr_truncated) = stderr_reader
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    Ok(RunOutput {
        status,
        stdout,
        stderr,
        stdout_truncated,
        stderr_truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_opts() -> RunOptions {
        RunOptions {
            timeout: Duration::from_secs(5),
            poll_interval: Duration::from_millis(10),
            stdin: None,
            capture_stderr: false,
            max_output_bytes: None,
            adopt_job: false,
        }
    }

    #[cfg(not(windows))]
    fn shell_cmd(script: &str) -> Command {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", script]);
        cmd
    }

    #[cfg(windows)]
    fn shell_cmd(script: &str) -> Command {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", script]);
        cmd
    }

    #[test]
    fn normal_exit_captures_stdout_and_status() {
        let cmd = if cfg!(windows) {
            shell_cmd("echo hello")
        } else {
            shell_cmd("printf 'hello'")
        };
        let out = run(cmd, default_opts()).expect("command should succeed");
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "hello");
        assert!(out.stderr.is_empty());
        assert!(!out.stdout_truncated);
        assert!(!out.stderr_truncated);
    }

    #[test]
    fn non_zero_exit_preserves_exit_code() {
        let cmd = shell_cmd("exit 7");
        let out = run(cmd, default_opts()).expect("command should run");
        assert!(!out.status.success());
        assert_eq!(out.status.code(), Some(7));
    }

    #[test]
    fn timeout_kills_and_reaps_child() {
        let cmd = if cfg!(windows) {
            let mut c = Command::new("ping");
            c.args(["-n", "30", "127.0.0.1"]);
            c
        } else {
            shell_cmd("sleep 30")
        };
        let mut opts = default_opts();
        opts.timeout = Duration::from_millis(80);
        opts.poll_interval = Duration::from_millis(10);

        let start = Instant::now();
        let err = run(cmd, opts).expect_err("command should time out");
        assert!(matches!(err, SubprocessError::Timeout));
        assert!(
            start.elapsed() < Duration::from_secs(3),
            "should not wait for child to finish"
        );
    }

    #[test]
    fn stdin_is_delivered_and_closed_for_eof() {
        let cmd = if cfg!(windows) {
            let mut c = Command::new("findstr");
            c.arg(".*");
            c
        } else {
            Command::new("cat")
        };
        let mut opts = default_opts();
        opts.stdin = Some(b"line1\nline2\n".to_vec());

        let out = run(cmd, opts).expect("stdin pipe should succeed");
        assert!(out.status.success());
        let text = String::from_utf8_lossy(&out.stdout).replace("\r\n", "\n");
        assert_eq!(text, "line1\nline2\n");
    }

    #[test]
    fn captures_stdout_and_stderr_together() {
        let cmd = if cfg!(windows) {
            shell_cmd("echo out_msg & echo err_msg 1>&2")
        } else {
            shell_cmd("printf 'out_msg'; printf 'err_msg' >&2")
        };
        let mut opts = default_opts();
        opts.capture_stderr = true;

        let out = run(cmd, opts).expect("command should succeed");
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "out_msg");
        assert_eq!(String::from_utf8_lossy(&out.stderr).trim(), "err_msg");
        assert!(!out.stdout_truncated);
        assert!(!out.stderr_truncated);
    }

    #[test]
    fn enforces_max_output_bytes_and_reports_truncation() {
        let cmd = if cfg!(windows) {
            shell_cmd("echo 0123456789abcdef")
        } else {
            shell_cmd("printf '0123456789abcdef'")
        };
        let mut opts = default_opts();
        opts.max_output_bytes = Some(8);

        let out = run(cmd, opts).expect("capped command should succeed");
        assert!(out.status.success());
        assert_eq!(out.stdout, b"01234567");
        assert!(out.stdout_truncated);
        assert!(!out.stderr_truncated);
    }

    #[test]
    fn exact_limit_is_not_marked_truncated() {
        let (cmd, expected): (Command, &[u8]) = if cfg!(windows) {
            (shell_cmd("echo 123456"), b"123456\r\n")
        } else {
            (shell_cmd("printf '12345678'"), b"12345678")
        };
        let mut opts = default_opts();
        opts.max_output_bytes = Some(expected.len());

        let out = run(cmd, opts).expect("exact-limit command should succeed");
        assert!(out.status.success());
        assert_eq!(out.stdout, expected);
        assert!(!out.stdout_truncated);
    }

    #[test]
    fn missing_executable_returns_spawn_not_found() {
        let cmd = Command::new("nonexistent-lumen-subprocess-binary-xyz-99999");
        let err = run(cmd, default_opts()).expect_err("missing binary should fail to spawn");
        match err {
            SubprocessError::Spawn(io_err) => {
                assert_eq!(io_err.kind(), std::io::ErrorKind::NotFound);
            }
            other => panic!("expected Spawn(NotFound), got {other:?}"),
        }
    }
}
