// As cotas dos agentes: qual conta de Claude, Codex, Antigravity ou Grok atende um pedido, quanto sobra
// de cada janela (5 h e semanal), quanto fica de reserva e qual conta o usuário fixou por agente.
// Antes ficava em `proativo`; os avisos pró-ativos continuam em `proativo::dose` e usam o relógio daqui.
//
// - `escolha`: a regra de escolha (pura).
// - `reserva`: a reserva guardada para o pedido direto (`reserva.json`).
// - `fixadas`: a conta fixada por agente (`escolha.json`).
// - `cotas_escolha`: lê as cotas do OpenUsage e converte para a regra.
// - `escolha_hub`: os comandos da tela "Contas e cotas".

pub mod cotas_escolha;
pub mod escolha;
pub mod escolha_hub;
pub mod fixadas;
pub mod reserva;

use std::path::PathBuf;

/// O relógio. Em produção é o do sistema; nos testes, um falso que anda quando se manda.
pub trait Clock {
    fn now_ms(&self) -> i64;
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> i64 {
        crate::whatsapp::gateway::now_ms()
    }
}

/// Pasta dos arquivos de escolha (`reserva.json` e `escolha.json`): `proativo` dentro da pasta de
/// configuração do app. É a mesma pasta que `proativo::estado::dir()` usava antes.
pub fn dir() -> PathBuf {
    crate::platform::config_dir().join("proativo")
}

#[cfg(test)]
pub mod tests {
    use std::cell::Cell;

    use super::*;
    use crate::tasks::model::TODO_TIME_ZONE;

    pub const ZONE: &str = TODO_TIME_ZONE;

    pub struct FakeClock(pub Cell<i64>);

    impl FakeClock {
        pub fn at(y: i64, m: i64, d: i64, hour: i64, min: i64) -> FakeClock {
            FakeClock(Cell::new(crate::tasks::model::utc_ms_from_local(
                y, m, d, hour, min, ZONE,
            )))
        }

        pub fn advance_min(&self, min: i64) {
            self.0.set(self.0.get() + min * 60_000);
        }
    }

    impl Clock for FakeClock {
        fn now_ms(&self) -> i64 {
            self.0.get()
        }
    }

    #[test]
    fn arquivos_de_escolha_ficam_na_pasta_proativo_do_config() {
        assert!(dir().ends_with("proativo"));
        assert_eq!(dir(), crate::platform::config_dir().join("proativo"));
        assert_eq!(
            dir().join(reserva::ARQUIVO_RESERVA),
            crate::platform::config_dir()
                .join("proativo")
                .join("reserva.json")
        );
        assert_eq!(
            dir().join(fixadas::ARQUIVO_FIXADAS),
            crate::platform::config_dir()
                .join("proativo")
                .join("escolha.json")
        );
    }
}
