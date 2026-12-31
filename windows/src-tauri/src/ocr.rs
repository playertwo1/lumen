// "Copiar texto da tela": offline text recognition of a region the user snips.
//
// The region comes from the existing capture flow (capture.rs, Windows' own snip: the PNG lands on the clipboard).
// Here it is read in memory with Windows.Media.Ocr (nothing leaves the computer, nothing is saved), the text goes
// to the clipboard without entering the clipboard history, and the island shows it in a small card.
// The language is the user's profile language; without a recognizer for it, the first language Windows has one for.

use serde::Serialize;
use tauri::{AppHandle, Emitter, WebviewWindow};

/// What the island hears as `ocr-result`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OcrResult {
    pub ok: bool,
    /// The recognized text (empty when `ok` is false).
    pub text: String,
    /// What to tell the user, in pt-BR, when `ok` is false.
    pub error: String,
}

/// The lines Windows recognized as one text: trimmed, empty lines out, one line break between them.
pub fn join_lines<S: AsRef<str>>(lines: &[S]) -> String {
    lines
        .iter()
        .map(|line| line.as_ref().trim())
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// Whether the engine takes a picture of this size (it has a largest side).
pub fn fits(width: i32, height: i32, max_side: u32) -> bool {
    width > 0 && height > 0 && (width as u32) <= max_side && (height as u32) <= max_side
}

pub fn outcome(read: Result<String, String>) -> OcrResult {
    match read {
        Ok(text) if text.trim().is_empty() => OcrResult {
            ok: false,
            text: String::new(),
            error: "Não encontrei texto nessa área.".into(),
        },
        Ok(text) => OcrResult {
            ok: true,
            text,
            error: String::new(),
        },
        Err(error) => OcrResult {
            ok: false,
            text: String::new(),
            error,
        },
    }
}

/// Writes plain text directly to the system clipboard (no history watcher).
fn write_text_to_clipboard(text: &str) -> bool {
    let ok = arboard::Clipboard::new()
        .and_then(|mut cb| cb.set_text(text.to_string()))
        .is_ok();
    if ok {
        crate::flow::clipboard_guard::mark_own();
    }
    ok
}

/// Reads the snip's PNG, puts the text on the clipboard and tells the island. Runs on the capture thread.
pub fn read_and_publish(app: &AppHandle, png: &[u8]) {
    let mut result = outcome(recognize_png(png));
    if result.ok && !write_text_to_clipboard(&result.text) {
        result.error = "Li o texto, mas não consegui copiar. Use o botão Copiar.".into();
    }
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "ocr-result", &result);
}

#[cfg(windows)]
pub fn recognize_png(png: &[u8]) -> Result<String, String> {
    use windows::Graphics::Imaging::{
        BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, SoftwareBitmap,
    };
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};

    fn fail(what: &'static str) -> impl Fn(windows::core::Error) -> String {
        move |e| format!("{what} ({e})")
    }
    let stream =
        InMemoryRandomAccessStream::new().map_err(fail("Não consegui preparar a imagem"))?;
    let writer =
        DataWriter::CreateDataWriter(&stream).map_err(fail("Não consegui preparar a imagem"))?;
    writer
        .WriteBytes(png)
        .map_err(fail("Não consegui preparar a imagem"))?;
    writer
        .StoreAsync()
        .and_then(|op| op.get())
        .map_err(fail("Não consegui preparar a imagem"))?;
    let _ = writer.DetachStream();
    stream
        .Seek(0)
        .map_err(fail("Não consegui preparar a imagem"))?;
    let decoder = BitmapDecoder::CreateAsync(&stream)
        .and_then(|op| op.get())
        .map_err(fail("Não consegui abrir a imagem"))?;
    let mut bitmap = decoder
        .GetSoftwareBitmapAsync()
        .and_then(|op| op.get())
        .map_err(fail("Não consegui abrir a imagem"))?;
    // The engine takes Bgra8 or Gray8.
    if bitmap.BitmapPixelFormat().ok() != Some(BitmapPixelFormat::Bgra8) {
        bitmap = SoftwareBitmap::ConvertWithAlpha(
            &bitmap,
            BitmapPixelFormat::Bgra8,
            BitmapAlphaMode::Premultiplied,
        )
        .map_err(fail("Não consegui abrir a imagem"))?;
    }
    let engine = engine()?;
    let max = OcrEngine::MaxImageDimension().unwrap_or(0);
    let (w, h) = (
        bitmap.PixelWidth().unwrap_or(0),
        bitmap.PixelHeight().unwrap_or(0),
    );
    if !fits(w, h, max) {
        return Err("A área é grande demais para ler. Selecione um pedaço menor.".into());
    }
    let recognized = engine
        .RecognizeAsync(&bitmap)
        .and_then(|op| op.get())
        .map_err(fail("Não consegui ler o texto"))?;
    let lines = recognized
        .Lines()
        .map_err(fail("Não consegui ler o texto"))?;
    let mut texts = Vec::new();
    for line in lines {
        if let Ok(text) = line.Text() {
            texts.push(text.to_string());
        }
    }
    Ok(join_lines(&texts))
}

/// The user's profile language, else the first language Windows has a recognizer for.
#[cfg(windows)]
fn engine() -> Result<windows::Media::Ocr::OcrEngine, String> {
    use windows::Media::Ocr::OcrEngine;
    if let Ok(engine) = OcrEngine::TryCreateFromUserProfileLanguages() {
        return Ok(engine);
    }
    if let Ok(languages) = OcrEngine::AvailableRecognizerLanguages() {
        for language in languages {
            if let Ok(engine) = OcrEngine::TryCreateFromLanguage(&language) {
                return Ok(engine);
            }
        }
    }
    Err("O Windows não tem idioma de leitura instalado. Adicione um em Configurações, Hora e idioma, Idioma e região.".into())
}

// ── Commands (the island only) ────────────────────────────────────────────────

fn island_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::island::WINDOW_LABEL {
        Ok(())
    } else {
        Err("not from this window".into())
    }
}

/// Starts the snip; the island hears `ocr-result` when the text is read.
#[tauri::command]
pub fn ocr_begin(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    island_only(&window)?;
    crate::capture::begin_ocr(app);
    Ok(())
}

/// "Copiar" on the card: the text goes back to the clipboard (not into the history).
#[tauri::command]
pub fn ocr_copy(window: WebviewWindow, text: String) -> Result<bool, String> {
    island_only(&window)?;
    if text.chars().count() > 200_000 {
        return Ok(false);
    }
    Ok(write_text_to_clipboard(&text))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_are_trimmed_and_blank_ones_dropped() {
        assert_eq!(join_lines(&["  Olá ", "", "   ", "mundo"]), "Olá\nmundo");
        assert_eq!(join_lines::<&str>(&[]), "");
    }

    #[test]
    fn the_engine_largest_side_is_respected() {
        assert!(fits(1000, 800, 2600));
        assert!(!fits(3000, 800, 2600));
        assert!(!fits(0, 800, 2600));
        assert!(
            !fits(1000, 800, 0),
            "an engine that reports no limit is not trusted"
        );
    }

    #[test]
    fn an_empty_read_says_so_and_an_error_keeps_its_message() {
        assert!(outcome(Ok("  \n ".into()))
            .error
            .contains("Não encontrei texto"));
        assert!(!outcome(Ok(String::new())).ok);
        let ok = outcome(Ok("texto".into()));
        assert!(ok.ok && ok.text == "texto" && ok.error.is_empty());
        let failed = outcome(Err("falhou".into()));
        assert!(!failed.ok && failed.error == "falhou");
    }
}
