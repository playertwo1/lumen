// AP05d.3 · Reserva base para pedidos diretos, configurável pelo dono (0 a 100, em % da janela).
//
// Guarda um número só, em `reserva.json` na pasta do pró-ativo, gravado por `tasks::store::write_atomic`.
// Arquivo ausente, ilegível, de tipo errado ou com valor fora de 0 a 100 vale o padrão do núcleo
// (`escolha::RESERVA_BASE_PADRAO`). Não dispara nada, não troca conta e não toca na conta fixada.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use super::escolha::RESERVA_BASE_PADRAO;
use crate::i18n::t;

/// Maior reserva aceita, em % da janela.
pub const RESERVA_MAXIMA: u32 = 100;

const ARQUIVO_RESERVA: &str = "reserva.json";

/// Formato do arquivo. Campo ausente vira o padrão.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ArquivoReserva {
    base: Option<i64>,
}

/// Aceita só 0 a 100. A mensagem é a que a tela mostra.
pub fn validar(base: i64) -> Result<u32, String> {
    match u32::try_from(base) {
        Ok(v) if v <= RESERVA_MAXIMA => Ok(v),
        _ => Err(t("The reserve must be between 0 and 100.")),
    }
}

/// Lê a reserva base. Qualquer coisa fora do formato vira o padrão, nunca um valor inventado.
pub fn carregar_de(dir: &Path) -> u32 {
    std::fs::read(dir.join(ARQUIVO_RESERVA))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<ArquivoReserva>(&bytes).ok())
        .and_then(|arquivo| arquivo.base)
        .and_then(|base| validar(base).ok())
        .unwrap_or(RESERVA_BASE_PADRAO)
}

/// Grava a reserva base por um temporário e uma troca. Só o número vai ao arquivo.
pub fn salvar_em(dir: &Path, base: u32) -> Result<(), String> {
    let bytes = serde_json::to_vec(&ArquivoReserva {
        base: Some(i64::from(base)),
    })
    .map_err(|e| e.to_string())?;
    crate::tasks::store::write_atomic(&dir.join(ARQUIVO_RESERVA), &bytes)
}

/// Pasta da reserva: a mesma do resto do pró-ativo.
pub fn dir() -> PathBuf {
    super::estado::dir()
}

/// Serializa as gravações do app; leituras não precisam dela.
static GRAVACAO: Mutex<()> = Mutex::new(());

/// A reserva base que vale agora, lida do disco.
pub fn base_no_app() -> u32 {
    carregar_de(&dir())
}

/// Confere o valor, grava e devolve a reserva nova. Falha de gravação não muda o arquivo e não derruba o app.
pub fn definir_no_app(base: i64) -> Result<u32, String> {
    let nova = validar(base)?;
    let _gravando = GRAVACAO.lock().unwrap_or_else(PoisonError::into_inner);
    salvar_em(&dir(), nova).map_err(|_| {
        crate::log::line("proativo: não foi possível gravar a reserva base");
        t("Could not save the reserve now. Try again.")
    })?;
    Ok(nova)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pasta_de_teste(nome: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lumen-reserva-{nome}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn valores_de_zero_a_cem_passam_e_fora_disso_sao_recusados() {
        assert_eq!(validar(0), Ok(0));
        assert_eq!(validar(100), Ok(100));
        for ruim in [-1, 101, i64::MAX, i64::MIN] {
            assert!(validar(ruim).is_err(), "{ruim} deveria ser recusado");
        }
    }

    #[test]
    fn arquivo_ausente_vale_o_padrao_do_nucleo() {
        assert_eq!(carregar_de(&pasta_de_teste("ausente")), RESERVA_BASE_PADRAO);
    }

    #[test]
    fn arquivo_corrompido_ou_de_tipo_errado_vale_o_padrao() {
        let corrompido = pasta_de_teste("corrompido");
        std::fs::write(corrompido.join(ARQUIVO_RESERVA), b"{ nao e json").unwrap();
        assert_eq!(carregar_de(&corrompido), RESERVA_BASE_PADRAO);

        let tipo = pasta_de_teste("tipo");
        std::fs::write(tipo.join(ARQUIVO_RESERVA), br#"{"base": "dez"}"#).unwrap();
        assert_eq!(carregar_de(&tipo), RESERVA_BASE_PADRAO);
    }

    #[test]
    fn valor_fora_de_zero_a_cem_no_arquivo_vale_o_padrao() {
        for ruim in ["150", "-1", "101"] {
            let dir = pasta_de_teste("faixa");
            std::fs::write(
                dir.join(ARQUIVO_RESERVA),
                format!(r#"{{"base": {ruim}}}"#).as_bytes(),
            )
            .unwrap();
            assert_eq!(carregar_de(&dir), RESERVA_BASE_PADRAO, "{ruim}");
        }
    }

    #[test]
    fn gravar_e_ler_de_volta_preserva_o_valor() {
        let dir = pasta_de_teste("ida-volta");
        assert!(salvar_em(&dir, 35).is_ok());
        assert_eq!(carregar_de(&dir), 35);
        assert!(salvar_em(&dir, 0).is_ok());
        assert_eq!(carregar_de(&dir), 0);
        assert!(salvar_em(&dir, 100).is_ok());
        assert_eq!(carregar_de(&dir), 100);
    }

    #[test]
    fn arquivo_nao_guarda_nada_alem_do_numero() {
        let dir = pasta_de_teste("so-numero");
        assert!(salvar_em(&dir, 20).is_ok());
        let texto = std::fs::read_to_string(dir.join(ARQUIVO_RESERVA)).unwrap();
        assert_eq!(texto, r#"{"base":20}"#);
    }
}
