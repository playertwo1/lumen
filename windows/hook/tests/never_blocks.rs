//! The hard rule, end to end: the relay never holds the agent. Runs the real
//! binary the way an agent would, with a stdin that stays open.
//!
//! Nothing here sends an event: a stdin that never closes forwards nothing, and
//! the closed-stdin case sends bytes that are not JSON, which no app forwards.

use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Generous for a loaded CI machine, and far below "forever".
const LIMIT: Duration = Duration::from_secs(6);

/// Runs the relay with `args` and a stdin that is never closed, and returns its
/// stdout and how long it took. Fails if it does not exit by itself within LIMIT.
fn run_with_open_stdin(args: &[&str]) -> (String, Duration) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_coucou-hook"))
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn coucou-hook");
    // Held, never written to or dropped: the relay sees an open, silent stdin.
    let _stdin = child.stdin.take();
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait().expect("wait") {
            assert!(status.success(), "the relay must exit 0, got {status}");
            let mut out = String::new();
            child
                .stdout
                .take()
                .unwrap()
                .read_to_string(&mut out)
                .unwrap();
            return (out, start.elapsed());
        }
        if start.elapsed() > LIMIT {
            let _ = child.kill();
            panic!("the relay was still running after {LIMIT:?}: it would have held the agent");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_stdin_that_never_closes_does_not_hold_the_agent() {
    let (out, took) = run_with_open_stdin(&["--agent", "gemini", "PreToolUse"]);
    // Gemini reads a JSON object after every hook: "no opinion".
    assert_eq!(out.trim(), "{}");
    assert!(took < LIMIT);
}

#[test]
fn a_permission_request_with_an_open_stdin_does_not_wait_for_a_click() {
    // The 110 s decision budget only starts once there is an app to ask.
    let (out, _) = run_with_open_stdin(&["PermissionRequest"]);
    assert_eq!(out.trim(), "");
}

#[test]
fn a_stdin_that_never_closes_does_not_hold_the_status_line() {
    let (out, _) = run_with_open_stdin(&["--statusline"]);
    assert_eq!(out.trim(), "");
}

#[test]
fn without_the_app_a_closed_stdin_exits_at_once_with_the_no_opinion_reply() {
    let start = Instant::now();
    let out = Command::new(env!("CARGO_BIN_EXE_coucou-hook"))
        .args(["--agent", "copilot", "permissionRequest"])
        .stdin(Stdio::null())
        .output()
        .expect("run coucou-hook");
    assert!(out.status.success());
    assert!(start.elapsed() < LIMIT);
    // Copilot is fail-closed: it must always get valid JSON.
    let line = String::from_utf8_lossy(&out.stdout);
    assert!(line.contains("\"ask\""), "got {line:?}");
}
