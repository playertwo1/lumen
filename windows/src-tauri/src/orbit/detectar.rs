// Achar a pasta do Orbit sozinho: o dono só clica em "Conectar". Procura em lugares prováveis da
// pasta pessoal e na linha de comando de um `deno.exe` que esteja rodando com "orbit" no caminho.
// Toda pasta achada passa por `estado::check_root` (deno.json e src/mcp.ts). Só o caminho circula;
// nada daqui vai a log.

use std::path::{Path, PathBuf};

use super::estado::check_root;

/// Os lugares prováveis, em ordem, a partir da pasta pessoal.
pub fn candidate_dirs(home: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for base in [
        home.join("projetos"),
        home.to_path_buf(),
        home.join("Documents"),
        home.join("Documentos"),
        home.join("Desktop"),
    ] {
        out.push(base.join("orbit-pj"));
        out.push(base.join("orbit"));
    }
    out
}

/// Quebra uma linha de comando em pedaços, respeitando aspas duplas.
fn split_args(line: &str) -> Vec<String> {
    let (mut out, mut cur, mut quoted) = (Vec::new(), String::new(), false);
    for c in line.chars() {
        match c {
            '"' => quoted = !quoted,
            c if c.is_whitespace() && !quoted => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// As pastas que uma linha de comando do Deno cita com "orbit" no caminho: o próprio caminho e cada
/// pasta acima dele (o `deno run src/mcp.ts` cita um arquivo dentro do projeto).
pub fn dirs_from_cmdline(line: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for arg in split_args(line) {
        // `--config=C:\...\deno.json` vira o caminho depois do "=".
        let raw = arg.split_once('=').map_or(arg.as_str(), |(_, rest)| rest);
        if !raw.to_ascii_lowercase().contains("orbit") {
            continue;
        }
        let path = PathBuf::from(raw);
        if !path.is_absolute() {
            continue;
        }
        out.extend(
            path.ancestors()
                .filter(|p| p.components().count() > 1)
                .map(Path::to_path_buf),
        );
    }
    out
}

/// A primeira pasta que de fato é a do Orbit: antes as da linha de comando (o Orbit que está
/// rodando agora), depois os lugares prováveis.
pub fn find(home: &Path, cmdlines: &[String]) -> Option<PathBuf> {
    let running = cmdlines.iter().flat_map(|l| dirs_from_cmdline(l));
    running
        .chain(candidate_dirs(home))
        .find_map(|dir| check_root(&dir.to_string_lossy()).ok())
}

#[cfg(any(windows, test))]
fn powershell_run_options() -> crate::platform::subprocess::RunOptions {
    crate::platform::subprocess::RunOptions {
        timeout: std::time::Duration::from_secs(5),
        poll_interval: std::time::Duration::from_millis(50),
        stdin: None,
        capture_stderr: false,
        max_output_bytes: Some(256 * 1024),
        adopt_job: true,
    }
}

/// As linhas de comando dos `deno.exe` rodando agora. Só no Windows; falha vira lista vazia.
#[cfg(windows)]
pub fn running_deno_cmdlines() -> Vec<String> {
    let script = "Get-CimInstance Win32_Process -Filter \"Name='deno.exe'\" | ForEach-Object { $_.CommandLine }";
    let mut cmd = std::process::Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", script]);
    match crate::platform::subprocess::run(cmd, powershell_run_options()) {
        Ok(out) => String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect(),
        Err(_) => Vec::new(),
    }
}

#[cfg(not(windows))]
pub fn running_deno_cmdlines() -> Vec<String> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_orbit(dir: &Path) {
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("deno.json"), "{}").unwrap();
        std::fs::write(dir.join("src").join("mcp.ts"), "").unwrap();
    }

    fn temp(tag: &str) -> PathBuf {
        let d =
            std::env::temp_dir().join(format!("lumen-orbit-detect-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn finds_the_folder_in_a_likely_place() {
        let home = temp("home");
        make_orbit(&home.join("projetos").join("orbit-pj"));
        assert_eq!(
            find(&home, &[]),
            Some(home.join("projetos").join("orbit-pj"))
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn ignores_a_folder_that_is_not_the_orbit() {
        let home = temp("fake");
        std::fs::create_dir_all(home.join("orbit-pj")).unwrap();
        assert_eq!(find(&home, &[]), None);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn finds_the_folder_from_a_running_deno_command_line() {
        let home = temp("empty");
        let elsewhere = temp("elsewhere").join("orbit-pj");
        make_orbit(&elsewhere);
        let line = format!(
            "\"C:\\deno\\deno.exe\" run -A \"{}\"",
            elsewhere.join("src").join("mcp.ts").display()
        );
        assert_eq!(find(&home, &[line]), Some(elsewhere.clone()));
        let _ = std::fs::remove_dir_all(&home);
        let _ = std::fs::remove_dir_all(elsewhere.parent().unwrap());
    }

    #[test]
    fn a_command_line_without_orbit_gives_nothing() {
        assert!(dirs_from_cmdline("deno run -A C:\\outro\\server.ts").is_empty());
        assert!(dirs_from_cmdline("deno run orbit/relativo.ts").is_empty());
    }

    #[test]
    fn reads_a_config_flag_path() {
        #[cfg(windows)]
        let line = "deno task --config=C:\\exemplo\\orbit-pj\\deno.json start";
        #[cfg(not(windows))]
        let line = "deno task --config=/exemplo/orbit-pj/deno.json start";
        let dirs = dirs_from_cmdline(line);
        assert!(dirs.iter().any(|d| d.ends_with("orbit-pj")), "{dirs:?}");
    }

    #[test]
    fn powershell_options_enforce_timeout_cap_and_job_adoption() {
        let opts = powershell_run_options();
        assert_eq!(opts.timeout, std::time::Duration::from_secs(5));
        assert_eq!(opts.poll_interval, std::time::Duration::from_millis(50));
        assert!(opts.stdin.is_none());
        assert!(!opts.capture_stderr);
        assert_eq!(opts.max_output_bytes, Some(256 * 1024));
        assert!(opts.adopt_job);
    }
}
