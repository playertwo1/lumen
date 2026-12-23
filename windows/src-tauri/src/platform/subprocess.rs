//! Shared synchronous and async relay subprocess runners with console suppression,
//! optional Job Object adoption, `PATH` prepending, pipe handling, and timeouts.

use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Output, Stdio};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use tokio::io::AsyncWriteExt;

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
    let (stderr, _) = stderr_reader
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    Ok(RunOutput {
        status,
        stdout,
        stderr,
        stdout_truncated,
    })
}

/// Runs `exe` with `args`, optional `stdin`, a `timeout`, and a `max_output_bytes` cap on stdout.
///
/// Uses a 25ms poll interval, discards stderr, adopts the child into the platform Job Object,
/// maps spawn/timeout/wait errors to user-facing strings, and rejects truncated stdout with
/// `truncated_msg`.
pub fn run_bounded<S: AsRef<OsStr>>(
    exe: &Path,
    args: &[S],
    stdin: Option<Vec<u8>>,
    timeout: Duration,
    max_output_bytes: usize,
    truncated_msg: &str,
) -> Result<RunOutput, String> {
    let mut cmd = Command::new(exe);
    cmd.args(args);
    let out = run(
        cmd,
        RunOptions {
            timeout,
            poll_interval: Duration::from_millis(25),
            stdin,
            capture_stderr: false,
            max_output_bytes: Some(max_output_bytes),
            adopt_job: true,
        },
    )
    .map_err(|e| match e {
        SubprocessError::Spawn(_) => "não abriu".to_string(),
        SubprocessError::Timeout => "o prazo acabou".into(),
        SubprocessError::Wait(err) => err.to_string(),
    })?;
    if out.stdout_truncated {
        return Err(truncated_msg.into());
    }
    Ok(out)
}

/// Prepends the parent directory of `exe` to `cmd`'s `PATH` so npm-installed
/// `#!/usr/bin/env node` scripts and `.cmd` shims find their sibling Node.
pub fn prepend_exe_dir_to_path(cmd: &mut Command, exe: &Path) {
    let Some(dir) = exe.parent().filter(|d| !d.as_os_str().is_empty()) else {
        return;
    };
    let mut dirs = vec![dir.to_path_buf()];
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    if let Ok(joined) = std::env::join_paths(dirs) {
        cmd.env("PATH", joined);
    }
}

/// Ensures and returns the isolated `relay` working directory used by CLI chat relays.
pub fn relay_workdir() -> std::io::Result<PathBuf> {
    let workdir = crate::settings::local_dir().join("relay");
    std::fs::create_dir_all(&workdir)?;
    Ok(workdir)
}

/// Configuration for [`run_relay`].
#[derive(Debug)]
pub struct RelayOptions<'a> {
    pub env: &'a [(&'a str, &'a str)],
    pub stdin: Option<&'a [u8]>,
    pub timeout: Duration,
}

/// Runs a CLI relay executable asynchronously in the isolated `relay` working directory.
///
/// Strips `CLAUDECODE`, applies extra `opts.env` pairs, prepends `exe`'s directory to `PATH`,
/// suppresses any console window, enables `kill_on_drop`, adopts the child into the platform
/// Job Object, writes optional `opts.stdin` bytes before closing the pipe, and awaits
/// `wait_with_output` under `opts.timeout`.
pub async fn run_relay(
    exe: &Path,
    args: &[OsString],
    opts: RelayOptions<'_>,
) -> Result<Output, SubprocessError> {
    let workdir = relay_workdir().map_err(SubprocessError::Wait)?;
    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(args)
        .current_dir(&workdir)
        .env_remove("CLAUDECODE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for &(key, val) in opts.env {
        cmd.env(key, val);
    }
    prepend_exe_dir_to_path(cmd.as_std_mut(), exe);
    crate::platform::no_console(cmd.as_std_mut());

    let mut child = cmd.spawn().map_err(SubprocessError::Spawn)?;
    crate::platform::job::adopt_tokio(&child);
    if let Some(mut stdin) = child.stdin.take() {
        if let Some(payload) = opts.stdin {
            stdin
                .write_all(payload)
                .await
                .map_err(SubprocessError::Wait)?;
        }
        drop(stdin);
    }
    tokio::time::timeout(opts.timeout, child.wait_with_output())
        .await
        .map_err(|_| SubprocessError::Timeout)?
        .map_err(SubprocessError::Wait)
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

    fn shell_cmd(script: &str) -> Command {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", script]);
        cmd
    }

    #[test]
    fn normal_exit_captures_stdout_and_status() {
        let cmd = shell_cmd("echo hello");
        let out = run(cmd, default_opts()).expect("command should succeed");
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "hello");
        assert!(out.stderr.is_empty());
        assert!(!out.stdout_truncated);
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
        let mut cmd = Command::new("ping");
        cmd.args(["-n", "30", "127.0.0.1"]);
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
        let mut cmd = Command::new("findstr");
        cmd.arg(".*");
        let mut opts = default_opts();
        opts.stdin = Some(b"line1\nline2\n".to_vec());

        let out = run(cmd, opts).expect("stdin pipe should succeed");
        assert!(out.status.success());
        let text = String::from_utf8_lossy(&out.stdout).replace("\r\n", "\n");
        assert_eq!(text, "line1\nline2\n");
    }

    #[test]
    fn captures_stdout_and_stderr_together() {
        let cmd = shell_cmd("echo out_msg & echo err_msg 1>&2");
        let mut opts = default_opts();
        opts.capture_stderr = true;

        let out = run(cmd, opts).expect("command should succeed");
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "out_msg");
        assert_eq!(String::from_utf8_lossy(&out.stderr).trim(), "err_msg");
        assert!(!out.stdout_truncated);
    }

    #[test]
    fn enforces_max_output_bytes_and_reports_truncation() {
        let cmd = shell_cmd("echo 0123456789abcdef");
        let mut opts = default_opts();
        opts.max_output_bytes = Some(8);

        let out = run(cmd, opts).expect("capped command should succeed");
        assert!(out.status.success());
        assert_eq!(out.stdout, b"01234567");
        assert!(out.stdout_truncated);
    }

    #[test]
    fn exact_limit_is_not_marked_truncated() {
        let cmd = shell_cmd("echo 123456");
        let expected: &[u8] = b"123456\r\n";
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

    #[test]
    fn prepend_exe_dir_to_path_puts_parent_dir_first() {
        let mut cmd = Command::new("tool");
        let exe = if cfg!(windows) {
            Path::new(r"C:\custom\cli\dir\tool.cmd")
        } else {
            Path::new("/custom/cli/dir/tool")
        };
        let expected_dir = exe.parent().unwrap().to_path_buf();

        prepend_exe_dir_to_path(&mut cmd, exe);

        let path_val = cmd
            .get_envs()
            .find_map(|(k, v)| (k == "PATH").then_some(v))
            .flatten()
            .expect("PATH env should be set");
        let mut entries = std::env::split_paths(path_val);
        assert_eq!(entries.next(), Some(expected_dir));
        if let Some(orig) = std::env::var_os("PATH") {
            let remaining: Vec<PathBuf> = entries.collect();
            let orig_entries: Vec<PathBuf> = std::env::split_paths(&orig).collect();
            assert_eq!(remaining, orig_entries);
        }
    }

    #[test]
    fn prepend_exe_dir_to_path_skips_missing_or_empty_parent() {
        for exe in [Path::new("tool"), Path::new("/")] {
            let mut cmd = Command::new("tool");
            prepend_exe_dir_to_path(&mut cmd, exe);
            assert!(
                !cmd.get_envs().any(|(k, _)| k == "PATH"),
                "PATH should not be modified for {exe:?}"
            );
        }
    }

    #[tokio::test]
    async fn run_relay_delivers_stdin_and_applies_env_and_timeout() {
        let (exe, args): (&Path, Vec<OsString>) = if cfg!(windows) {
            (
                Path::new("cmd"),
                ["/C", "findstr .*"].iter().map(OsString::from).collect(),
            )
        } else {
            (
                Path::new("/bin/sh"),
                [
                    "-c",
                    "printf '%s|%s|' \"$NO_COLOR\" \"${CLAUDECODE:-unset}\"; cat",
                ]
                .iter()
                .map(OsString::from)
                .collect(),
            )
        };
        let out = run_relay(
            exe,
            &args,
            RelayOptions {
                env: &[("NO_COLOR", "1")],
                stdin: Some(b"hello relay"),
                timeout: Duration::from_secs(5),
            },
        )
        .await
        .expect("relay should succeed");
        assert!(out.status.success());
        let stdout = String::from_utf8_lossy(&out.stdout);
        if cfg!(windows) {
            assert_eq!(stdout.trim(), "hello relay");
        } else {
            assert_eq!(stdout, "1|unset|hello relay");
        }

        let missing = run_relay(
            Path::new("nonexistent-lumen-relay-binary-xyz-99999"),
            &[],
            RelayOptions {
                env: &[],
                stdin: None,
                timeout: Duration::from_secs(1),
            },
        )
        .await
        .expect_err("missing relay binary should fail to spawn");
        assert!(matches!(missing, SubprocessError::Spawn(_)));
    }

    #[test]
    fn run_bounded_captures_stdout_and_status() {
        let (exe, args): (&Path, &[&str]) = if cfg!(windows) {
            (Path::new("cmd"), &["/C", "echo hello"])
        } else {
            (Path::new("/bin/sh"), &["-c", "echo hello"])
        };
        let out = run_bounded(exe, args, None, Duration::from_secs(5), 1024, "too large")
            .expect("bounded command should succeed");
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "hello");
        assert!(out.stderr.is_empty());
        assert!(!out.stdout_truncated);
    }

    #[test]
    fn run_bounded_delivers_optional_stdin() {
        let (exe, args): (&Path, &[&str]) = if cfg!(windows) {
            (Path::new("findstr"), &[".*"])
        } else {
            (Path::new("/bin/cat"), &[])
        };
        let out = run_bounded(
            exe,
            args,
            Some(b"line1\nline2\n".to_vec()),
            Duration::from_secs(5),
            1024,
            "too large",
        )
        .expect("bounded stdin command should succeed");
        assert!(out.status.success());
        let text = String::from_utf8_lossy(&out.stdout).replace("\r\n", "\n");
        assert_eq!(text, "line1\nline2\n");
    }

    #[test]
    fn run_bounded_maps_missing_binary_error() {
        let err = run_bounded(
            Path::new("nonexistent-lumen-bounded-binary-xyz-99999"),
            &[] as &[&str],
            None,
            Duration::from_secs(5),
            1024,
            "too large",
        )
        .expect_err("missing binary should fail");
        assert_eq!(err, "não abriu");
    }

    #[test]
    fn run_bounded_maps_timeout_error() {
        let (exe, args): (&Path, &[&str]) = if cfg!(windows) {
            (Path::new("ping"), &["-n", "30", "127.0.0.1"])
        } else {
            (Path::new("/bin/sleep"), &["30"])
        };
        let start = Instant::now();
        let err = run_bounded(
            exe,
            args,
            None,
            Duration::from_millis(80),
            1024,
            "too large",
        )
        .expect_err("slow command should time out");
        assert_eq!(err, "o prazo acabou");
        assert!(
            start.elapsed() < Duration::from_secs(3),
            "should not wait for child to finish"
        );
    }

    #[test]
    fn run_bounded_rejects_truncated_stdout_with_caller_message() {
        let (exe, args): (&Path, &[&str]) = if cfg!(windows) {
            (Path::new("cmd"), &["/C", "echo 0123456789abcdef"])
        } else {
            (Path::new("/bin/sh"), &["-c", "echo 0123456789abcdef"])
        };
        let err = run_bounded(
            exe,
            args,
            None,
            Duration::from_secs(5),
            8,
            "a resposta é grande demais",
        )
        .expect_err("oversized stdout should fail");
        assert_eq!(err, "a resposta é grande demais");
    }
}
