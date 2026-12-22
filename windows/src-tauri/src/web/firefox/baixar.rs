//! O arquivo que a extensão do Firefox gravou (NW-A.6): o Lumen confere e acolhe, sem confiar no caminho que a
//! extensão devolveu.
//!
//! - **Caminho.** Absoluto, sem `..`, arquivo regular (nunca link) e direto na pasta `Downloads` do usuário ou em
//!   `Downloads\Lumen`. Fora delas o arquivo não é tocado: nem movido, nem apagado.
//! - **Tamanho.** O do disco (não só o número informado) entre 1 byte e o limite. Passou, o arquivo é apagado.
//! - **Nome.** Passa em `download::nome_seguro`. Não passa, o arquivo é apagado.
//! - **Destino.** Se o arquivo não está ainda em `Downloads\Lumen`, é movido para lá com `download::nome_livre`
//!   (sufixo, nunca sobrescreve). Se a movimentação falha, a cópia é apagada.
//!
//! Nada daqui abre, executa ou registra o arquivo, nem o caminho: as mensagens de erro são fixas.

use std::path::{Component, Path, PathBuf};

use crate::mochi::registry::ToolError;
use crate::web::download::{nome_livre, nome_seguro};

fn fora_da_pasta() -> ToolError {
    ToolError::PermissionDenied("o navegador devolveu um arquivo fora da pasta de downloads".into())
}

fn falhou(motivo: &str) -> ToolError {
    ToolError::ExecutionFailed(motivo.into())
}

/// Confere e acolhe o arquivo; devolve o caminho final e o tamanho em bytes.
///
/// `downloads` é a pasta `Downloads` do usuário; `pasta` é `Downloads\Lumen`, onde o arquivo tem de ficar.
pub fn acolher(
    caminho: &str,
    informado: u64,
    limite: u64,
    downloads: &Path,
    pasta: &Path,
) -> Result<(PathBuf, u64), ToolError> {
    let origem = Path::new(caminho);
    if caminho.is_empty()
        || !origem.is_absolute()
        || origem
            .components()
            .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(fora_da_pasta());
    }
    // Um link ou algo que não é arquivo regular não é aceito (e não é apagado: não é a cópia que o Firefox fez).
    let meta = std::fs::symlink_metadata(origem)
        .map_err(|_| falhou("o arquivo não apareceu na pasta de downloads"))?;
    if !meta.is_file() {
        return Err(fora_da_pasta());
    }
    let real = origem.canonicalize().map_err(|_| fora_da_pasta())?;
    let raiz = downloads.canonicalize().map_err(|_| fora_da_pasta())?;
    let dono = real.parent().ok_or_else(fora_da_pasta)?;
    // Só a raiz de `Downloads` ou `Downloads\Lumen`: um arquivo antigo do dono em outra subpasta nunca é tocado.
    let na_lumen = pasta.canonicalize().is_ok_and(|p| p == dono);
    if dono != raiz && !na_lumen {
        return Err(fora_da_pasta());
    }

    // Daqui em diante o arquivo é a cópia que a extensão acabou de fazer: uma falha o apaga.
    let apagar = |motivo: &str| -> ToolError {
        let _ = std::fs::remove_file(&real);
        falhou(motivo)
    };
    let tamanho = meta.len();
    if tamanho == 0 || tamanho > limite || informado > limite {
        return Err(apagar(
            "o arquivo veio vazio ou passa do limite, e foi apagado",
        ));
    }
    let nome = match real.file_name().and_then(|n| n.to_str()) {
        Some(n) => match nome_seguro(n) {
            Ok(seguro) => seguro,
            Err(_) => return Err(apagar("o nome do arquivo não é aceito, e ele foi apagado")),
        },
        None => return Err(apagar("o nome do arquivo não é aceito, e ele foi apagado")),
    };
    if std::fs::create_dir_all(pasta).is_err() {
        return Err(apagar("não consegui preparar a pasta de downloads"));
    }
    let ja_na_pasta = pasta.canonicalize().is_ok_and(|p| p == dono);
    if ja_na_pasta {
        return Ok((real, tamanho));
    }
    let destino = match nome_livre(pasta, &nome) {
        Some(d) => d,
        None => {
            return Err(apagar(
                "já há arquivos demais com esse nome na pasta de downloads",
            ))
        }
    };
    if std::fs::rename(&real, &destino).is_err() {
        return Err(apagar(
            "não consegui guardar o arquivo na pasta de downloads",
        ));
    }
    Ok((destino, tamanho))
}

#[cfg(test)]
mod testes {
    use super::*;

    /// Uma pasta temporária com `Downloads` e `Downloads\Lumen` dentro (nunca a pasta real do usuário).
    fn cenario(tag: &str) -> (PathBuf, PathBuf, PathBuf) {
        let agora = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir().join(format!("lumen-nwa6-{tag}-{agora}"));
        let _ = std::fs::remove_dir_all(&base);
        let downloads = base.join("Downloads");
        let pasta = downloads.join("Lumen");
        std::fs::create_dir_all(&downloads).unwrap();
        (base, downloads, pasta)
    }

    fn gravar(p: &Path, bytes: usize) -> String {
        if let Some(d) = p.parent() {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(p, vec![b'x'; bytes]).unwrap();
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn arquivo_da_raiz_vai_para_a_pasta_lumen() {
        let (base, downloads, pasta) = cenario("mover");
        let caminho = gravar(&downloads.join("relatorio.pdf"), 10);
        let (destino, tamanho) = acolher(&caminho, 10, 1000, &downloads, &pasta).unwrap();
        assert_eq!(destino, pasta.join("relatorio.pdf"));
        assert_eq!(tamanho, 10);
        assert!(!downloads.join("relatorio.pdf").exists());
        assert!(destino.is_file());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn nome_que_ja_existe_ganha_sufixo_e_nada_e_sobrescrito() {
        let (base, downloads, pasta) = cenario("sufixo");
        gravar(&pasta.join("a.pdf"), 3);
        let caminho = gravar(&downloads.join("a.pdf"), 7);
        let (destino, _) = acolher(&caminho, 7, 1000, &downloads, &pasta).unwrap();
        assert_eq!(destino.file_name().unwrap(), "a (2).pdf");
        assert_eq!(std::fs::metadata(pasta.join("a.pdf")).unwrap().len(), 3);
        assert_eq!(std::fs::metadata(&destino).unwrap().len(), 7);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn arquivo_ja_na_pasta_lumen_nao_e_movido() {
        let (base, downloads, pasta) = cenario("ja");
        let caminho = gravar(&pasta.join("b.pdf"), 4);
        let (destino, _) = acolher(&caminho, 4, 1000, &downloads, &pasta).unwrap();
        assert_eq!(destino.file_name().unwrap(), "b.pdf");
        assert_eq!(std::fs::read_dir(&pasta).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn arquivo_acima_do_limite_no_disco_e_apagado_e_falha() {
        let (base, downloads, pasta) = cenario("grande");
        let caminho = gravar(&downloads.join("grande.pdf"), 10);
        // O número informado cabe, mas o arquivo no disco passa do limite.
        let e = acolher(&caminho, 3, 5, &downloads, &pasta).unwrap_err();
        assert!(matches!(e, ToolError::ExecutionFailed(_)), "{e:?}");
        assert!(!Path::new(&caminho).exists(), "a cópia grande foi apagada");
        assert!(!pasta.join("grande.pdf").exists());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn numero_informado_acima_do_limite_apaga_mesmo_com_arquivo_pequeno() {
        let (base, downloads, pasta) = cenario("informado");
        let caminho = gravar(&downloads.join("p.pdf"), 3);
        assert!(acolher(&caminho, 99, 5, &downloads, &pasta).is_err());
        assert!(!Path::new(&caminho).exists());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn arquivo_vazio_e_apagado() {
        let (base, downloads, pasta) = cenario("vazio");
        let caminho = gravar(&downloads.join("v.pdf"), 0);
        assert!(acolher(&caminho, 0, 1000, &downloads, &pasta).is_err());
        assert!(!Path::new(&caminho).exists());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn nome_que_nao_e_seguro_e_apagado() {
        let (base, downloads, pasta) = cenario("nome");
        let caminho = gravar(&downloads.join("x.exe"), 5);
        assert!(acolher(&caminho, 5, 1000, &downloads, &pasta).is_err());
        assert!(!Path::new(&caminho).exists());
        assert!(!pasta.join("x.exe").exists());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn caminho_fora_de_downloads_e_recusado_sem_mover_nem_apagar() {
        let (base, downloads, pasta) = cenario("fora");
        let outro = base.join("outro");
        let caminho = gravar(&outro.join("x.pdf"), 5);
        let e = acolher(&caminho, 5, 1000, &downloads, &pasta).unwrap_err();
        assert!(matches!(e, ToolError::PermissionDenied(_)), "{e:?}");
        assert!(
            Path::new(&caminho).is_file(),
            "o arquivo de fora não é tocado"
        );
        assert!(!pasta.exists(), "nem a pasta Lumen é criada");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn arquivo_em_outra_subpasta_de_downloads_e_recusado_sem_mover_nem_apagar() {
        let (base, downloads, pasta) = cenario("subpasta");
        let antigo = downloads.join("Fotos").join("antigo.pdf");
        let caminho = gravar(&antigo, 5000);
        assert!(acolher(&caminho, 5000, 1000, &downloads, &pasta).is_err());
        assert!(antigo.is_file());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn caminho_com_ponto_ponto_ou_relativo_e_recusado() {
        let (base, downloads, pasta) = cenario("pontos");
        let outro = base.join("outro");
        let caminho = gravar(&outro.join("x.pdf"), 5);
        let com_pontos = downloads.join("..").join("outro").join("x.pdf");
        let com_pontos = com_pontos.to_string_lossy().into_owned();
        assert!(matches!(
            acolher(&com_pontos, 5, 1000, &downloads, &pasta),
            Err(ToolError::PermissionDenied(_))
        ));
        assert!(matches!(
            acolher("x.pdf", 5, 1000, &downloads, &pasta),
            Err(ToolError::PermissionDenied(_))
        ));
        assert!(Path::new(&caminho).is_file());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn caminho_que_nao_existe_falha_sem_nada_a_apagar() {
        let (base, downloads, pasta) = cenario("inexistente");
        let sumiu = downloads.join("sumiu.pdf").to_string_lossy().into_owned();
        assert!(acolher(&sumiu, 5, 1000, &downloads, &pasta).is_err());
        let _ = std::fs::remove_dir_all(base);
    }

    /// Nenhum `Command`, processo ou registro de log neste arquivo; o que o navegador devolve não é aberto.
    #[test]
    fn o_modulo_nunca_abre_executa_nem_registra_o_arquivo() {
        let fora = include_str!("baixar.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for proibido in [
            "Command::new",
            "process::",
            "ShellExecute",
            "explorer",
            "open::",
            "opener",
            "spawn(",
            "println!",
            "eprintln!",
            "dbg!",
            "tracing::",
        ] {
            assert!(!fora.contains(proibido), "{proibido}");
        }
        let log = ["log", "::", "line"].concat();
        assert!(!fora.contains(&log));
    }
}
