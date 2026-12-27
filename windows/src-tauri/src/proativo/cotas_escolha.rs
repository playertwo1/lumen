#![allow(dead_code)] // AP05d: ligado na seleção real de conta (fatia seguinte)
//! AP05d: adaptador da leitura de cotas do OpenUsage (`cotas_openusage`) para a entrada do núcleo de
//! escolha (`escolha.rs`). Não abre processo novo: quem lê é `cotas_openusage::ler`. Aqui só se traduz.
//!
//! Regras (o núcleo não pode afirmar saldo que este adaptador não tenha lido):
//! - Só vira `Confirmada` a janela lida como atual, com idade em minutos conhecida e `livre` finito na
//!   faixa 0–100. Desatualizada, fora da faixa ou com campo faltando vira `Desconhecida`, e o núcleo
//!   não a usa como saldo.
//! - Mais de uma janela do mesmo prazo (ex.: `gemini-weekly` e `3p-weekly`): vale a mais apertada. Se
//!   alguma delas não for confiável, o prazo inteiro é desconhecido.
//! - `livre` vira inteiro por piso (4,9 % vira 4): nunca arredonda para cima.
//! - Renovação semanal: a data do `suggest` quando vier. Sem ela, o limite superior do prazo
//!   (leitura + 7 dias). A janela de 5 h não tem data no roteador: usa leitura + 5 h.
//! - Capacidade, privacidade, autorização, conta fixada e custo extra não vêm do OpenUsage. Ficam no
//!   padrão restritivo (nenhuma capacidade, sem contexto pessoal, nada autorizado, sem fixação, sem custo
//!   extra). Quem aplica a configuração do dono é `escolha_hub.rs`, por cima desta leitura.
//! - Custo: o OpenUsage não informa custo, então `custo` sai `None` (desconhecido). O núcleo trata como o
//!   mais caro.
//!
//! Sem rede, sem segredo e sem log novo: o único log é o que `cotas_openusage::ler` já escreve.

use std::time::{SystemTime, UNIX_EPOCH};

use crate::ajudantes::descoberta::iso_para_ms;
use crate::cotas_openusage::{self, ContaCota, JanelaCota, Resposta};
use crate::proativo::escolha::{Conta, Cota, FonteCota, Janela, Provedor};

const MINUTO_MS: i64 = 60_000;
const CINCO_HORAS_MS: i64 = 5 * 60 * MINUTO_MS;
const SEMANA_MS: i64 = 7 * 24 * 60 * MINUTO_MS;

/// O que `escolher` recebe: as contas e as cotas por id da conta. `estado` diz de onde veio (`ok`,
/// `ausente` ou `indisponivel`). Sem `ok`, as duas listas saem vazias e nenhuma conta é escolhida.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entrada {
    pub estado: &'static str,
    pub contas: Vec<Conta>,
    pub cotas: Vec<(String, Cota)>,
}

/// Lê o OpenUsage agora e devolve a entrada da escolha. Roda só o que `cotas_openusage::ler` já roda.
pub fn cotas_para_escolha() -> Entrada {
    converter(&cotas_openusage::ler(), agora_ms())
}

fn agora_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

/// Tradução pura: a resposta do roteador vira a entrada, com o relógio que o chamador passa.
pub fn converter(resposta: &Resposta, agora_ms: i64) -> Entrada {
    let estado = match resposta.estado {
        "ok" => "ok",
        "ausente" => "ausente",
        _ => "indisponivel",
    };
    let mut entrada = Entrada {
        estado,
        contas: Vec::new(),
        cotas: Vec::new(),
    };
    if estado != "ok" {
        return entrada;
    }
    for conta in &resposta.contas {
        let Some(provedor) = provedor_de(&conta.provedor) else {
            continue;
        };
        if entrada.contas.iter().any(|c| c.id == conta.instancia) {
            continue;
        }
        entrada.contas.push(Conta {
            id: conta.instancia.clone(),
            provedor,
            modelo: String::new(),
            capacidades: Vec::new(),
            privacidade_ok: false,
            disponivel: true,
            fixada: false,
            custo_extra: false,
            custo: None,
        });
        entrada
            .cotas
            .push((conta.instancia.clone(), cota_da_conta(conta, agora_ms)));
    }
    entrada
}

fn provedor_de(nome: &str) -> Option<Provedor> {
    match nome {
        "claude" => Some(Provedor::Claude),
        "codex" => Some(Provedor::Codex),
        "antigravity" => Some(Provedor::Antigravity),
        "grok" => Some(Provedor::Grok),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Prazo {
    CincoHoras,
    Semanal,
}

/// `session` e `*5h` são a janela de 5 h; `weekly` e `*weekly` são a semanal.
fn prazo_da_chave(chave: &str) -> Option<Prazo> {
    if chave == "session" || chave.ends_with("5h") {
        Some(Prazo::CincoHoras)
    } else if chave == "weekly" || chave.ends_with("weekly") {
        Some(Prazo::Semanal)
    } else {
        None
    }
}

/// A idade da leitura em minutos, só se a janela for confiável: atual, com idade e `livre` na faixa.
fn idade_se_confiavel(j: &JanelaCota) -> Option<u32> {
    let livre_ok = j.livre_pct.is_finite() && (0.0..=100.0).contains(&j.livre_pct);
    if j.atual && livre_ok {
        j.minutos
    } else {
        None
    }
}

/// A janela de um prazo e a idade da leitura em ms (0 quando a janela é desconhecida). `None` quando o
/// roteador não trouxe nenhuma janela desse prazo.
fn janela_do_prazo(janelas: &[JanelaCota], prazo: Prazo, agora_ms: i64) -> Option<(Janela, i64)> {
    let candidatas: Vec<&JanelaCota> = janelas
        .iter()
        .filter(|j| prazo_da_chave(&j.janela) == Some(prazo))
        .collect();
    if candidatas.is_empty() {
        return None;
    }
    let confiaveis: Option<Vec<u32>> = candidatas.iter().copied().map(idade_se_confiavel).collect();
    let Some(idades) = confiaveis else {
        return Some((desconhecida(agora_ms), 0));
    };
    let idade_min = idades.iter().copied().max().unwrap_or(0);
    let escolhida = candidatas
        .iter()
        .min_by(|a, b| a.livre_pct.total_cmp(&b.livre_pct))?;
    let leitura_ms = agora_ms.saturating_sub(i64::from(idade_min).saturating_mul(MINUTO_MS));
    let (renova_ms, renova_estimada) = match prazo {
        Prazo::CincoHoras => (leitura_ms.saturating_add(CINCO_HORAS_MS), true),
        Prazo::Semanal => match escolhida.renova_em.as_deref().and_then(iso_para_ms) {
            Some(ms) => (ms, false),
            None => (leitura_ms.saturating_add(SEMANA_MS), true),
        },
    };
    // `livre` está em 0..=100 (garantido por `idade_se_confiavel`), então o piso cabe em u32.
    let restante = escolhida.livre_pct.floor() as u32;
    Some((
        Janela {
            restante,
            total: 100,
            renova_ms,
            renova_estimada,
            fonte: FonteCota::Confirmada,
        },
        i64::from(idade_min).saturating_mul(MINUTO_MS),
    ))
}

fn desconhecida(agora_ms: i64) -> Janela {
    Janela {
        restante: 0,
        total: 100,
        renova_ms: agora_ms,
        renova_estimada: true,
        fonte: FonteCota::Desconhecida,
    }
}

fn cota_da_conta(conta: &ContaCota, agora_ms: i64) -> Cota {
    let cinco = janela_do_prazo(&conta.janelas, Prazo::CincoHoras, agora_ms);
    let semana = janela_do_prazo(&conta.janelas, Prazo::Semanal, agora_ms);
    // A leitura mais velha das janelas data a cota inteira: nunca se afirma frescor que não há.
    let idade_ms = [cinco.as_ref(), semana.as_ref()]
        .into_iter()
        .flatten()
        .map(|(_, idade)| *idade)
        .max()
        .unwrap_or(0);
    Cota {
        cinco_horas: cinco.map(|(j, _)| j),
        semanal: semana.map(|(j, _)| j),
        atualizada_ms: agora_ms.saturating_sub(idade_ms),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cotas_openusage::consultar_com;
    use crate::delegar_contas::{Processo, Saida};
    use crate::proativo::escolha::{
        escolher, saldo_confirmado, Escolha, Ledger, Pedido, Reserva, VALIDADE_COTA_MS,
    };
    use std::path::Path;
    use std::time::Duration;

    /// 2026-12-15 12:00 UTC: o relógio falso de todos os testes.
    fn agora() -> i64 {
        iso_para_ms("2026-12-15T12:00:00Z").expect("data de teste")
    }

    fn janela(
        chave: &str,
        livre: f64,
        atual: bool,
        minutos: Option<u32>,
        renova_em: Option<&str>,
    ) -> JanelaCota {
        JanelaCota {
            janela: chave.to_string(),
            livre_pct: livre,
            atual,
            minutos,
            renova_em: renova_em.map(str::to_string),
        }
    }

    fn conta(provedor: &str, instancia: &str, janelas: Vec<JanelaCota>) -> ContaCota {
        ContaCota {
            provedor: provedor.to_string(),
            instancia: instancia.to_string(),
            janelas,
        }
    }

    fn resposta_ok(contas: Vec<ContaCota>) -> Resposta {
        Resposta {
            estado: "ok",
            contas,
        }
    }

    fn cota_de<'a>(entrada: &'a Entrada, id: &str) -> &'a Cota {
        entrada
            .cotas
            .iter()
            .find(|(i, _)| i == id)
            .map(|(_, c)| c)
            .expect("a conta tem cota")
    }

    fn saldo(entrada: &Entrada, id: &str) -> Option<u32> {
        saldo_confirmado(cota_de(entrada, id), agora(), VALIDADE_COTA_MS)
    }

    #[test]
    fn ok_completo_vira_cota_confirmada_com_a_renovacao_do_suggest() {
        let r = resposta_ok(vec![conta(
            "claude",
            "claude-exemplo-b",
            vec![
                janela("session", 80.0, true, Some(1), None),
                janela("weekly", 13.0, true, Some(1), Some("2026-12-20T15:00:00Z")),
            ],
        )]);
        let e = converter(&r, agora());
        assert_eq!(e.estado, "ok");
        assert_eq!(e.contas.len(), 1);
        let c = &e.contas[0];
        assert_eq!(c.id, "claude-exemplo-b");
        assert_eq!(c.provedor, Provedor::Claude);
        assert!(c.disponivel);
        assert!(!c.privacidade_ok && !c.fixada && !c.custo_extra);
        assert!(c.capacidades.is_empty());

        let cota = cota_de(&e, "claude-exemplo-b");
        let cinco = cota.cinco_horas.as_ref().expect("janela de 5 h");
        assert_eq!((cinco.fonte, cinco.restante), (FonteCota::Confirmada, 80));
        // Sem data no roteador: leitura de 1 min + 5 h, marcada como estimada.
        assert_eq!(cinco.renova_ms, agora() - MINUTO_MS + CINCO_HORAS_MS);
        assert!(cinco.renova_estimada);
        let semana = cota.semanal.as_ref().expect("semanal");
        assert_eq!((semana.fonte, semana.restante), (FonteCota::Confirmada, 13));
        assert_eq!(
            semana.renova_ms,
            iso_para_ms("2026-12-20T15:00:00Z").expect("data de teste")
        );
        assert!(!semana.renova_estimada);
        assert_eq!(cota.atualizada_ms, agora() - MINUTO_MS);
        // O menor restante entre as duas janelas é o saldo confirmado.
        assert_eq!(saldo(&e, "claude-exemplo-b"), Some(13));
    }

    #[test]
    fn so_semanal_nao_vira_saldo_e_sem_data_usa_o_limite_de_sete_dias() {
        let r = resposta_ok(vec![conta(
            "grok",
            "grok-exemplo",
            vec![janela("weekly", 40.0, true, Some(2), None)],
        )]);
        let e = converter(&r, agora());
        let cota = cota_de(&e, "grok-exemplo");
        assert!(cota.cinco_horas.is_none(), "sem janela de 5 h não há saldo");
        let semana = cota.semanal.as_ref().expect("semanal");
        assert_eq!(semana.renova_ms, agora() - 2 * MINUTO_MS + SEMANA_MS);
        assert!(semana.renova_estimada);
        assert_eq!(saldo(&e, "grok-exemplo"), None);
    }

    #[test]
    fn ausente_ou_indisponivel_nao_traz_conta_nem_cota() {
        for estado in ["ausente", "indisponivel"] {
            let r = Resposta {
                estado,
                contas: Vec::new(),
            };
            let e = converter(&r, agora());
            assert_eq!(e.estado, estado);
            assert!(e.contas.is_empty() && e.cotas.is_empty());
        }
        // Um estado que não é ok nunca usa as contas que vierem junto.
        let r = Resposta {
            estado: "indisponivel",
            contas: vec![conta(
                "claude",
                "claude-exemplo-b",
                vec![janela("session", 80.0, true, Some(1), None)],
            )],
        };
        let e = converter(&r, agora());
        assert!(e.contas.is_empty() && e.cotas.is_empty());
    }

    #[test]
    fn valor_fora_da_faixa_ou_nao_numerico_e_desconhecido() {
        let r = resposta_ok(vec![
            conta(
                "claude",
                "claude-exemplo-c",
                vec![
                    janela("session", 150.0, true, Some(1), None),
                    janela("weekly", 50.0, true, Some(1), None),
                ],
            ),
            conta(
                "codex",
                "codex-exemplo-c",
                vec![
                    janela("session", -3.0, true, Some(1), None),
                    janela("weekly", 50.0, true, Some(1), None),
                ],
            ),
            conta(
                "grok",
                "grok-exemplo-c",
                vec![janela("weekly", f64::NAN, true, Some(1), None)],
            ),
        ]);
        let e = converter(&r, agora());
        assert_eq!(e.contas.len(), 3, "a conta continua listada");
        for id in ["claude-exemplo-c", "codex-exemplo-c", "grok-exemplo-c"] {
            assert_eq!(saldo(&e, id), None, "{id} não pode virar saldo");
        }
        let fora = cota_de(&e, "claude-exemplo-c");
        assert_eq!(
            fora.cinco_horas.as_ref().map(|j| j.fonte),
            Some(FonteCota::Desconhecida)
        );
    }

    #[test]
    fn campo_faltando_ou_leitura_desatualizada_nao_vira_saldo() {
        let r = resposta_ok(vec![
            // Sem a idade da leitura (minutos) a janela não é confiável.
            conta(
                "claude",
                "claude-exemplo-d",
                vec![
                    janela("session", 60.0, true, None, None),
                    janela("weekly", 50.0, true, Some(1), None),
                ],
            ),
            // Leitura que o OpenUsage marca como não atual: não é saldo, mesmo com 6 min.
            conta(
                "claude",
                "claude-exemplo-e",
                vec![
                    janela("session", 60.0, true, Some(1), None),
                    janela("weekly", 50.0, false, Some(6), None),
                ],
            ),
        ]);
        let e = converter(&r, agora());
        assert_eq!(saldo(&e, "claude-exemplo-d"), None);
        assert_eq!(saldo(&e, "claude-exemplo-e"), None);
    }

    #[test]
    fn leitura_mais_velha_que_a_validade_nao_vira_saldo() {
        let r = resposta_ok(vec![conta(
            "claude",
            "claude-exemplo-f",
            vec![
                janela("session", 60.0, true, Some(20), None),
                janela("weekly", 50.0, true, Some(20), None),
            ],
        )]);
        let e = converter(&r, agora());
        assert_eq!(
            saldo(&e, "claude-exemplo-f"),
            None,
            "20 min > validade de 15"
        );
    }

    #[test]
    fn entre_janelas_do_mesmo_prazo_vale_a_mais_apertada_com_piso() {
        let r = resposta_ok(vec![conta(
            "antigravity",
            "antigravity-exemplo",
            vec![
                janela("gemini-5h", 100.0, true, Some(0), None),
                janela("3p-5h", 30.0, true, Some(0), None),
                janela("gemini-weekly", 4.9, true, Some(0), None),
                janela("3p-weekly", 100.0, true, Some(0), None),
            ],
        )]);
        let e = converter(&r, agora());
        let cota = cota_de(&e, "antigravity-exemplo");
        assert_eq!(cota.cinco_horas.as_ref().map(|j| j.restante), Some(30));
        assert_eq!(
            cota.semanal.as_ref().map(|j| j.restante),
            Some(4),
            "4,9 vira 4"
        );
        assert_eq!(saldo(&e, "antigravity-exemplo"), Some(4));
    }

    #[test]
    fn se_uma_janela_do_mesmo_prazo_nao_e_confiavel_o_prazo_inteiro_e_desconhecido() {
        let r = resposta_ok(vec![conta(
            "antigravity",
            "antigravity-b",
            vec![
                janela("gemini-5h", 100.0, true, Some(0), None),
                janela("3p-5h", 30.0, false, Some(9), None),
                janela("gemini-weekly", 80.0, true, Some(0), None),
            ],
        )]);
        let e = converter(&r, agora());
        assert_eq!(saldo(&e, "antigravity-b"), None);
        assert_eq!(
            cota_de(&e, "antigravity-b")
                .cinco_horas
                .as_ref()
                .map(|j| j.fonte),
            Some(FonteCota::Desconhecida)
        );
    }

    #[test]
    fn contas_de_provedor_fora_do_nucleo_ficam_de_fora() {
        let r = resposta_ok(vec![conta(
            "outro",
            "outro-exemplo",
            vec![janela("session", 80.0, true, Some(1), None)],
        )]);
        assert!(converter(&r, agora()).contas.is_empty());
    }

    /// Roteador falso: `accounts` devolve o texto dado e o `suggest` do Claude devolve um JSON fixo.
    /// Nada roda de verdade; o texto passa pelo mesmo leitor que a aba de Agentes usa.
    struct Falso {
        accounts: &'static str,
        suggest_claude: &'static str,
    }

    impl Processo for Falso {
        fn rodar(&self, _exe: &Path, args: &[String], _prazo: Duration) -> Result<Saida, String> {
            let texto = if args.first().map(String::as_str) == Some("accounts") {
                self.accounts
            } else if args.get(2).map(String::as_str) == Some("claude") {
                self.suggest_claude
            } else {
                return Err("sem resposta".to_string());
            };
            Ok(Saida {
                codigo: Some(0),
                stdout: texto.as_bytes().to_vec(),
            })
        }
    }

    #[test]
    fn leitor_real_e_adaptador_se_encontram_e_o_nucleo_escolhe() {
        const CONTAS: &str = "\
acc-000000000002  claude       → claude-exemplo-b
    session=80% livre(current, 1 min)  weekly=13% livre(current, 1 min)
acc-000000000003  antigravity  → antigravity-exemplo
    gemini-5h=100% livre(current, 0 min)  gemini-weekly=4.9% livre(current, 0 min)  3p-weekly=100% livre(current, 0 min)
acc-000000000004  codex        → codex-exemplo
    session=150% livre(current, 0 min)  weekly=60% livre(current, 0 min)
";
        const SUGGEST_CLAUDE: &str = r#"{
  "recommendation": {
    "providerInstanceId": "claude-exemplo-b",
    "weeklyResetsAt": "2026-12-20T15:00:00Z"
  },
  "metrics": { "fiveHour": "session", "weekly": "weekly" },
  "alternatives": []
}"#;
        let falso = Falso {
            accounts: CONTAS,
            suggest_claude: SUGGEST_CLAUDE,
        };
        let resposta = consultar_com(&falso, Some(Path::new("x.exe")));
        assert_eq!(resposta.estado, "ok");
        let mut e = converter(&resposta, agora());

        assert_eq!(saldo(&e, "claude-exemplo-b"), Some(13));
        assert_eq!(saldo(&e, "antigravity-exemplo"), Some(4));
        // O roteador mandou 150 %: o leitor já descartou a janela, então a semanal (60 %) não basta.
        assert_eq!(saldo(&e, "codex-exemplo"), None);

        // Com capacidade dada pela configuração, a entrada chega inteira ao núcleo.
        for c in &mut e.contas {
            c.capacidades = vec!["texto".to_string()];
        }
        let pedido = Pedido {
            id: "p1".to_string(),
            direto: true,
            prioridade: 0,
            custo: 10,
            capacidade_exigida: "texto".to_string(),
            contexto_pessoal: false,
            conta_fixa: None,
            permite_trocar_provedor: true,
        };
        let reservas: &[(String, Reserva)] = &[];
        let escolha = escolher(
            &pedido,
            &e.contas,
            &e.cotas,
            reservas,
            &Ledger::default(),
            agora(),
        );
        assert!(
            matches!(&escolha, Escolha::Conta { id, .. } if id == "claude-exemplo-b"),
            "a conta com 13 % sobra no custo 10: {escolha:?}"
        );
    }

    #[test]
    fn janela_do_leitor_com_valor_fora_da_faixa_nao_chega_ao_adaptador() {
        // O leitor já recusa 150 %: a janela some e o prazo fica sem leitura (nunca 0 %).
        let contas = crate::cotas_openusage::ler_contas(
            "acc-000000000009  codex  → codex-exemplo\n    session=150% livre(current, 0 min)  weekly=60% livre(current, 0 min)\n",
        )
        .expect("forma do roteador");
        let e = converter(&resposta_ok(contas), agora());
        assert!(cota_de(&e, "codex-exemplo").cinco_horas.is_none());
        assert_eq!(saldo(&e, "codex-exemplo"), None);
    }

    #[test]
    fn cache_envelhecido_nao_passa_por_fresco_no_adaptador() {
        use crate::cotas_openusage::CacheCotas;
        use std::sync::atomic::{AtomicU64, Ordering};
        use std::time::Instant;

        let falso = Falso {
            accounts: "\
acc-000000000002  claude  → claude-exemplo-b
    session=80% livre(current, 14 min)  weekly=50% livre(current, 14 min)
",
            suggest_claude: r#"{"recommendation":null,"metrics":{"weekly":"weekly"},"alternatives":[]}"#,
        };
        let cache = CacheCotas::new(Duration::from_secs(300));
        let base = Instant::now();
        let offset = AtomicU64::new(0);
        let relogio = || base + Duration::from_secs(offset.load(Ordering::SeqCst));

        // Na captura (14 min <= 15 min): ainda é saldo confirmado.
        let r0 = cache.ler_com(&falso, Some(Path::new("x.exe")), relogio);
        let e0 = converter(&r0, agora());
        assert_eq!(saldo(&e0, "claude-exemplo-b"), Some(50));

        // 2 minutos depois em cache (14 + 2 = 16 min > 15 min): deixa de ser fresco.
        offset.store(120, Ordering::SeqCst);
        let r2 = cache.ler_com(&falso, Some(Path::new("x.exe")), relogio);
        let e2 = converter(&r2, agora());
        assert_eq!(
            saldo(&e2, "claude-exemplo-b"),
            None,
            "leitura envelhecida no cache não pode passar por fresca"
        );
    }
}
