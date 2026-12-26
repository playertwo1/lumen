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

/// Configuração de reserva persistida: base configurável e ajuste manual opcional (0 a 100, em % da janela).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConfigReserva {
    pub base: u32,
    pub ajuste_manual: Option<u32>,
}

impl Default for ConfigReserva {
    fn default() -> Self {
        Self {
            base: RESERVA_BASE_PADRAO,
            ajuste_manual: None,
        }
    }
}

/// Formato do arquivo. Campo ausente vira o padrão (retrocompatível com `{"base":20}`).
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ArquivoReserva {
    base: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ajuste_manual: Option<i64>,
}

/// Aceita só 0 a 100. A mensagem é a que a tela mostra.
pub fn validar(base: i64) -> Result<u32, String> {
    match u32::try_from(base) {
        Ok(v) if v <= RESERVA_MAXIMA => Ok(v),
        _ => Err(t("The reserve must be between 0 and 100.")),
    }
}

/// Aceita `None` (automático) ou `0..=100`.
pub fn validar_ajuste_manual(ajuste_manual: Option<i64>) -> Result<Option<u32>, String> {
    match ajuste_manual {
        None => Ok(None),
        Some(v) => validar(v).map(Some),
    }
}

/// Lê a configuração completa da reserva. Qualquer campo fora do formato vira o padrão/automático.
pub fn carregar_config_de(dir: &Path) -> ConfigReserva {
    let Some(arquivo) = std::fs::read(dir.join(ARQUIVO_RESERVA))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<ArquivoReserva>(&bytes).ok())
    else {
        return ConfigReserva::default();
    };
    let base = arquivo
        .base
        .and_then(|v| validar(v).ok())
        .unwrap_or(RESERVA_BASE_PADRAO);
    let ajuste_manual = arquivo.ajuste_manual.and_then(|v| validar(v).ok());
    ConfigReserva {
        base,
        ajuste_manual,
    }
}

/// Lê a reserva base. Qualquer coisa fora do formato vira o padrão, nunca um valor inventado.
#[cfg_attr(not(test), allow(dead_code))]
pub fn carregar_de(dir: &Path) -> u32 {
    carregar_config_de(dir).base
}

/// Grava a configuração completa por um temporário e uma troca. Sem ajuste manual, grava apenas `base`.
pub fn salvar_config_em(dir: &Path, config: ConfigReserva) -> Result<(), String> {
    let bytes = serde_json::to_vec(&ArquivoReserva {
        base: Some(i64::from(config.base)),
        ajuste_manual: config.ajuste_manual.map(i64::from),
    })
    .map_err(|e| e.to_string())?;
    crate::tasks::store::write_atomic(&dir.join(ARQUIVO_RESERVA), &bytes)
}

/// Grava a reserva base por um temporário e uma troca. Só o número vai ao arquivo.
#[cfg_attr(not(test), allow(dead_code))]
pub fn salvar_em(dir: &Path, base: u32) -> Result<(), String> {
    salvar_config_em(
        dir,
        ConfigReserva {
            base,
            ajuste_manual: None,
        },
    )
}

/// Pasta da reserva: a mesma do resto do pró-ativo.
pub fn dir() -> PathBuf {
    super::estado::dir()
}

/// Serializa as gravações do app; leituras não precisam dela.
static GRAVACAO: Mutex<()> = Mutex::new(());

/// A configuração completa da reserva que vale agora, lida do disco.
pub fn config_no_app() -> ConfigReserva {
    carregar_config_de(&dir())
}

/// A reserva base que vale agora, lida do disco.
pub fn base_no_app() -> u32 {
    config_no_app().base
}

/// Confere base e ajuste manual, grava e devolve a configuração nova.
pub fn definir_config_no_app(
    base: i64,
    ajuste_manual: Option<i64>,
) -> Result<ConfigReserva, String> {
    let nova = ConfigReserva {
        base: validar(base)?,
        ajuste_manual: validar_ajuste_manual(ajuste_manual)?,
    };
    let _gravando = GRAVACAO.lock().unwrap_or_else(PoisonError::into_inner);
    salvar_config_em(&dir(), nova).map_err(|_| {
        crate::log::line("proativo: não foi possível gravar a configuração de reserva");
        t("Could not save the reserve now. Try again.")
    })?;
    Ok(nova)
}

/// Confere o valor, grava e devolve a reserva nova (preservando `ajuste_manual` já salvo).
#[allow(dead_code)]
pub fn definir_no_app(base: i64) -> Result<u32, String> {
    let nova_base = validar(base)?;
    let _gravando = GRAVACAO.lock().unwrap_or_else(PoisonError::into_inner);
    let atual = carregar_config_de(&dir());
    let nova = ConfigReserva {
        base: nova_base,
        ajuste_manual: atual.ajuste_manual,
    };
    salvar_config_em(&dir(), nova).map_err(|_| {
        crate::log::line("proativo: não foi possível gravar a reserva base");
        t("Could not save the reserve now. Try again.")
    })?;
    Ok(nova_base)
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

    #[test]
    fn arquivo_legado_sem_ajuste_manual_e_lido_como_automatico() {
        let dir = pasta_de_teste("legado");
        std::fs::write(dir.join(ARQUIVO_RESERVA), br#"{"base":20}"#).unwrap();
        assert_eq!(
            carregar_config_de(&dir),
            ConfigReserva {
                base: 20,
                ajuste_manual: None,
            }
        );
    }

    #[test]
    fn ajuste_manual_valido_grava_e_le_e_fora_da_faixa_e_recusado() {
        let dir = pasta_de_teste("manual");
        let cfg = ConfigReserva {
            base: 15,
            ajuste_manual: Some(25),
        };
        assert!(salvar_config_em(&dir, cfg).is_ok());
        assert_eq!(carregar_config_de(&dir), cfg);

        assert_eq!(validar_ajuste_manual(None), Ok(None));
        assert_eq!(validar_ajuste_manual(Some(0)), Ok(Some(0)));
        assert_eq!(validar_ajuste_manual(Some(100)), Ok(Some(100)));
        for ruim in [-1, 101, i64::MAX, i64::MIN] {
            assert!(validar_ajuste_manual(Some(ruim)).is_err(), "{ruim}");
        }

        // No disco, ajuste manual inválido é descartado sem inventar valor.
        std::fs::write(
            dir.join(ARQUIVO_RESERVA),
            br#"{"base":15,"ajusteManual":150}"#,
        )
        .unwrap();
        assert_eq!(
            carregar_config_de(&dir),
            ConfigReserva {
                base: 15,
                ajuste_manual: None,
            }
        );
    }
}
