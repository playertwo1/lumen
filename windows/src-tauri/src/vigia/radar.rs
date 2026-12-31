// AP02 · Ligação do radar ao vigia (núcleo puro, sem E/S).
//
// Quando um vigia vê mudança numa fonte que o dono já autorizou, a mudança passa por aqui antes de
// virar aviso. A leitura da página já foi feita por quem chama (`web::radar::comparar` devolve o
// `Resultado`); esta função só decide:
// - relevância: o tema precisa de um interesse ativo. Sugerido pelo Lumen não ativa sem aceite;
//   ignorado nunca avisa;
// - deduplicação: a mesma troca (antes -> depois) na mesma fonte não avisa duas vezes;
// - silêncio: `proativo::silencio::decidir`. Pausa global descarta; concentração absoluta e horário
//   de silêncio seguram o aviso na fila;
// - dose: o que o silêncio liberou passa pelo `Doser` do proativo (silêncio de 22h às 7h e grupo de
//   2 h), como qualquer outro aviso. Só então sai, pelo broker existente.
//
// Regras:
// - fonte `Autorizada` entra sempre; `Publica` e `Desconhecida` entram apenas quando a leitura foi
//   isolada (`isolada: true`, sem credenciais nem cookies do dono);
// - só `Resultado::Mudanca` vira aviso. Referência inicial, sem mudança e leitura preservada não avisam;
// - nada lê o relógio, nada grava, nada chama rede nem modelo. O relógio entra em `Ambiente`.
//
// Privacidade (D2, D24): a fila guarda só chaves em hash e o id opaco do assunto. Nenhum texto de
// página, endereço ou tema legível sai daqui.

use super::web_radar::{ClasseFonte, Resultado};
use crate::agenda::plano::Quiet;
use crate::proativo::dose::{Doser, Due, Kind as DoseKind};
use crate::proativo::estado::hash_id;
use crate::proativo::politica::{opaque_target, AlertType};
use crate::proativo::silencio::{
    decidir, id_do_assunto, Aviso, Contexto, Modos, Prioridade, Veredito,
};
use crate::text_fold::fold_pt_trimmed;

/// Quantas mudanças já tratadas guardamos para não repetir. As mais antigas saem primeiro.
pub const MAX_VISTAS: usize = 60;

/// Um interesse do dono. O que o Lumen sugere só vale depois do aceite.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Interesse {
    pub tema: String,
    pub sugerido: bool,
    pub aceito: bool,
    pub ignorado: bool,
}

impl Interesse {
    /// Interesse que o próprio dono escreveu: ativo desde o começo.
    pub fn do_dono(tema: &str) -> Self {
        Self {
            tema: tema.into(),
            sugerido: false,
            aceito: true,
            ignorado: false,
        }
    }

    /// Interesse sugerido pelo Lumen: inativo até o dono aceitar.
    pub fn sugerido(tema: &str) -> Self {
        Self {
            tema: tema.into(),
            sugerido: true,
            aceito: false,
            ignorado: false,
        }
    }

    pub fn aceitar(&mut self) {
        self.aceito = true;
    }

    /// Só um interesse ativo deixa a mudança virar aviso.
    pub fn ativo(&self) -> bool {
        !self.ignorado && (!self.sugerido || self.aceito)
    }
}

/// Uma mudança que o vigia viu numa fonte. `resultado` vem de `web::radar::comparar`.
pub struct Mudanca<'a> {
    /// Id opaco da fonte. Nunca o endereço em texto.
    pub fonte: &'a str,
    pub classe: ClasseFonte,
    /// `true` quando a leitura foi feita em perfil isolado (sem credenciais nem cookies do dono).
    pub isolada: bool,
    /// O tema de interesse a que a fonte pertence (só entra como id de assunto).
    pub tema: &'a str,
    pub resultado: &'a Resultado,
}

/// O que vale neste instante: interesses, modos de silêncio e o relógio de fora.
pub struct Ambiente<'a> {
    pub interesses: &'a [Interesse],
    pub modos: &'a Modos,
    pub contexto: Contexto,
    pub agora_ms: i64,
    pub minuto_do_dia: u32,
    pub preferencia_inferida_permite: Option<bool>,
}

/// O que a ligação guarda entre ciclos. Só chaves em hash e avisos sem texto.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EstadoRadar {
    /// Chaves das trocas já tratadas (avisadas, seguradas ou descartadas).
    pub vistas: Vec<String>,
    /// Avisos aceitos pelo radar, esperando o silêncio e a dose. Quem decide a saída é `soltar`.
    pub fila: Vec<Aviso>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Motivo {
    /// Fonte pública, desconhecida ou fora da lista do dono.
    FonteNaoAutorizada,
    /// Primeira leitura, leitura sem mudança ou leitura preservada: nada a avisar.
    SemMudanca,
    /// Nenhum interesse ativo cobre o tema (inclui sugerido sem aceite e ignorado).
    SemInteresseAtivo,
    /// A mesma troca já foi tratada.
    Repetida,
    /// Pausa global: a troca é descartada e não volta depois.
    Bloqueada(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Desfecho {
    /// Passou relevância, deduplicação e silêncio. A dose decide quando sai.
    Devido {
        chave: String,
    },
    /// O silêncio segurou; sai quando ele deixar, em `soltar`.
    Retido {
        chave: String,
    },
    Ignorado(Motivo),
}

impl EstadoRadar {
    fn lembrar(&mut self, chave: String) {
        self.vistas.push(chave);
        if self.vistas.len() > MAX_VISTAS {
            let drop = self.vistas.len() - MAX_VISTAS;
            self.vistas.drain(..drop);
        }
    }
}

/// A chave da troca: a fonte e o par (antes, depois). A mesma troca não avisa de novo; uma troca nova sim.
fn chave_da_troca(fonte: &str, de: &str, para: &str) -> String {
    hash_id("rad", &format!("{fonte}|{de}|{para}"))
}

fn aviso_do_radar(chave: &str, fonte: &str, tema: &str, agora_ms: i64) -> Aviso {
    Aviso {
        id: chave.into(),
        assunto: id_do_assunto(tema),
        prioridade: Prioridade::Media,
        e_pedido_de_aprovacao: false,
        vence_ms: None,
        resolvido: false,
        criado_ms: agora_ms,
        tipo_alerta: Some(AlertType::Vigia),
        alvo_opaco: opaque_target(Some(fonte)),
    }
}

/// Uma mudança do vigia: relevância, deduplicação e silêncio. Não entrega nada; só enfileira.
pub fn avaliar(estado: &mut EstadoRadar, m: &Mudanca, amb: &Ambiente) -> Desfecho {
    let fonte_permitida = match m.classe {
        ClasseFonte::Autorizada => true,
        ClasseFonte::Publica | ClasseFonte::Desconhecida => m.isolada,
    };
    if !fonte_permitida {
        return Desfecho::Ignorado(Motivo::FonteNaoAutorizada);
    }
    let Resultado::Mudanca { de, para } = m.resultado else {
        return Desfecho::Ignorado(Motivo::SemMudanca);
    };
    let tema = fold_pt_trimmed(m.tema);
    if !amb
        .interesses
        .iter()
        .any(|i| i.ativo() && fold_pt_trimmed(&i.tema) == tema)
    {
        return Desfecho::Ignorado(Motivo::SemInteresseAtivo);
    }
    let chave = chave_da_troca(m.fonte, de, &para.hash);
    if estado.vistas.contains(&chave) {
        return Desfecho::Ignorado(Motivo::Repetida);
    }
    estado.lembrar(chave.clone());
    let aviso = aviso_do_radar(&chave, m.fonte, m.tema, amb.agora_ms);
    match decidir(
        &aviso,
        amb.contexto,
        amb.modos,
        amb.agora_ms,
        amb.minuto_do_dia,
        amb.preferencia_inferida_permite,
    ) {
        Veredito::Bloquear { motivo } => Desfecho::Ignorado(Motivo::Bloqueada(motivo)),
        Veredito::Segurar { .. } => {
            estado.fila.push(aviso);
            Desfecho::Retido { chave }
        }
        Veredito::Entregar { .. } => {
            estado.fila.push(aviso);
            Desfecho::Devido { chave }
        }
    }
}

/// Um ciclo da entrega. Reavalia o silêncio de cada aviso da fila (pausa e silêncio sempre vencem),
/// passa o que o silêncio liberou pela dose do proativo e devolve as chaves que saem para o broker.
/// O que a dose segura continua na fila.
#[allow(dead_code)]
pub fn soltar(
    estado: &mut EstadoRadar,
    doser: &mut Doser,
    amb: &Ambiente,
    zone: &str,
    quiet: Quiet,
) -> Vec<String> {
    soltar_com_preferencia(estado, doser, amb, zone, quiet, |_| {
        amb.preferencia_inferida_permite
    })
}

/// Variante de [`soltar`] que consulta a preferência inferida individualmente para o `alvo_opaco`
/// canônico de cada aviso retido na fila.
pub fn soltar_com_preferencia<F>(
    estado: &mut EstadoRadar,
    doser: &mut Doser,
    amb: &Ambiente,
    zone: &str,
    quiet: Quiet,
    mut preferencia_para_alvo: F,
) -> Vec<String>
where
    F: FnMut(Option<&str>) -> Option<bool>,
{
    let mut liberados: Vec<Aviso> = Vec::new();
    let mut seguram: Vec<Aviso> = Vec::new();
    for aviso in std::mem::take(&mut estado.fila) {
        let preferencia = preferencia_para_alvo(aviso.alvo_opaco.as_deref());
        match decidir(
            &aviso,
            amb.contexto,
            amb.modos,
            amb.agora_ms,
            amb.minuto_do_dia,
            preferencia,
        ) {
            Veredito::Entregar { .. } => liberados.push(aviso),
            Veredito::Segurar { .. } => seguram.push(aviso),
            Veredito::Bloquear { .. } => {}
        }
    }
    let due: Vec<Due> = liberados
        .iter()
        .map(|a| Due {
            key: a.id.clone(),
            kind: DoseKind::Suggestion,
        })
        .collect();
    let release = doser.release(due, amb.agora_ms, zone, quiet);
    let saem: Vec<String> = release
        .now
        .into_iter()
        .chain(release.group)
        .map(|d| d.key)
        .collect();
    estado.fila = seguram;
    for aviso in liberados {
        if !saem.contains(&aviso.id) {
            estado.fila.push(aviso);
        }
    }
    saem
}

#[cfg(test)]
mod tests {
    use super::super::web_radar::{comparar, Leitura};
    use super::*;
    use crate::agenda::plano::QUIET;
    use crate::proativo::dose::tests::{FakeClock, ZONE};
    use crate::proativo::dose::Clock;

    const TEMA: &str = "Lançamento do Parser";
    const FONTE: &str = "f-sintetica-1";
    const MIN_10H: u32 = 10 * 60;

    /// Uma leitura inicial e uma leitura nova da mesma página: a troca que o radar compara.
    fn troca(antes: &str, depois: &str, ignorar: &[String]) -> Resultado {
        let Resultado::ReferenciaInicial(referencia) =
            comparar(None, &Leitura::Ok(antes.into()), ignorar, 1)
        else {
            panic!("a primeira leitura devia ser a referência inicial");
        };
        comparar(Some(&referencia), &Leitura::Ok(depois.into()), ignorar, 2)
    }

    fn mudanca<'a>(r: &'a Resultado, classe: ClasseFonte) -> Mudanca<'a> {
        Mudanca {
            fonte: FONTE,
            classe,
            isolada: false,
            tema: TEMA,
            resultado: r,
        }
    }

    fn mudanca_isolada<'a>(r: &'a Resultado, classe: ClasseFonte) -> Mudanca<'a> {
        Mudanca {
            fonte: FONTE,
            classe,
            isolada: true,
            tema: TEMA,
            resultado: r,
        }
    }

    fn amb<'a>(i: &'a [Interesse], m: &'a Modos, agora: i64, minuto: u32) -> Ambiente<'a> {
        Ambiente {
            interesses: i,
            modos: m,
            contexto: Contexto::Normal,
            agora_ms: agora,
            minuto_do_dia: minuto,
            preferencia_inferida_permite: None,
        }
    }

    fn chave_de(d: &Desfecho) -> String {
        match d {
            Desfecho::Devido { chave } | Desfecho::Retido { chave } => chave.clone(),
            outro => panic!("sem chave: {outro:?}"),
        }
    }

    #[test]
    fn a_mudanca_relevante_vira_um_aviso_pelo_broker() {
        let clock = FakeClock::at(2026, 12, 15, 10, 0);
        let interesses = [Interesse::do_dono(TEMA)];
        let modos = Modos::default();
        let r = troca("Versão 1.0 lançada", "Versão 2.0 lançada", &[]);
        let mut estado = EstadoRadar::default();
        let mut doser = Doser::default();
        let d = avaliar(
            &mut estado,
            &mudanca(&r, ClasseFonte::Autorizada),
            &amb(&interesses, &modos, clock.now_ms(), MIN_10H),
        );
        let chave = chave_de(&d);
        assert!(matches!(d, Desfecho::Devido { .. }));
        let saem = soltar(
            &mut estado,
            &mut doser,
            &amb(&interesses, &modos, clock.now_ms(), MIN_10H),
            ZONE,
            QUIET,
        );
        assert_eq!(saem, vec![chave]);
        assert!(estado.fila.is_empty());
    }

    #[test]
    fn a_mesma_troca_nao_avisa_duas_vezes() {
        let clock = FakeClock::at(2026, 12, 15, 10, 0);
        let interesses = [Interesse::do_dono(TEMA)];
        let modos = Modos::default();
        let r = troca("Versão 1.0 lançada", "Versão 2.0 lançada", &[]);
        let mut estado = EstadoRadar::default();
        let mut doser = Doser::default();
        let a = amb(&interesses, &modos, clock.now_ms(), MIN_10H);
        assert!(matches!(
            avaliar(&mut estado, &mudanca(&r, ClasseFonte::Autorizada), &a),
            Desfecho::Devido { .. }
        ));
        assert_eq!(soltar(&mut estado, &mut doser, &a, ZONE, QUIET).len(), 1);
        // A mesma troca de novo, depois de já ter saído: não avisa.
        assert_eq!(
            avaliar(&mut estado, &mudanca(&r, ClasseFonte::Autorizada), &a),
            Desfecho::Ignorado(Motivo::Repetida)
        );
        assert!(soltar(&mut estado, &mut doser, &a, ZONE, QUIET).is_empty());
    }

    #[test]
    fn a_mesma_troca_retida_nao_entra_duas_vezes_na_fila() {
        let clock = FakeClock::at(2026, 12, 15, 10, 0);
        let interesses = [Interesse::do_dono(TEMA)];
        let modos = Modos {
            silencio_inicio_min: Some(9 * 60),
            silencio_fim_min: Some(11 * 60),
            ..Modos::default()
        };
        let r = troca("Versão 1.0 lançada", "Versão 2.0 lançada", &[]);
        let mut estado = EstadoRadar::default();
        let a = amb(&interesses, &modos, clock.now_ms(), MIN_10H);
        assert!(matches!(
            avaliar(&mut estado, &mudanca(&r, ClasseFonte::Autorizada), &a),
            Desfecho::Retido { .. }
        ));
        assert_eq!(
            avaliar(&mut estado, &mudanca(&r, ClasseFonte::Autorizada), &a),
            Desfecho::Ignorado(Motivo::Repetida)
        );
        assert_eq!(estado.fila.len(), 1);
    }

    #[test]
    fn durante_o_silencio_a_mudanca_fica_retida_e_sai_depois() {
        let clock = FakeClock::at(2026, 12, 15, 10, 0);
        let interesses = [Interesse::do_dono(TEMA)];
        let modos = Modos {
            silencio_inicio_min: Some(9 * 60),
            silencio_fim_min: Some(11 * 60),
            ..Modos::default()
        };
        let r = troca("Versão 1.0 lançada", "Versão 2.0 lançada", &[]);
        let mut estado = EstadoRadar::default();
        let mut doser = Doser::default();
        let d = avaliar(
            &mut estado,
            &mudanca(&r, ClasseFonte::Autorizada),
            &amb(&interesses, &modos, clock.now_ms(), MIN_10H),
        );
        assert!(matches!(d, Desfecho::Retido { .. }));
        let chave = chave_de(&d);
        // Ainda dentro do silêncio: nada sai e o aviso continua na fila.
        assert!(soltar(
            &mut estado,
            &mut doser,
            &amb(&interesses, &modos, clock.now_ms(), MIN_10H),
            ZONE,
            QUIET
        )
        .is_empty());
        assert_eq!(estado.fila.len(), 1);
        // 11h: o silêncio acabou e a mudança sai.
        clock.advance_min(60);
        assert_eq!(
            soltar(
                &mut estado,
                &mut doser,
                &amb(&interesses, &modos, clock.now_ms(), 11 * 60),
                ZONE,
                QUIET
            ),
            vec![chave]
        );
        assert!(estado.fila.is_empty());
    }

    #[test]
    fn concentracao_absoluta_segura_e_pausa_global_descarta() {
        let clock = FakeClock::at(2026, 12, 15, 10, 0);
        let interesses = [Interesse::do_dono(TEMA)];
        let r = troca("Versão 1.0 lançada", "Versão 2.0 lançada", &[]);
        let mut estado = EstadoRadar::default();
        let mut doser = Doser::default();
        // Concentração absoluta: segura mesmo sendo uma mudança relevante.
        let concentrado = Modos {
            concentracao_absoluta_ate_ms: Some(clock.now_ms() + 3_600_000),
            ..Modos::default()
        };
        assert!(matches!(
            avaliar(
                &mut estado,
                &mudanca(&r, ClasseFonte::Autorizada),
                &amb(&interesses, &concentrado, clock.now_ms(), MIN_10H)
            ),
            Desfecho::Retido { .. }
        ));
        // Pausa global vence tudo: a troca é descartada e nada sai, nem depois da pausa.
        let pausado = Modos {
            pausa_global: true,
            ..Modos::default()
        };
        let r2 = troca("Versão 2.0 lançada", "Versão 3.0 lançada", &[]);
        assert!(matches!(
            avaliar(
                &mut estado,
                &mudanca(&r2, ClasseFonte::Autorizada),
                &amb(&interesses, &pausado, clock.now_ms(), MIN_10H)
            ),
            Desfecho::Ignorado(Motivo::Bloqueada(_))
        ));
        clock.advance_min(120);
        let livre = Modos::default();
        let saem = soltar(
            &mut estado,
            &mut doser,
            &amb(&interesses, &livre, clock.now_ms(), 12 * 60),
            ZONE,
            QUIET,
        );
        // Só a retida pela concentração sai; a descartada pela pausa não volta.
        assert_eq!(saem.len(), 1);
        assert!(estado.fila.is_empty());
    }

    #[test]
    fn fonte_nao_autorizada_e_ignorada() {
        let clock = FakeClock::at(2026, 12, 15, 10, 0);
        let interesses = [Interesse::do_dono(TEMA)];
        let modos = Modos::default();
        let r = troca("Versão 1.0 lançada", "Versão 2.0 lançada", &[]);
        let mut estado = EstadoRadar::default();
        let mut doser = Doser::default();
        let a = amb(&interesses, &modos, clock.now_ms(), MIN_10H);
        for classe in [ClasseFonte::Publica, ClasseFonte::Desconhecida] {
            assert_eq!(
                avaliar(&mut estado, &mudanca(&r, classe), &a),
                Desfecho::Ignorado(Motivo::FonteNaoAutorizada)
            );
        }
        assert!(estado.fila.is_empty());
        assert!(estado.vistas.is_empty());
        assert!(soltar(&mut estado, &mut doser, &a, ZONE, QUIET).is_empty());
    }

    #[test]
    fn interesse_sugerido_nao_ativa_sem_aceite_e_ignorado_nunca_avisa() {
        let clock = FakeClock::at(2026, 12, 15, 10, 0);
        let modos = Modos::default();
        let r = troca("Versão 1.0 lançada", "Versão 2.0 lançada", &[]);
        let mut estado = EstadoRadar::default();
        let mut doser = Doser::default();

        let mut sugerido = [Interesse::sugerido(TEMA)];
        let a = amb(&sugerido, &modos, clock.now_ms(), MIN_10H);
        assert_eq!(
            avaliar(&mut estado, &mudanca(&r, ClasseFonte::Autorizada), &a),
            Desfecho::Ignorado(Motivo::SemInteresseAtivo)
        );
        assert!(estado.fila.is_empty());

        // Com o aceite do dono, a mesma troca passa.
        sugerido[0].aceitar();
        let a = amb(&sugerido, &modos, clock.now_ms(), MIN_10H);
        assert!(matches!(
            avaliar(&mut estado, &mudanca(&r, ClasseFonte::Autorizada), &a),
            Desfecho::Devido { .. }
        ));
        assert_eq!(soltar(&mut estado, &mut doser, &a, ZONE, QUIET).len(), 1);

        // Interesse ignorado pelo dono nunca avisa, mesmo sendo do dono.
        let r2 = troca("Versão 2.0 lançada", "Versão 3.0 lançada", &[]);
        let mut ignorado = Interesse::do_dono(TEMA);
        ignorado.ignorado = true;
        let ignorados = [ignorado];
        let a = amb(&ignorados, &modos, clock.now_ms(), MIN_10H);
        assert_eq!(
            avaliar(&mut estado, &mudanca(&r2, ClasseFonte::Autorizada), &a),
            Desfecho::Ignorado(Motivo::SemInteresseAtivo)
        );
    }

    #[test]
    fn banner_data_e_primeira_leitura_nao_viram_aviso() {
        let clock = FakeClock::at(2026, 12, 15, 10, 0);
        let interesses = [Interesse::do_dono(TEMA)];
        let modos = Modos::default();
        let ignorar = vec!["banner azul".to_string(), "banner verde".to_string()];
        let r = troca(
            "Banner azul. Atualizado em 10/12/2026. Versão 1.0 estável",
            "Banner verde. Atualizado em 15/12/2026. Versão 1.0 estável",
            &ignorar,
        );
        let mut estado = EstadoRadar::default();
        let a = amb(&interesses, &modos, clock.now_ms(), MIN_10H);
        assert_eq!(
            avaliar(&mut estado, &mudanca(&r, ClasseFonte::Autorizada), &a),
            Desfecho::Ignorado(Motivo::SemMudanca)
        );
        // A primeira leitura só guarda a referência; uma leitura que falhou também não avisa.
        let inicial = comparar(None, &Leitura::Ok("Versão 1.0".into()), &[], 1);
        assert_eq!(
            avaliar(&mut estado, &mudanca(&inicial, ClasseFonte::Autorizada), &a),
            Desfecho::Ignorado(Motivo::SemMudanca)
        );
        let falha = comparar(
            Some(&match inicial {
                Resultado::ReferenciaInicial(r) => r,
                _ => unreachable!(),
            }),
            &Leitura::Falha,
            &[],
            2,
        );
        assert_eq!(
            avaliar(&mut estado, &mudanca(&falha, ClasseFonte::Autorizada), &a),
            Desfecho::Ignorado(Motivo::SemMudanca)
        );
        assert!(estado.fila.is_empty());
    }

    #[test]
    fn a_dose_do_proativo_agrupa_e_segura_no_silencio_de_22h() {
        // Duas trocas seguidas na mesma tarde: a segunda espera o grupo de 2 h.
        let clock = FakeClock::at(2026, 12, 15, 10, 0);
        let interesses = [Interesse::do_dono(TEMA)];
        let modos = Modos::default();
        let r1 = troca("Versão 1.0 lançada", "Versão 2.0 lançada", &[]);
        let r2 = troca("Versão 2.0 lançada", "Versão 3.0 lançada", &[]);
        let mut estado = EstadoRadar::default();
        let mut doser = Doser::default();
        let a = amb(&interesses, &modos, clock.now_ms(), MIN_10H);
        avaliar(&mut estado, &mudanca(&r1, ClasseFonte::Autorizada), &a);
        assert_eq!(soltar(&mut estado, &mut doser, &a, ZONE, QUIET).len(), 1);
        avaliar(&mut estado, &mudanca(&r2, ClasseFonte::Autorizada), &a);
        clock.advance_min(60);
        let a = amb(&interesses, &modos, clock.now_ms(), 11 * 60);
        assert!(soltar(&mut estado, &mut doser, &a, ZONE, QUIET).is_empty());
        assert_eq!(estado.fila.len(), 1);
        clock.advance_min(60);
        let a = amb(&interesses, &modos, clock.now_ms(), 12 * 60);
        assert_eq!(soltar(&mut estado, &mut doser, &a, ZONE, QUIET).len(), 1);

        // Mudança às 23h: a dose do proativo segura até as 7h.
        let noite = FakeClock::at(2026, 12, 15, 23, 0);
        let r3 = troca("Versão 3.0 lançada", "Versão 4.0 lançada", &[]);
        let mut estado = EstadoRadar::default();
        let mut doser = Doser::default();
        let a = amb(&interesses, &modos, noite.now_ms(), 23 * 60);
        avaliar(&mut estado, &mudanca(&r3, ClasseFonte::Autorizada), &a);
        assert!(soltar(&mut estado, &mut doser, &a, ZONE, QUIET).is_empty());
        noite.advance_min(8 * 60);
        let a = amb(&interesses, &modos, noite.now_ms(), 7 * 60);
        assert_eq!(soltar(&mut estado, &mut doser, &a, ZONE, QUIET).len(), 1);
    }

    #[test]
    fn aviso_do_radar_preenche_tipo_alvo_e_encaminha_preferencia_inferida() {
        let clock = FakeClock::at(2026, 12, 15, 10, 0);
        let interesses = [Interesse::do_dono(TEMA)];
        let modos = Modos::default();
        let r = troca("Versão 1.0", "Versão 2.0", &[]);
        let mut estado = EstadoRadar::default();
        let mut doser = Doser::default();

        // Em contexto de interrupção com preferencia_inferida_permite = Some(false), segura
        let amb_segura = Ambiente {
            interesses: &interesses,
            modos: &modos,
            contexto: Contexto::Foco,
            agora_ms: clock.now_ms(),
            minuto_do_dia: MIN_10H,
            preferencia_inferida_permite: Some(false),
        };
        let d = avaliar(
            &mut estado,
            &mudanca(&r, ClasseFonte::Autorizada),
            &amb_segura,
        );
        assert!(matches!(d, Desfecho::Retido { .. }));
        let aviso = estado.fila.first().expect("aviso retido na fila");
        assert_eq!(aviso.tipo_alerta, Some(AlertType::Vigia));
        assert_eq!(aviso.alvo_opaco, opaque_target(Some(FONTE)));

        // `silencio::decidir` libera `Prioridade::Alta` em contexto de interrupção quando
        // `preferencia_inferida_permite == Some(true)`. Com `Some(false)` continua retido.
        estado.fila[0].prioridade = Prioridade::Alta;
        assert!(soltar(&mut estado, &mut doser, &amb_segura, ZONE, QUIET).is_empty());

        // Quando preferencia_inferida_permite = Some(true), libera
        let amb_libera = Ambiente {
            preferencia_inferida_permite: Some(true),
            ..amb_segura
        };
        assert_eq!(
            soltar(&mut estado, &mut doser, &amb_libera, ZONE, QUIET).len(),
            1
        );
    }

    #[test]
    fn fonte_publica_e_desconhecida_isolada_aceita_mudanca_com_mesmas_regras() {
        let clock = FakeClock::at(2026, 12, 15, 10, 0);
        let interesses = [Interesse::do_dono(TEMA)];
        let modos = Modos::default();

        for (idx, classe) in [ClasseFonte::Publica, ClasseFonte::Desconhecida]
            .into_iter()
            .enumerate()
        {
            let mut estado = EstadoRadar::default();
            let mut doser = Doser::default();
            let r = troca(&format!("Versão 1.{idx}"), &format!("Versão 2.{idx}"), &[]);
            let a = amb(&interesses, &modos, clock.now_ms(), MIN_10H);

            // Sem isolamento continua bloqueada.
            assert_eq!(
                avaliar(&mut estado, &mudanca(&r, classe), &a),
                Desfecho::Ignorado(Motivo::FonteNaoAutorizada)
            );

            // Com leitura isolada entra, deduplica e respeita silêncio/pausa.
            let d = avaliar(&mut estado, &mudanca_isolada(&r, classe), &a);
            assert!(matches!(d, Desfecho::Devido { .. }));
            assert_eq!(
                avaliar(&mut estado, &mudanca_isolada(&r, classe), &a),
                Desfecho::Ignorado(Motivo::Repetida)
            );
            assert_eq!(soltar(&mut estado, &mut doser, &a, ZONE, QUIET).len(), 1);
        }

        // Interesse sugerido ou pausa global continuam valendo também para leitura isolada.
        let sugerido = [Interesse::sugerido(TEMA)];
        let r_sug = troca("Antes", "Depois", &[]);
        let mut est_sug = EstadoRadar::default();
        assert_eq!(
            avaliar(
                &mut est_sug,
                &mudanca_isolada(&r_sug, ClasseFonte::Desconhecida),
                &amb(&sugerido, &modos, clock.now_ms(), MIN_10H)
            ),
            Desfecho::Ignorado(Motivo::SemInteresseAtivo)
        );
        let pausado = Modos {
            pausa_global: true,
            ..Modos::default()
        };
        assert!(matches!(
            avaliar(
                &mut est_sug,
                &mudanca_isolada(&r_sug, ClasseFonte::Publica),
                &amb(&interesses, &pausado, clock.now_ms(), MIN_10H)
            ),
            Desfecho::Ignorado(Motivo::Bloqueada(_))
        ));
    }

    #[test]
    fn soltar_com_preferencia_avalia_cada_aviso_pelo_proprio_alvo_opaco() {
        let clock = FakeClock::at(2026, 12, 15, 10, 0);
        let interesses = [Interesse::do_dono(TEMA)];
        let modos = Modos::default();
        let r1 = troca("Versão 1.0", "Versão 2.0", &[]);
        let r2 = troca("Versão 2.0", "Versão 3.0", &[]);
        let mut estado = EstadoRadar::default();
        let mut doser = Doser::default();

        let alvo_a = opaque_target(Some("vg-radar-a")).unwrap();
        let alvo_b = opaque_target(Some("vg-radar-b")).unwrap();
        let amb_foco = Ambiente {
            interesses: &interesses,
            modos: &modos,
            contexto: Contexto::Foco,
            agora_ms: clock.now_ms(),
            minuto_do_dia: MIN_10H,
            preferencia_inferida_permite: Some(false),
        };
        let d_a = avaliar(
            &mut estado,
            &Mudanca {
                fonte: &alvo_a,
                classe: ClasseFonte::Autorizada,
                isolada: false,
                tema: TEMA,
                resultado: &r1,
            },
            &amb_foco,
        );
        let d_b = avaliar(
            &mut estado,
            &Mudanca {
                fonte: &alvo_b,
                classe: ClasseFonte::Autorizada,
                isolada: false,
                tema: TEMA,
                resultado: &r2,
            },
            &amb_foco,
        );
        let Desfecho::Retido { chave: chave_a } = d_a else {
            panic!("esperava retido para A: {d_a:?}");
        };
        let Desfecho::Retido { chave: chave_b } = d_b else {
            panic!("esperava retido para B: {d_b:?}");
        };
        assert_eq!(estado.fila[0].alvo_opaco.as_deref(), Some(alvo_a.as_str()));
        assert_eq!(estado.fila[1].alvo_opaco.as_deref(), Some(alvo_b.as_str()));

        // Promove ambos para Prioridade::Alta para que a preferência inferida decida a liberação.
        for aviso in &mut estado.fila {
            aviso.prioridade = Prioridade::Alta;
        }
        let mut vistos = Vec::new();
        let saem =
            soltar_com_preferencia(&mut estado, &mut doser, &amb_foco, ZONE, QUIET, |alvo| {
                vistos.push(alvo.map(str::to_string));
                match alvo {
                    Some(h) if h == alvo_a => Some(true),
                    Some(h) if h == alvo_b => Some(false),
                    _ => None,
                }
            });
        assert_eq!(vistos, vec![Some(alvo_a.clone()), Some(alvo_b.clone())]);
        assert_eq!(saem, vec![chave_a]);
        assert_eq!(estado.fila.len(), 1);
        assert_eq!(estado.fila[0].id, chave_b);
    }
}
