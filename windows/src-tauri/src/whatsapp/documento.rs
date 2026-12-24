// "Salvar como" de um documento recebido no WhatsApp: só depois do clique do dono, onde ele escolher.
// O nome vem de quem mandou, então é higienizado; o arquivo nunca é aberto aqui. Nada é registrado.

use tauri::WebviewWindow;

/// Nome do remetente → nome de arquivo do Windows: sem caminho, sem caracteres reservados ou de
/// controle (inclui as marcas de direção que disfarçam a extensão) e sem nomes de dispositivo.
pub fn safe_name(name: Option<&str>, bytes: &[u8]) -> String {
    let base = name.unwrap_or("").rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base
        .chars()
        .filter(|c| {
            !c.is_control()
                && !r#"<>:"|?*"#.contains(*c)
                && !matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
        })
        .collect();
    let clean = clean.trim_matches([' ', '.']);
    // Curto, sem perder a extensão.
    let chars: Vec<char> = clean.chars().collect();
    let clean: String = if chars.len() > 120 {
        chars[..100]
            .iter()
            .chain(&chars[chars.len() - 20..])
            .collect()
    } else {
        clean.into()
    };
    if clean.is_empty() {
        let ext = if bytes.starts_with(b"%PDF") {
            ".pdf"
        } else {
            ""
        };
        return format!("documento{ext}");
    }
    let stem = clean
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.ends_with(|c: char| c.is_ascii_digit()));
    if device {
        format!("_{clean}")
    } else {
        clean
    }
}

/// Pergunta onde salvar e grava; `false` quando o dono cancela.
pub async fn save_as(
    window: &WebviewWindow,
    name: Option<&str>,
    bytes: Vec<u8>,
) -> Result<bool, String> {
    let file = rfd::AsyncFileDialog::new()
        .set_parent(window)
        .set_title("Salvar documento")
        .set_file_name(safe_name(name, &bytes))
        .save_file()
        .await;
    let Some(file) = file else {
        return Ok(false);
    };
    let path = file.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::write(&path, bytes)?;
        // Marca "veio da internet": o Windows avisa antes de abrir um executável ou macro.
        #[cfg(windows)]
        {
            let mut mark = path.into_os_string();
            mark.push(":Zone.Identifier");
            let _ = std::fs::write(mark, "[ZoneTransfer]\r\nZoneId=3\r\n");
        }
        std::io::Result::Ok(())
    })
    .await
    .map_err(|_| "Não consegui salvar o documento.".to_string())?
    .map_err(|_| "Não consegui salvar o documento.".to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_name_from_the_sender_cannot_leave_the_folder_or_disguise_itself() {
        assert_eq!(
            safe_name(Some("..\\..\\x/relatorio.pdf"), b""),
            "relatorio.pdf"
        );
        assert_eq!(safe_name(Some("a<b>:c?.txt"), b""), "abc.txt");
        assert_eq!(safe_name(Some("foto\u{202E}gpj.exe"), b""), "fotogpj.exe");
        assert_eq!(safe_name(Some("nul.txt"), b""), "_nul.txt");
        assert_eq!(safe_name(Some("COM1"), b""), "_COM1");
        assert_eq!(safe_name(Some(" .. "), b"%PDF-1.7"), "documento.pdf");
        assert_eq!(safe_name(None, b"PK"), "documento");
        let long = format!("{}.docx", "a".repeat(300));
        let cut = safe_name(Some(&long), b"");
        assert_eq!(cut.chars().count(), 120);
        assert!(cut.ends_with(".docx"));
    }
}
