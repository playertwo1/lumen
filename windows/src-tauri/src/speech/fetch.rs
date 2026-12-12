// Resilient download of one model file: resume with Range, a sidecar with the identity of the
// partial, SHA-256 of the whole file, atomic promotion, one writer per file, honest errors.
//
// Rules (docs/superpowers/specs/2026-12-10-arara-070-ditado-pt-br.md, section 5):
// - the partial (`<name>.part`) only counts with its sidecar (`<name>.part.json`): URL without
//   query, expected size and expected hash must be the ones asked for now, otherwise it is dropped;
// - a resume is accepted only when the server answers 206 with a Content-Range that starts at the
//   partial's size and has the expected total (and the same ETag, when one was seen);
// - 200 to a Range request, a different total or a different ETag: the partial is dropped and the
//   file starts over;
// - a partial with the exact size is promoted only after its SHA-256 matches, never by size;
// - the final file is touched only by the atomic rename of a verified file.

use std::collections::HashSet;
use std::future::Future;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};

/// What the user is told. Never carries a URL, a path or a credential.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Space,
    Permission,
    Timeout,
    Http(u16),
    Network,
    Integrity,
    Busy,
    Cancelled,
    Disk,
}

impl Kind {
    pub fn code(self) -> String {
        match self {
            Kind::Space => "disk_full".into(),
            Kind::Permission => "permission".into(),
            Kind::Timeout => "timeout".into(),
            Kind::Http(s) => format!("http_{s}"),
            Kind::Network => "network".into(),
            Kind::Integrity => "integrity".into(),
            Kind::Busy => "busy".into(),
            Kind::Cancelled => "cancelled".into(),
            Kind::Disk => "disk".into(),
        }
    }

    /// Worth trying again after a wait. Space, permission and integrity never are.
    pub fn transient(self) -> bool {
        match self {
            Kind::Timeout | Kind::Network => true,
            Kind::Http(s) => s == 408 || s == 429 || (500..600).contains(&s),
            _ => false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct FetchError {
    pub kind: Kind,
    pub file: String,
    pub status: Option<u16>,
    pub bytes: u64,
    pub total: u64,
    /// Which step failed: "conexao", "download", "gravacao", "verificacao", "promocao".
    pub step: &'static str,
}

impl FetchError {
    /// The sentence the Settings page shows, in Portuguese.
    pub fn message(&self) -> String {
        let f = &self.file;
        match self.kind {
            Kind::Space => {
                format!("{f}: não há espaço livre no disco. Libere espaço e tente de novo.")
            }
            Kind::Permission => {
                format!("{f}: o Lumen não tem permissão para gravar na pasta dos modelos.")
            }
            Kind::Timeout => {
                format!("{f}: o servidor demorou demais para responder. Tente de novo mais tarde.")
            }
            Kind::Http(407) => format!("{f}: o proxy da rede exige autenticação (HTTP 407)."),
            Kind::Http(s) => format!("{f}: o servidor respondeu com erro HTTP {s}."),
            Kind::Network => {
                format!("{f}: falha de rede ou de proxy; a conexão não foi concluída.")
            }
            Kind::Integrity => format!(
                "{f}: o arquivo recebido não é o esperado (verificação de integridade falhou)."
            ),
            Kind::Busy => format!("{f}: este arquivo já está sendo baixado."),
            Kind::Cancelled => format!("{f}: download cancelado."),
            Kind::Disk => format!("{f}: erro ao gravar no disco."),
        }
    }

    /// Copyable text for a bug report: model, step, status, bytes, code. No URL, no query, no
    /// credentials, no user path.
    pub fn diagnostic(&self, model: &str) -> String {
        format!(
            "modelo={model} arquivo={} etapa={} status={} bytes={}/{} codigo={}",
            self.file,
            self.step,
            self.status
                .map(|s| s.to_string())
                .unwrap_or_else(|| "-".into()),
            self.bytes,
            self.total,
            self.kind.code()
        )
    }
}

fn err(kind: Kind, spec: &Spec, step: &'static str, status: Option<u16>, bytes: u64) -> FetchError {
    FetchError {
        kind,
        file: spec.name.to_string(),
        status,
        bytes,
        total: spec.size,
        step,
    }
}

/// Maps an I/O error to an honest category.
pub fn classify_io(e: &std::io::Error) -> Kind {
    // 112 = ERROR_DISK_FULL, 39 = ERROR_HANDLE_DISK_FULL (Windows); 28 = ENOSPC, 122 = EDQUOT (Unix).
    match e.raw_os_error() {
        Some(112) | Some(39) | Some(28) | Some(122) => return Kind::Space,
        Some(5) | Some(13) | Some(1) | Some(30) => return Kind::Permission,
        _ => {}
    }
    match e.kind() {
        std::io::ErrorKind::StorageFull | std::io::ErrorKind::QuotaExceeded => Kind::Space,
        std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem => {
            Kind::Permission
        }
        _ => Kind::Disk,
    }
}

fn classify_reqwest(e: &reqwest::Error) -> Kind {
    if e.is_timeout() {
        Kind::Timeout
    } else {
        // The message of a reqwest error can carry the URL: it is never used.
        Kind::Network
    }
}

/// The URL as stored and logged: no query, no fragment, no credentials.
pub fn clean_url(url: &str) -> String {
    let cut = url.split(['?', '#']).next().unwrap_or("");
    match cut.split_once("://") {
        Some((scheme, rest)) => {
            let (authority, path) = match rest.find('/') {
                Some(i) => (&rest[..i], &rest[i..]),
                None => (rest, ""),
            };
            let host = authority.rsplit('@').next().unwrap_or(authority);
            format!("{scheme}://{host}{path}")
        }
        None => cut.to_string(),
    }
}

pub struct Spec<'a> {
    pub name: &'a str,
    pub url: &'a str,
    pub size: u64,
    pub sha256: &'a str,
}

/// The waiting between attempts, replaceable in tests.
pub trait Clock: Send + Sync {
    fn sleep(&self, d: Duration) -> Pin<Box<dyn Future<Output = ()> + Send + '_>>;
}

pub struct RealClock;

impl Clock for RealClock {
    fn sleep(&self, d: Duration) -> Pin<Box<dyn Future<Output = ()> + Send + '_>> {
        Box::pin(tokio::time::sleep(d))
    }
}

#[derive(Clone)]
pub struct Policy {
    pub max_attempts: u32,
    pub base_delay: Duration,
    pub max_delay: Duration,
}

impl Default for Policy {
    fn default() -> Self {
        Policy {
            max_attempts: 4,
            base_delay: Duration::from_secs(2),
            max_delay: Duration::from_secs(30),
        }
    }
}

impl Policy {
    fn delay(&self, attempt: u32, retry_after: Option<Duration>) -> Duration {
        let exp = self
            .base_delay
            .saturating_mul(1u32 << attempt.saturating_sub(1).min(10));
        retry_after
            .map(|r| r.min(Duration::from_secs(60)))
            .unwrap_or_else(|| exp.min(self.max_delay))
    }
}

#[derive(Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);

impl CancelToken {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// One writer per file: a second download of the same file is refused while the first lives.
fn busy() -> &'static Mutex<HashSet<PathBuf>> {
    static B: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    B.get_or_init(|| Mutex::new(HashSet::new()))
}

struct FileLock(PathBuf);

impl FileLock {
    fn take(path: &Path) -> Option<FileLock> {
        busy()
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(path.to_path_buf())
            .then(|| FileLock(path.to_path_buf()))
    }
}

impl Drop for FileLock {
    fn drop(&mut self) {
        busy()
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&self.0);
    }
}

#[derive(Serialize, Deserialize, PartialEq, Debug)]
struct Meta {
    url: String,
    size: u64,
    sha256: String,
    etag: Option<String>,
}

fn part_path(dest: &Path) -> PathBuf {
    let mut s = dest.as_os_str().to_owned();
    s.push(".part");
    PathBuf::from(s)
}

fn meta_path(dest: &Path) -> PathBuf {
    let mut s = dest.as_os_str().to_owned();
    s.push(".part.json");
    PathBuf::from(s)
}

fn discard(dest: &Path) {
    let _ = std::fs::remove_file(part_path(dest));
    let _ = std::fs::remove_file(meta_path(dest));
}

fn hex(d: &[u8]) -> String {
    d.iter().map(|b| format!("{b:02x}")).collect()
}

/// SHA-256 state after the first `len` bytes of a file (blocking: call from `spawn_blocking`).
fn hash_file(path: &Path) -> std::io::Result<(ring::digest::Context, u64)> {
    let mut ctx = ring::digest::Context::new(&ring::digest::SHA256);
    let mut f = std::fs::File::open(path)?;
    let mut buf = vec![0u8; 1 << 20];
    let mut n = 0u64;
    loop {
        let r = f.read(&mut buf)?;
        if r == 0 {
            break;
        }
        ctx.update(&buf[..r]);
        n += r as u64;
    }
    Ok((ctx, n))
}

enum Attempt {
    Done,
    /// Try again after a wait (the error is kept if the attempts run out).
    Retry(FetchError, Option<Duration>),
    /// The partial was wrong: it was dropped, start over right away (does not use an attempt twice).
    Restart,
    Fail(FetchError),
}

/// Downloads `spec` into `dest` (a file in the model's folder). `progress` gets the bytes of this
/// file that are on disk and verified as belonging to it so far.
pub async fn fetch(
    client: &reqwest::Client,
    spec: &Spec<'_>,
    dest: &Path,
    policy: &Policy,
    clock: &dyn Clock,
    cancel: &CancelToken,
    progress: &mut (dyn FnMut(u64) + Send),
) -> Result<(), FetchError> {
    let Some(_lock) = FileLock::take(dest) else {
        return Err(err(Kind::Busy, spec, "conexao", None, 0));
    };
    let mut attempt = 0u32;
    let mut restarts = 0u32;
    loop {
        if cancel.is_cancelled() {
            return Err(err(Kind::Cancelled, spec, "conexao", None, 0));
        }
        match once(client, spec, dest, cancel, progress).await {
            Attempt::Done => return Ok(()),
            Attempt::Fail(e) => return Err(e),
            Attempt::Restart => {
                restarts += 1;
                if restarts > 2 {
                    return Err(err(Kind::Integrity, spec, "verificacao", None, 0));
                }
            }
            Attempt::Retry(e, retry_after) => {
                attempt += 1;
                if attempt >= policy.max_attempts || !e.kind.transient() {
                    return Err(e);
                }
                clock.sleep(policy.delay(attempt, retry_after)).await;
            }
        }
    }
}

async fn once(
    client: &reqwest::Client,
    spec: &Spec<'_>,
    dest: &Path,
    cancel: &CancelToken,
    progress: &mut (dyn FnMut(u64) + Send),
) -> Attempt {
    // The folder must exist and be writable before anything else.
    if let Some(dir) = dest.parent() {
        if let Err(e) = std::fs::create_dir_all(dir) {
            return Attempt::Fail(err(classify_io(&e), spec, "gravacao", None, 0));
        }
    }
    let part = part_path(dest);
    let meta_file = meta_path(dest);
    let want = Meta {
        url: clean_url(spec.url),
        size: spec.size,
        sha256: spec.sha256.to_string(),
        etag: None,
    };

    // 1. Is the partial of this very file and version?
    let mut etag: Option<String> = None;
    let mut have: u64 = 0;
    if part.exists() {
        let stored: Option<Meta> = std::fs::read(&meta_file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok());
        match stored {
            Some(m) if m.url == want.url && m.size == want.size && m.sha256 == want.sha256 => {
                etag = m.etag;
                have = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
                if have > spec.size {
                    discard(dest);
                    have = 0;
                    etag = None;
                }
            }
            _ => {
                discard(dest);
            }
        }
    }
    // 2. The exact size is not proof: promote only after the hash.
    if have == spec.size && have > 0 {
        let p = part.clone();
        let res = tokio::task::spawn_blocking(move || hash_file(&p)).await;
        match res {
            Ok(Ok((ctx, n)))
                if n == spec.size && hex(ctx.clone().finish().as_ref()) == spec.sha256 =>
            {
                return promote(spec, dest, &part, &meta_file);
            }
            _ => {
                discard(dest);
                have = 0;
                etag = None;
            }
        }
    }

    // 3. The request.
    let mut req = client.get(spec.url);
    if have > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={have}-"));
        if let Some(t) = &etag {
            req = req.header(reqwest::header::IF_RANGE, t.as_str());
        }
    }
    let response = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            return Attempt::Retry(err(classify_reqwest(&e), spec, "conexao", None, have), None)
        }
    };
    let status = response.status().as_u16();
    let headers = response.headers().clone();
    let header = |n: &str| {
        headers
            .get(n)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let retry_after = header("retry-after")
        .and_then(|v| v.trim().parse::<u64>().ok())
        .map(Duration::from_secs);

    let resumed = match status {
        206 if have > 0 => {
            // Offset, total and identity of the object, all before appending anything.
            let range_ok = header("content-range")
                .and_then(|v| {
                    let v = v.strip_prefix("bytes ")?.to_string();
                    let (r, t) = v.split_once('/')?;
                    let (s, _e) = r.split_once('-')?;
                    Some((s.trim().parse::<u64>().ok()?, t.trim().parse::<u64>().ok()?))
                })
                .map(|(s, t)| s == have && t == spec.size)
                .unwrap_or(false);
            let same_object = match (&etag, header("etag")) {
                (Some(a), Some(b)) => *a == b,
                (Some(_), None) => false,
                _ => true,
            };
            if !range_ok || !same_object {
                discard(dest);
                return Attempt::Restart;
            }
            true
        }
        // The server ignored the Range (or answered a plain 206 we did not ask for): it sends the
        // whole object, so the partial is dropped and this response is the new start.
        200 => false,
        416 => {
            discard(dest);
            return Attempt::Restart;
        }
        206 => {
            // 206 without a Range request: not something to trust.
            return Attempt::Fail(err(Kind::Http(206), spec, "conexao", Some(206), have));
        }
        s => {
            let e = err(Kind::Http(s), spec, "conexao", Some(s), have);
            return if e.kind.transient() {
                Attempt::Retry(e, retry_after)
            } else {
                Attempt::Fail(e)
            };
        }
    };

    if !resumed {
        // Whole object: its size must be the expected one when announced.
        if let Some(len) = response.content_length() {
            if len != spec.size {
                discard(dest);
                return Attempt::Fail(err(Kind::Integrity, spec, "conexao", Some(status), 0));
            }
        }
        discard(dest);
        have = 0;
    }
    let new_etag = header("etag").or(if resumed { etag.clone() } else { None });
    let meta = Meta {
        etag: new_etag,
        ..want
    };
    if let Err(e) = std::fs::write(&meta_file, serde_json::to_vec(&meta).unwrap_or_default()) {
        return Attempt::Fail(err(classify_io(&e), spec, "gravacao", Some(status), have));
    }

    // 4. Hash state: the bytes already there first (the partial's own hash, from disk).
    let (mut ctx, mut got) = if resumed {
        let p = part.clone();
        match tokio::task::spawn_blocking(move || hash_file(&p)).await {
            Ok(Ok((c, n))) if n == have => (c, n),
            _ => {
                discard(dest);
                return Attempt::Restart;
            }
        }
    } else {
        (ring::digest::Context::new(&ring::digest::SHA256), 0)
    };
    let open = if resumed {
        std::fs::OpenOptions::new().append(true).open(&part)
    } else {
        std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&part)
    };
    let mut out = match open {
        Ok(f) => f,
        Err(e) => return Attempt::Fail(err(classify_io(&e), spec, "gravacao", Some(status), got)),
    };
    progress(got);

    // 5. The body.
    let mut response = response;
    loop {
        if cancel.is_cancelled() {
            let _ = out.flush();
            return Attempt::Fail(err(Kind::Cancelled, spec, "download", Some(status), got));
        }
        let chunk = match response.chunk().await {
            Ok(Some(c)) => c,
            Ok(None) => break,
            Err(e) => {
                let _ = out.flush();
                return Attempt::Retry(
                    err(classify_reqwest(&e), spec, "download", Some(status), got),
                    None,
                );
            }
        };
        ctx.update(&chunk);
        if let Err(e) = out.write_all(&chunk) {
            return Attempt::Fail(err(classify_io(&e), spec, "gravacao", Some(status), got));
        }
        got += chunk.len() as u64;
        if got > spec.size {
            discard(dest);
            return Attempt::Fail(err(Kind::Integrity, spec, "verificacao", Some(status), got));
        }
        progress(got);
    }
    if let Err(e) = out.flush().and_then(|_| out.sync_all()) {
        return Attempt::Fail(err(classify_io(&e), spec, "gravacao", Some(status), got));
    }
    drop(out);

    // 6. Short: keep the partial (it is a prefix of the right object) and try again.
    if got < spec.size {
        return Attempt::Retry(
            err(Kind::Network, spec, "download", Some(status), got),
            None,
        );
    }
    if hex(ctx.finish().as_ref()) != spec.sha256 {
        discard(dest);
        return Attempt::Fail(err(Kind::Integrity, spec, "verificacao", Some(status), got));
    }
    promote(spec, dest, &part, &meta_file)
}

fn promote(spec: &Spec, dest: &Path, part: &Path, meta: &Path) -> Attempt {
    // Atomic over the old file: the previous good model stays until this moment.
    if let Err(e) = std::fs::rename(part, dest) {
        return Attempt::Fail(err(classify_io(&e), spec, "promocao", None, spec.size));
    }
    let _ = std::fs::remove_file(meta);
    Attempt::Done
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn data(n: usize) -> Vec<u8> {
        let mut x: u32 = 12345;
        (0..n)
            .map(|_| {
                x = x.wrapping_mul(1664525).wrapping_add(1013904223);
                (x >> 24) as u8
            })
            .collect()
    }

    fn sha(d: &[u8]) -> String {
        hex(ring::digest::digest(&ring::digest::SHA256, d).as_ref())
    }

    #[derive(Clone)]
    enum Script {
        /// Serve the object normally (Range honoured when `ranges`).
        Serve,
        /// Send this fraction of the body, then drop the connection.
        CutAt(f64),
        Status(u16),
        /// Send headers, then say nothing.
        Stall,
    }

    struct Server {
        url: String,
        requests: Arc<Mutex<Vec<Option<String>>>>,
    }

    /// `scripts[i]` is for the i-th request; later requests use `Serve`.
    async fn serve(
        body: Vec<u8>,
        ranges: bool,
        etag: &'static str,
        scripts: Vec<Script>,
    ) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/model.bin?token=SECRET",
            listener.local_addr().unwrap()
        );
        let requests: Arc<Mutex<Vec<Option<String>>>> = Arc::new(Mutex::new(Vec::new()));
        let log = requests.clone();
        let scripts = Arc::new(scripts);
        tokio::spawn(async move {
            let mut n = 0usize;
            loop {
                let Ok((mut s, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = Vec::new();
                let mut tmp = [0u8; 2048];
                while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    match s.read(&mut tmp).await {
                        Ok(0) | Err(_) => break,
                        Ok(k) => buf.extend_from_slice(&tmp[..k]),
                    }
                }
                let text = String::from_utf8_lossy(&buf).to_string();
                let range = text
                    .lines()
                    .find(|l| l.to_ascii_lowercase().starts_with("range:"))
                    .map(|l| l[6..].trim().to_string());
                log.lock().unwrap().push(range.clone());
                let script = scripts.get(n).cloned().unwrap_or(Script::Serve);
                n += 1;
                let body = body.clone();
                tokio::spawn(async move {
                    let total = body.len();
                    let start = match (&range, ranges) {
                        (Some(r), true) => r
                            .trim_start_matches("bytes=")
                            .trim_end_matches('-')
                            .parse::<usize>()
                            .unwrap_or(0),
                        _ => 0,
                    };
                    match script {
                        Script::Status(code) => {
                            let head = format!("HTTP/1.1 {code} X\r\nRetry-After: 1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                            let _ = s.write_all(head.as_bytes()).await;
                        }
                        Script::Stall => {
                            let _ = s
                                .write_all(
                                    format!("HTTP/1.1 200 OK\r\nContent-Length: {total}\r\n\r\n")
                                        .as_bytes(),
                                )
                                .await;
                            tokio::time::sleep(Duration::from_secs(5)).await;
                        }
                        Script::Serve | Script::CutAt(_) => {
                            let part = &body[start..];
                            let head = if start > 0 {
                                format!(
                                    "HTTP/1.1 206 Partial Content\r\nETag: {etag}\r\nContent-Range: bytes {start}-{}/{total}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                    total - 1,
                                    part.len()
                                )
                            } else {
                                format!("HTTP/1.1 200 OK\r\nETag: {etag}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", part.len())
                            };
                            let _ = s.write_all(head.as_bytes()).await;
                            let send = match script {
                                Script::CutAt(f) => (part.len() as f64 * f) as usize,
                                _ => part.len(),
                            };
                            let _ = s.write_all(&part[..send]).await;
                            let _ = s.flush().await;
                        }
                    }
                });
            }
        });
        Server { url, requests }
    }

    struct FakeClock(Mutex<Vec<Duration>>);
    impl Clock for FakeClock {
        fn sleep(&self, d: Duration) -> Pin<Box<dyn Future<Output = ()> + Send + '_>> {
            self.0.lock().unwrap().push(d);
            Box::pin(async {})
        }
    }
    fn clock() -> FakeClock {
        FakeClock(Mutex::new(Vec::new()))
    }

    fn client(read_ms: u64) -> reqwest::Client {
        reqwest::Client::builder()
            .no_proxy()
            .read_timeout(Duration::from_millis(read_ms))
            .build()
            .unwrap()
    }

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "lumen-fetch-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    async fn run(
        srv: &Server,
        body: &[u8],
        dir: &Path,
        policy: &Policy,
        ck: &FakeClock,
        c: &reqwest::Client,
    ) -> Result<(), FetchError> {
        let hash = sha(body);
        let spec = Spec {
            name: "model.bin",
            url: &srv.url,
            size: body.len() as u64,
            sha256: &hash,
        };
        fetch(
            c,
            &spec,
            &dir.join("model.bin"),
            policy,
            ck,
            &CancelToken::default(),
            &mut |_| {},
        )
        .await
    }

    fn one_try() -> Policy {
        Policy {
            max_attempts: 1,
            ..Policy::default()
        }
    }

    #[tokio::test]
    async fn resumes_only_the_rest_after_a_cut_at_40_percent() {
        let body = data(100_000);
        let dir = tmp("m01");
        let srv = serve(body.clone(), true, "\"v1\"", vec![Script::CutAt(0.4)]).await;
        let ck = clock();
        // First run "the app closes": a single attempt, the partial stays.
        let e = run(&srv, &body, &dir, &one_try(), &ck, &client(2000))
            .await
            .unwrap_err();
        assert!(e.kind.transient());
        let part_len = std::fs::metadata(part_path(&dir.join("model.bin")))
            .unwrap()
            .len();
        assert_eq!(part_len, 40_000);
        assert!(!dir.join("model.bin").exists());
        // Second run: reopened, resumes.
        run(&srv, &body, &dir, &Policy::default(), &ck, &client(2000))
            .await
            .unwrap();
        let reqs = srv.requests.lock().unwrap().clone();
        assert_eq!(reqs, vec![None, Some("bytes=40000-".to_string())]);
        assert_eq!(std::fs::read(dir.join("model.bin")).unwrap(), body);
        assert!(!part_path(&dir.join("model.bin")).exists());
        assert!(!meta_path(&dir.join("model.bin")).exists());
    }

    #[tokio::test]
    async fn retries_inside_one_run_with_growing_waits() {
        let body = data(50_000);
        let dir = tmp("backoff");
        let srv = serve(
            body.clone(),
            true,
            "\"v1\"",
            vec![Script::CutAt(0.4), Script::CutAt(0.5)],
        )
        .await;
        let ck = clock();
        run(&srv, &body, &dir, &Policy::default(), &ck, &client(2000))
            .await
            .unwrap();
        assert_eq!(
            *ck.0.lock().unwrap(),
            vec![Duration::from_secs(2), Duration::from_secs(4)]
        );
        assert_eq!(std::fs::read(dir.join("model.bin")).unwrap(), body);
    }

    #[tokio::test]
    async fn server_without_range_restarts_from_zero() {
        let body = data(60_000);
        let dir = tmp("norange");
        let srv = serve(body.clone(), false, "\"v1\"", vec![Script::CutAt(0.4)]).await;
        let ck = clock();
        assert!(run(&srv, &body, &dir, &one_try(), &ck, &client(2000))
            .await
            .is_err());
        run(&srv, &body, &dir, &Policy::default(), &ck, &client(2000))
            .await
            .unwrap();
        assert_eq!(std::fs::read(dir.join("model.bin")).unwrap(), body);
    }

    #[tokio::test]
    async fn partial_of_another_version_is_dropped() {
        let body = data(40_000);
        let dir = tmp("version");
        let dest = dir.join("model.bin");
        // A partial that belongs to another URL/version, with garbage in it.
        std::fs::write(part_path(&dest), vec![7u8; 10_000]).unwrap();
        let old = Meta {
            url: "http://127.0.0.1/old/model.bin".into(),
            size: 40_000,
            sha256: sha(&body),
            etag: None,
        };
        std::fs::write(meta_path(&dest), serde_json::to_vec(&old).unwrap()).unwrap();
        let srv = serve(body.clone(), true, "\"v1\"", vec![]).await;
        run(
            &srv,
            &body,
            &dir,
            &Policy::default(),
            &clock(),
            &client(2000),
        )
        .await
        .unwrap();
        assert_eq!(srv.requests.lock().unwrap().clone(), vec![None]);
        assert_eq!(std::fs::read(&dest).unwrap(), body);
        // A partial without sidecar is dropped too.
        let dir2 = tmp("nometa");
        std::fs::write(part_path(&dir2.join("model.bin")), vec![7u8; 10_000]).unwrap();
        run(
            &srv,
            &body,
            &dir2,
            &Policy::default(),
            &clock(),
            &client(2000),
        )
        .await
        .unwrap();
        assert_eq!(std::fs::read(dir2.join("model.bin")).unwrap(), body);
    }

    #[tokio::test]
    async fn object_changed_on_the_server_restarts() {
        let body = data(40_000);
        let dir = tmp("changed");
        let dest = dir.join("model.bin");
        // Same URL and hash on record, but the partial came with another ETag.
        std::fs::write(part_path(&dest), &body[..10_000]).unwrap();
        let srv = serve(body.clone(), true, "\"v2\"", vec![]).await;
        let m = Meta {
            url: clean_url(&srv.url),
            size: 40_000,
            sha256: sha(&body),
            etag: Some("\"v1\"".into()),
        };
        std::fs::write(meta_path(&dest), serde_json::to_vec(&m).unwrap()).unwrap();
        run(
            &srv,
            &body,
            &dir,
            &Policy::default(),
            &clock(),
            &client(2000),
        )
        .await
        .unwrap();
        let reqs = srv.requests.lock().unwrap().clone();
        assert_eq!(reqs, vec![Some("bytes=10000-".to_string()), None]);
        assert_eq!(std::fs::read(&dest).unwrap(), body);
    }

    #[tokio::test]
    async fn exact_size_partial_is_not_ready_without_the_hash() {
        let body = data(30_000);
        let dir = tmp("exact");
        let dest = dir.join("model.bin");
        let srv = serve(body.clone(), true, "\"v1\"", vec![]).await;
        let hash = sha(&body);
        let m = Meta {
            url: clean_url(&srv.url),
            size: 30_000,
            sha256: hash.clone(),
            etag: None,
        };
        // Right size, wrong bytes.
        std::fs::write(part_path(&dest), vec![1u8; 30_000]).unwrap();
        std::fs::write(meta_path(&dest), serde_json::to_vec(&m).unwrap()).unwrap();
        run(
            &srv,
            &body,
            &dir,
            &Policy::default(),
            &clock(),
            &client(2000),
        )
        .await
        .unwrap();
        assert_eq!(
            srv.requests.lock().unwrap().len(),
            1,
            "wrong bytes: downloaded again"
        );
        assert_eq!(std::fs::read(&dest).unwrap(), body);
        // Right size, right bytes: promoted with no request.
        std::fs::remove_file(&dest).unwrap();
        std::fs::write(part_path(&dest), &body).unwrap();
        std::fs::write(meta_path(&dest), serde_json::to_vec(&m).unwrap()).unwrap();
        run(
            &srv,
            &body,
            &dir,
            &Policy::default(),
            &clock(),
            &client(2000),
        )
        .await
        .unwrap();
        assert_eq!(srv.requests.lock().unwrap().len(), 1, "no new request");
        assert_eq!(std::fs::read(&dest).unwrap(), body);
    }

    #[tokio::test]
    async fn wrong_hash_fails_once_and_keeps_the_good_model() {
        let body = data(20_000);
        let dir = tmp("hash");
        let dest = dir.join("model.bin");
        std::fs::write(&dest, b"previous good model").unwrap();
        let srv = serve(body.clone(), true, "\"v1\"", vec![]).await;
        let spec = Spec {
            name: "model.bin",
            url: &srv.url,
            size: body.len() as u64,
            sha256: &sha(b"other"),
        };
        let ck = clock();
        let e = fetch(
            &client(2000),
            &spec,
            &dest,
            &Policy::default(),
            &ck,
            &CancelToken::default(),
            &mut |_| {},
        )
        .await
        .unwrap_err();
        assert_eq!(e.kind, Kind::Integrity);
        assert_eq!(srv.requests.lock().unwrap().len(), 1, "no loop");
        assert!(ck.0.lock().unwrap().is_empty());
        assert_eq!(std::fs::read(&dest).unwrap(), b"previous good model");
        assert!(!part_path(&dest).exists());
    }

    #[tokio::test]
    async fn http_errors_have_honest_categories_and_limits() {
        let body = data(1000);
        // 403: once, no waiting.
        let dir = tmp("403");
        let srv = serve(body.clone(), true, "\"v1\"", vec![Script::Status(403)]).await;
        let ck = clock();
        let e = run(&srv, &body, &dir, &Policy::default(), &ck, &client(2000))
            .await
            .unwrap_err();
        assert_eq!(e.kind, Kind::Http(403));
        assert_eq!(srv.requests.lock().unwrap().len(), 1);
        assert!(ck.0.lock().unwrap().is_empty());
        assert!(e.message().contains("HTTP 403"));
        // 429 then 503 then ok: waits, then succeeds.
        let dir = tmp("429");
        let srv = serve(
            body.clone(),
            true,
            "\"v1\"",
            vec![Script::Status(429), Script::Status(503)],
        )
        .await;
        let ck = clock();
        run(&srv, &body, &dir, &Policy::default(), &ck, &client(2000))
            .await
            .unwrap();
        assert_eq!(ck.0.lock().unwrap().len(), 2);
        // 5xx forever: stops at the limit.
        let dir = tmp("5xx");
        let srv = serve(body.clone(), true, "\"v1\"", vec![Script::Status(500); 10]).await;
        let ck = clock();
        let e = run(&srv, &body, &dir, &Policy::default(), &ck, &client(2000))
            .await
            .unwrap_err();
        assert_eq!(e.kind, Kind::Http(500));
        assert_eq!(srv.requests.lock().unwrap().len(), 4);
        assert_eq!(ck.0.lock().unwrap().len(), 3);
        // 407 reads as a proxy problem.
        assert!(err(
            Kind::Http(407),
            &Spec {
                name: "m",
                url: "",
                size: 1,
                sha256: ""
            },
            "conexao",
            Some(407),
            0
        )
        .message()
        .contains("proxy"));
    }

    #[tokio::test]
    async fn stalled_server_is_a_timeout_and_is_retried_within_the_limit() {
        let body = data(1000);
        let dir = tmp("timeout");
        let srv = serve(
            body.clone(),
            true,
            "\"v1\"",
            vec![Script::Stall, Script::Stall],
        )
        .await;
        let ck = clock();
        let p = Policy {
            max_attempts: 2,
            ..Policy::default()
        };
        let e = run(&srv, &body, &dir, &p, &ck, &client(150))
            .await
            .unwrap_err();
        assert_eq!(e.kind, Kind::Timeout);
        assert_eq!(srv.requests.lock().unwrap().len(), 2);
        assert_eq!(ck.0.lock().unwrap().len(), 1);
        assert!(e.message().contains("demorou"));
    }

    #[tokio::test]
    async fn refused_connection_is_a_network_error() {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/x", l.local_addr().unwrap());
        drop(l);
        let dir = tmp("refused");
        let spec = Spec {
            name: "model.bin",
            url: &url,
            size: 10,
            sha256: &sha(b"x"),
        };
        let e = fetch(
            &client(10_000),
            &spec,
            &dir.join("model.bin"),
            &one_try(),
            &clock(),
            &CancelToken::default(),
            &mut |_| {},
        )
        .await
        .unwrap_err();
        assert_eq!(e.kind, Kind::Network);
    }

    #[tokio::test]
    async fn cancel_then_resume_and_one_writer_per_file() {
        let body = data(200_000);
        let dir = tmp("cancel");
        let dest = dir.join("model.bin");
        let srv = serve(body.clone(), true, "\"v1\"", vec![]).await;
        let hash = sha(&body);
        let spec = Spec {
            name: "model.bin",
            url: &srv.url,
            size: body.len() as u64,
            sha256: &hash,
        };
        let ck = clock();
        let c = client(2000);
        // Cancelled as soon as the first bytes are in.
        let token = CancelToken::default();
        let t2 = token.clone();
        let e = fetch(
            &c,
            &spec,
            &dest,
            &Policy::default(),
            &ck,
            &token,
            &mut |n| {
                if n > 0 {
                    t2.cancel()
                }
            },
        )
        .await
        .unwrap_err();
        assert_eq!(e.kind, Kind::Cancelled);
        assert!(!dest.exists());
        // The lock was released: a new run (a new token) resumes and completes.
        fetch(
            &c,
            &spec,
            &dest,
            &Policy::default(),
            &ck,
            &CancelToken::default(),
            &mut |_| {},
        )
        .await
        .unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), body);
        // While one writer holds the file, a second one is refused.
        let guard = FileLock::take(&dest).unwrap();
        let e = fetch(
            &c,
            &spec,
            &dest,
            &Policy::default(),
            &ck,
            &CancelToken::default(),
            &mut |_| {},
        )
        .await
        .unwrap_err();
        assert_eq!(e.kind, Kind::Busy);
        drop(guard);
    }

    #[test]
    fn io_errors_are_classified_and_diagnostics_have_no_secrets() {
        assert_eq!(
            classify_io(&std::io::Error::from_raw_os_error(if cfg!(windows) {
                112
            } else {
                28
            })),
            Kind::Space
        );
        assert_eq!(
            classify_io(&std::io::Error::from(std::io::ErrorKind::PermissionDenied)),
            Kind::Permission
        );
        assert_eq!(
            classify_io(&std::io::Error::from(std::io::ErrorKind::StorageFull)),
            Kind::Space
        );
        assert!(
            !Kind::Space.transient()
                && !Kind::Permission.transient()
                && !Kind::Integrity.transient()
        );
        assert!(
            Kind::Http(429).transient()
                && Kind::Http(503).transient()
                && !Kind::Http(403).transient()
        );
        assert_eq!(
            clean_url("https://user:pw@host.example/a/b.bin?token=SECRET#x"),
            "https://host.example/a/b.bin"
        );
        let e = FetchError {
            kind: Kind::Http(403),
            file: "model.bin".into(),
            status: Some(403),
            bytes: 5,
            total: 10,
            step: "conexao",
        };
        let d = e.diagnostic("parakeet");
        assert_eq!(
            d,
            "modelo=parakeet arquivo=model.bin etapa=conexao status=403 bytes=5/10 codigo=http_403"
        );
        assert!(!d.contains("SECRET") && !d.contains("Users") && !d.contains("://"));
    }
}
