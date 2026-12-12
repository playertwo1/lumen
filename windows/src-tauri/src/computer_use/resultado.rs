//! J15.0a: o contrato do resultado de uma ação no PC, com a via usada. Só o contrato: nenhuma ação de
//! clique ou digitação existe ainda (M5.4). Regra: tentar a acessibilidade (Invoke/Value do UI
//! Automation) primeiro; mouse e teclado reais só se ela não der, e o resultado diz qual via foi.

use serde::Serialize;
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Via {
    Acessibilidade,
    MouseTeclado,
}

impl Via {
    pub fn texto(self) -> &'static str {
        match self {
            Via::Acessibilidade => "acessibilidade (sem tomar o mouse nem o teclado)",
            Via::MouseTeclado => "mouse e teclado reais",
        }
    }
}

/// O que aconteceu (M5.4). Só `EfeitoConfirmado` conta como sucesso.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Desfecho {
    AcaoEnviada,
    EfeitoConfirmado,
    ElementoNaoEncontrado,
    Timeout,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResultadoAcao {
    pub via: Via,
    pub desfecho: Desfecho,
}

impl ResultadoAcao {
    pub fn sucesso(&self) -> bool {
        self.desfecho == Desfecho::EfeitoConfirmado
    }

    pub fn como_json(&self) -> Value {
        json!({
            "via": self.via,
            "viaTexto": self.via.texto(),
            "desfecho": self.desfecho,
            "sucesso": self.sucesso(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn o_resultado_diz_a_via_usada() {
        let r = ResultadoAcao {
            via: Via::MouseTeclado,
            desfecho: Desfecho::EfeitoConfirmado,
        };
        let v = r.como_json();
        assert_eq!(v["via"], "mouse_teclado");
        assert_eq!(v["sucesso"], true);
        assert!(v["viaTexto"].as_str().unwrap().contains("mouse"));
        let a = ResultadoAcao {
            via: Via::Acessibilidade,
            desfecho: Desfecho::AcaoEnviada,
        };
        assert_eq!(a.como_json()["via"], "acessibilidade");
    }

    #[test]
    fn so_efeito_confirmado_conta_como_sucesso() {
        for d in [
            Desfecho::AcaoEnviada,
            Desfecho::ElementoNaoEncontrado,
            Desfecho::Timeout,
        ] {
            assert!(!ResultadoAcao {
                via: Via::Acessibilidade,
                desfecho: d
            }
            .sucesso());
        }
    }
}
