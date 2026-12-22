//! Abre a página de instalação da extensão do Lumen no Firefox do dono (NW-A.9). Só roda pelo clique do dono no Hub
//! (`web_firefox_instalar`, que o Hub só oferece quando a situação é `sem_extensao`). O Lumen não baixa nada: o
//! Firefox abre a URL fixa e o aviso de instalação dele é que pede o clique do dono.
//!
//! Fica fora de `web/` de propósito: lançar um processo não faz parte da leitura nem da ação na web. O argumento é
//! fixo (só a URL abaixo), sem shell e sem interpretador de comandos.

use std::path::Path;

/// A release fixa `firefox-latest`, com o `lumen-firefox.xpi` assinado (o `updates.json` dela é o `update_url`
/// do manifesto da extensão).
pub const URL_DA_EXTENSAO: &str =
    "https://github.com/playertwo1/lumen/releases/download/firefox-latest/lumen-firefox.xpi";

/// Abre a URL fixa no `firefox.exe` dado. Não espera o Firefox fechar e não lê a saída dele.
pub fn abrir_no_firefox(firefox: &Path) -> Result<(), String> {
    std::process::Command::new(firefox)
        .arg(URL_DA_EXTENSAO)
        .spawn()
        .map(|_| ())
        .map_err(|_| "o Firefox não abriu".to_string())
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn a_url_e_a_fixa_da_release_firefox_latest() {
        assert_eq!(
            URL_DA_EXTENSAO,
            "https://github.com/playertwo1/lumen/releases/download/firefox-latest/lumen-firefox.xpi"
        );
    }

    /// O lançamento passa só a URL fixa: nada de `.args(`, interpretador de comandos nem texto de fora.
    #[test]
    fn o_lancamento_so_passa_a_url_fixa_sem_interpretador() {
        let codigo = include_str!("firefox_instalar.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert_eq!(codigo.matches("Command::new(").count(), 1);
        assert!(codigo.contains(".arg(URL_DA_EXTENSAO)"));
        assert!(!codigo.contains(".args("));
        for interpretador in ["\"cmd\"", "\"sh\"", "\"powershell", "\"/c\""] {
            assert!(!codigo.contains(interpretador), "{interpretador}");
        }
    }
}
