// AP01.2 · O que a pauta do dia já avisou.
//
// Guarda só as chaves de `vigia::pauta::chave_do_dia` (hash de dia e id), nunca o id nem texto, e
// só do dia corrente: ao virar o dia o arquivo deixa de valer. Segue o padrão de `silencio.rs`
// (JSON, `write_atomic`, ausente ou corrompido vira padrão). Na dúvida o padrão não suprime nada:
// um arquivo ruim faz a pauta mostrar tudo de novo, mas nunca some com uma pendência nova.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};

const ARQUIVO: &str = "pauta-avisada.json";

/// Serializa a leitura e a troca do arquivo: duas entregas no mesmo instante não se perdem.
static TRAVA: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Arquivo {
    /// Início do dia (ms UTC, meia-noite de São Paulo) a que as chaves se referem.
    dia: i64,
    avisados: Vec<String>,
}

/// Pasta do estado do pró-ativo, a mesma de `silencio.json`.
pub fn dir() -> PathBuf {
    super::estado::dir()
}

/// As chaves já avisadas no dia `dia`. Ausente, ilegível ou de outro dia vira lista vazia.
pub fn carregar_de(dir: &Path, dia: i64) -> Vec<String> {
    let lido: Arquivo = std::fs::read(dir.join(ARQUIVO))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    if lido.dia != dia {
        return Vec::new();
    }
    lido.avisados
}

/// Soma `chaves` às já avisadas do dia e grava. Outro dia no arquivo é descartado. Devolve `false`
/// quando não conseguiu gravar; quem chama segue sem suprimir nada além do que já estava gravado.
pub fn registrar_em(dir: &Path, dia: i64, chaves: &[String]) -> bool {
    if chaves.is_empty() {
        return true;
    }
    let _trava = TRAVA.lock().unwrap_or_else(PoisonError::into_inner);
    let mut avisados = carregar_de(dir, dia);
    for chave in chaves {
        if !avisados.contains(chave) {
            avisados.push(chave.clone());
        }
    }
    let arquivo = Arquivo { dia, avisados };
    serde_json::to_vec(&arquivo)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join(ARQUIVO), &bytes))
        .is_ok()
}

/// As chaves já avisadas hoje, lidas do disco na pasta do pró-ativo.
pub fn carregar(dia: i64) -> Vec<String> {
    carregar_de(&dir(), dia)
}

/// Registra as chaves que este aviso acabou de mostrar. Chamado antes do envio: se o envio falhar,
/// a pendência ainda assim não sai de novo no mesmo dia.
pub fn registrar(dia: i64, chaves: &[String]) -> bool {
    registrar_em(&dir(), dia, chaves)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vigia::pauta::{chave_do_dia, nao_avisados, Fonte, ItemPauta, Papel, Pauta};

    const DIA: i64 = 1_765_767_600_000;

    fn pasta_de_teste(nome: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("lumen-pauta-avisada-{nome}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn pauta_com(ids: &[&str]) -> Pauta {
        Pauta {
            itens: ids
                .iter()
                .map(|id| ItemPauta {
                    id: id.to_string(),
                    fonte: Fonte::Tarefa,
                    papel: Papel::Prazo,
                    titulo: "Tarefa".to_string(),
                    vence_ms: None,
                    fim_ms: None,
                    resolvido: false,
                    ambigua: false,
                })
                .collect(),
            ..Pauta::default()
        }
    }

    #[test]
    fn reinicio_nao_repete_o_aviso_do_dia() {
        let dir = pasta_de_teste("reinicio");
        let chaves = vec![chave_do_dia("tarefa:a", DIA)];
        assert!(registrar_em(&dir, DIA, &chaves));

        // Outro processo, mesmo dia: lê do disco e não avisa de novo.
        let volta = carregar_de(&dir, DIA);
        assert_eq!(volta, chaves);
        let filtrada = nao_avisados(&pauta_com(&["tarefa:a"]), &volta, DIA);
        assert!(filtrada.itens.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dia_seguinte_zera_o_registro() {
        let dir = pasta_de_teste("dia-seguinte");
        assert!(registrar_em(&dir, DIA, &[chave_do_dia("tarefa:a", DIA)]));
        let amanha = DIA + 86_400_000;
        assert!(carregar_de(&dir, amanha).is_empty());
        let filtrada = nao_avisados(
            &pauta_com(&["tarefa:a"]),
            &carregar_de(&dir, amanha),
            amanha,
        );
        assert_eq!(filtrada.itens.len(), 1, "continua aberto: avisa de novo");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn registrar_soma_sem_repetir_e_zera_ao_trocar_de_dia() {
        let dir = pasta_de_teste("soma");
        assert!(registrar_em(&dir, DIA, &[chave_do_dia("tarefa:a", DIA)]));
        assert!(registrar_em(
            &dir,
            DIA,
            &[chave_do_dia("tarefa:a", DIA), chave_do_dia("tarefa:b", DIA)]
        ));
        assert_eq!(carregar_de(&dir, DIA).len(), 2);
        let amanha = DIA + 86_400_000;
        assert!(registrar_em(
            &dir,
            amanha,
            &[chave_do_dia("tarefa:c", amanha)]
        ));
        assert_eq!(carregar_de(&dir, amanha).len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn arquivo_corrompido_nao_suprime_item_novo() {
        let dir = pasta_de_teste("corrompido");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(ARQUIVO), b"{ isto nao e json").unwrap();
        assert!(carregar_de(&dir, DIA).is_empty());
        let filtrada = nao_avisados(&pauta_com(&["tarefa:novo"]), &carregar_de(&dir, DIA), DIA);
        assert_eq!(filtrada.itens.len(), 1, "item novo continua na pauta");

        // E o registro volta a funcionar por cima do arquivo ruim.
        assert!(registrar_em(&dir, DIA, &[chave_do_dia("tarefa:novo", DIA)]));
        assert_eq!(carregar_de(&dir, DIA).len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn arquivo_ausente_nao_suprime_nada() {
        let dir = pasta_de_teste("ausente");
        std::fs::create_dir_all(&dir).unwrap();
        assert!(carregar_de(&dir, DIA).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn arquivo_guarda_so_hash_nunca_o_id() {
        let dir = pasta_de_teste("opaco");
        assert!(registrar_em(
            &dir,
            DIA,
            &[chave_do_dia("tarefa:segredo-42", DIA)]
        ));
        let texto = std::fs::read_to_string(dir.join(ARQUIVO)).unwrap();
        assert!(!texto.contains("segredo"), "o id não vai ao disco: {texto}");
        assert!(!texto.contains("tarefa"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn falha_de_gravacao_devolve_falso_sem_panico() {
        let base = pasta_de_teste("falha");
        std::fs::create_dir_all(&base).unwrap();
        // Um arquivo onde deveria haver uma pasta: criar a pasta falha.
        let bloqueio = base.join("bloqueio");
        std::fs::write(&bloqueio, b"x").unwrap();
        assert!(!registrar_em(
            &bloqueio.join("sub"),
            DIA,
            &[chave_do_dia("tarefa:a", DIA)]
        ));
        let _ = std::fs::remove_dir_all(&base);
    }
}
