// Small append-only log at %LOCALAPPDATA%\Coucou\coucou.log (Windows) or
// ~/.local/share/coucou/coucou.log (Linux) — the equivalent of nbLog() in
// HookServer.swift. Nothing leaves the machine.

use std::fs::{File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, PoisonError};

use crate::{platform, settings};

const MAX_LOG_BYTES: u64 = 1_000_000;

struct Logger {
    path: PathBuf,
    max_bytes: u64,
    writer: Option<BufWriter<File>>,
    bytes_written: u64,
}

impl Logger {
    fn new(path: PathBuf, max_bytes: u64) -> Self {
        Self {
            path,
            max_bytes,
            writer: None,
            bytes_written: 0,
        }
    }

    fn backup_path(&self) -> PathBuf {
        let mut os = self.path.as_os_str().to_os_string();
        os.push(".old");
        PathBuf::from(os)
    }

    fn open_append(path: &Path) -> std::io::Result<File> {
        let mut options = OpenOptions::new();
        options.create(true).append(true);
        // Readable by us only, like the macOS log.
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options.open(path)
    }

    fn rotate(&mut self) {
        if let Some(mut writer) = self.writer.take() {
            let _ = writer.flush();
        }
        let backup = self.backup_path();
        if std::fs::rename(&self.path, &backup).is_err() {
            let _ = std::fs::remove_file(&self.path);
        }
        self.bytes_written = 0;
    }

    fn ensure_writer(&mut self) -> Option<&mut BufWriter<File>> {
        if self.writer.is_none() {
            if let Some(dir) = self.path.parent() {
                if platform::ensure_private_dir(dir).is_err() {
                    return None;
                }
            }
            let existing_len = std::fs::metadata(&self.path).map(|m| m.len()).unwrap_or(0);
            if existing_len >= self.max_bytes {
                self.rotate();
            } else {
                self.bytes_written = existing_len;
            }
            let file = Self::open_append(&self.path).ok()?;
            self.writer = Some(BufWriter::new(file));
        }
        self.writer.as_mut()
    }

    fn write_formatted(&mut self, formatted: &str) {
        if self.bytes_written >= self.max_bytes {
            self.rotate();
        }
        let Some(writer) = self.ensure_writer() else {
            return;
        };
        if writer.write_all(formatted.as_bytes()).is_ok() && writer.flush().is_ok() {
            self.bytes_written = self.bytes_written.saturating_add(formatted.len() as u64);
        } else {
            self.writer = None;
        }
    }

    fn flush(&mut self) {
        if let Some(writer) = self.writer.as_mut() {
            let _ = writer.flush();
        }
    }
}

static LOGGER: LazyLock<Mutex<Logger>> = LazyLock::new(|| {
    Mutex::new(Logger::new(
        settings::local_dir().join("coucou.log"),
        MAX_LOG_BYTES,
    ))
});

pub fn line(message: impl AsRef<str>) {
    let t = platform::local_time();
    let formatted = format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02} {}\n",
        t.year,
        t.month,
        t.day,
        t.hour,
        t.minute,
        t.second,
        message.as_ref()
    );
    let mut logger = LOGGER.lock().unwrap_or_else(PoisonError::into_inner);
    logger.write_formatted(&formatted);
}

pub fn flush() {
    let mut logger = LOGGER.lock().unwrap_or_else(PoisonError::into_inner);
    logger.flush();
}

#[cfg(test)]
mod tests {
    use super::Logger;
    use std::sync::{Arc, Mutex};

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "coucou-log-test-{}-{}-{}",
            tag,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn buffered_logger_rotates_atomically_past_limit() {
        let dir = temp_dir("rotate");
        let path = dir.join("coucou.log");
        let backup = dir.join("coucou.log.old");
        let mut logger = Logger::new(path.clone(), 40);

        logger.write_formatted("first line of log output\n");
        logger.write_formatted("second line pushes past 40\n");
        assert!(
            !backup.exists(),
            "rotation happens on the next write past limit"
        );

        logger.write_formatted("third line after rotation\n");
        assert!(backup.exists(), "rotated log should move to coucou.log.old");
        let old_contents = std::fs::read_to_string(&backup).unwrap();
        assert!(old_contents.contains("first line"));
        assert!(old_contents.contains("second line"));

        let fresh_contents = std::fs::read_to_string(&path).unwrap();
        assert_eq!(fresh_contents, "third line after rotation\n");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn buffered_logger_handles_concurrent_writes() {
        let dir = temp_dir("concurrent");
        let path = dir.join("coucou.log");
        let logger = Arc::new(Mutex::new(Logger::new(path.clone(), 1024 * 1024)));

        let mut handles = Vec::new();
        for t in 0..4 {
            let logger = Arc::clone(&logger);
            handles.push(std::thread::spawn(move || {
                for i in 0..25 {
                    logger
                        .lock()
                        .unwrap()
                        .write_formatted(&format!("t{t}-m{i}\n"));
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        logger.lock().unwrap().flush();

        let contents = std::fs::read_to_string(&path).unwrap();
        assert_eq!(contents.lines().count(), 100);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
