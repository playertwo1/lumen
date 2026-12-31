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
