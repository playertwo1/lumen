// AP05d · Painel "Contas dos agentes" do Hub e os dois comandos que o alimentam.
//
// `proativo_escolha` lê a cota (adaptador `cotas_escolha`), aplica a conta fixada (`fixadas`) e
// pergunta ao núcleo (`escolha::escolher`) qual conta usaria agora, e por quê. Não dispara nada, não
// reserva orçamento e não grava nada. `proativo_escolha_fixar` troca a conta fixada de um agente (ou
// volta ao automático) depois de conferir que a conta existe naquele agente.
//
// Regras da tela (o núcleo não pode afirmar saldo que não tem):
// - cota desconhecida, estimada, desatualizada ou sem uma das janelas aparece como `livre: null`;
//   quem mostra escreve "cota desconhecida", nunca cheia nem zero;
// - a janela só mostra número quando a leitura dela é confirmada e a cota ainda é fresca;
// - a conta fixada não muda sozinha: sem margem, ou sem a conta na leitura, a escolha aguarda.
//
// As leituras (OpenUsage) rodam fora da thread da UI, como em `openusage_cotas`.

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use super::cotas_escolha::{self, Entrada};
use super::dose::{Clock, SystemClock};
use super::escolha::{
    cota_fresca, escolher, restante_confirmado, saldo_confirmado, Conta, Cota, Escolha, Ledger,
    Pedido, Provedor, VALIDADE_COTA_MS,
};
use super::fixadas::{self, Fixadas};

/// Capacidade que o pedido de referência exige. O padrão restritivo não dá capacidade a nenhuma conta
/// (a configuração vem numa fatia seguinte), então a escolha agora diz o motivo verdadeiro.
pub const CAPACIDADE_REFERENCIA: &str = "texto";
/// Custo do pedido de referência, na escala de `Janela::restante` (1 % da janela).
pub const CUSTO_REFERENCIA: u32 = 1;
/// Os agentes que a tela conhece, na ordem em que aparecem. A chave é a do roteador.
pub const AGENTES: [&str; 4] = ["claude", "codex", "antigravity", "grok"];

const LEITURA_FALHOU: &str = "Não foi possível ler as contas agora. Tente de novo.";

/// A chave do agente (a do roteador) para um provedor do núcleo.
fn chave(provedor: Provedor) -> &'static str {
    match provedor {
        Provedor::Claude => "claude",
        Provedor::Codex => "codex",
        Provedor::Antigravity => "antigravity",
        Provedor::Grok => "grok",
    }
}

/// Uma janela da conta. `livre` é `None` quando a janela não é confirmada: nunca vira número.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JanelaVisao {
    /// `cinco_horas` ou `semanal`; a tela escreve o rótulo.
    pub janela: &'static str,
    pub livre: Option<u32>,
}

/// Uma conta com a cota. `livre` é o saldo confirmado (a janela mais apertada); `None` é cota desconhecida.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContaVisao {
    pub id: String,
    pub livre: Option<u32>,
    pub janelas: Vec<JanelaVisao>,
    pub fixada: bool,
}

/// O que o núcleo escolheria agora para o agente, e o motivo (inclusive quando não escolhe).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EscolhaVisao {
    pub conta: Option<String>,
    pub motivo: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgenteVisao {
    /// A chave do agente (`claude`, `codex`, `antigravity`, `grok`).
    pub agente: String,
    /// A conta fixada pelo dono; `None` é automático.
    pub fixada: Option<String>,
    pub contas: Vec<ContaVisao>,
    pub escolha: EscolhaVisao,
}

/// A tela inteira. Sem `ok`, a lista de agentes vem vazia e o estado diz de onde faltou o dado.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisaoEscolha {
    pub estado: &'static str,
    pub agentes: Vec<AgenteVisao>,
}

/// O pedido de fixar: o agente e a conta, ou `None` para o automático.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PedidoFixar {
    pub agente: String,
    #[serde(default)]
    pub conta: Option<String>,
}

fn janelas_visao(cota: &Cota, agora_ms: i64) -> Vec<JanelaVisao> {
    let fresca = cota_fresca(cota, agora_ms, VALIDADE_COTA_MS);
    [
        ("cinco_horas", cota.cinco_horas.as_ref()),
        ("semanal", cota.semanal.as_ref()),
    ]
    .into_iter()
    .map(|(janela, j)| JanelaVisao {
        janela,
        livre: if fresca {
            j.and_then(|j| restante_confirmado(j, agora_ms))
        } else {
            None
        },
    })
    .collect()
}

fn conta_visao(conta: &Conta, cota: &Cota, agora_ms: i64) -> ContaVisao {
    ContaVisao {
        id: conta.id.clone(),
        livre: saldo_confirmado(cota, agora_ms, VALIDADE_COTA_MS),
        janelas: janelas_visao(cota, agora_ms),
        fixada: conta.fixada,
    }
}

/// Um agente: as contas dele com a cota, a fixada e a escolha que o núcleo faria agora.
fn agente_visao(
    agente: &str,
    entrada: &Entrada,
    fixada: Option<&str>,
    agora_ms: i64,
) -> AgenteVisao {
    let contas: Vec<Conta> = entrada
        .contas
        .iter()
        .filter(|c| chave(c.provedor) == agente)
        .map(|c| {
            let mut nova = c.clone();
            nova.fixada = fixada == Some(nova.id.as_str());
            nova
        })
        .collect();
    // Pedido de referência, só para mostrar a escolha: nada é reservado nem disparado.
    // `conta_fixa` leva a preferência do dono ao núcleo, então uma conta fixa que sumiu aguarda em vez de trocar.
    let pedido = Pedido {
        id: format!("referencia-{agente}"),
        direto: true,
        prioridade: 1,
        custo: CUSTO_REFERENCIA,
        capacidade_exigida: CAPACIDADE_REFERENCIA.to_string(),
        contexto_pessoal: false,
        conta_fixa: fixada.map(str::to_string),
        permite_trocar_provedor: true,
    };
    let escolha = escolher(
        &pedido,
        &contas,
        &entrada.cotas,
        &[],
        &Ledger::default(),
        agora_ms,
    );
    let (conta, motivo) = match escolha {
        Escolha::Conta { id, motivo } => (Some(id), motivo),
        Escolha::Adiar(motivo) | Escolha::SemAlternativaLocal(motivo) => (None, motivo),
    };
    let contas_visao = contas
        .iter()
        .map(|c| {
            let cota = entrada
                .cotas
                .iter()
                .find(|(id, _)| *id == c.id)
                .map(|(_, cota)| cota.clone())
                .unwrap_or_default();
            conta_visao(c, &cota, agora_ms)
        })
        .collect();
    AgenteVisao {
        agente: agente.to_string(),
        fixada: fixada.map(str::to_string),
        contas: contas_visao,
        escolha: EscolhaVisao { conta, motivo },
    }
}

/// A tela a partir da leitura e da preferência. Função pura: o relógio entra por `agora_ms`.
pub fn visao(entrada: &Entrada, fixadas: &Fixadas, agora_ms: i64) -> VisaoEscolha {
    if entrada.estado != "ok" {
        return VisaoEscolha {
            estado: entrada.estado,
            agentes: Vec::new(),
        };
    }
    let agentes = AGENTES
        .iter()
        .copied()
        .filter(|agente| {
            fixadas.conta_de(agente).is_some()
                || entrada.contas.iter().any(|c| chave(c.provedor) == *agente)
        })
        .map(|agente| agente_visao(agente, entrada, fixadas.conta_de(agente), agora_ms))
        .collect();
    VisaoEscolha {
        estado: "ok",
        agentes,
    }
}

/// Confere o pedido de fixar e devolve a preferência nova (sem gravar). O agente precisa ser conhecido e a
/// conta precisa existir naquele agente na leitura atual. Conta vazia significa automático.
pub fn pedir_fixacao(
    entrada: &Entrada,
    atual: &Fixadas,
    agente: &str,
    conta: Option<&str>,
) -> Result<Fixadas, String> {
    if !AGENTES.contains(&agente) {
        return Err("Este agente não está na lista de contas.".into());
    }
    let conta = conta.map(str::trim).filter(|c| !c.is_empty());
    if let Some(id) = conta {
        let existe = entrada
            .contas
            .iter()
            .any(|c| chave(c.provedor) == agente && c.id == id);
        if !existe {
            return Err(
                "Esta conta não aparece neste agente agora. Atualize a lista e escolha de novo."
                    .into(),
            );
        }
    }
    Ok(atual.com(agente, conta))
}

fn agora_ms() -> i64 {
    SystemClock.now_ms()
}

/// A tela de contas. Lê o OpenUsage fora da UI; só a janela do Hub chega aqui.
#[tauri::command]
pub async fn proativo_escolha(window: WebviewWindow) -> Result<VisaoEscolha, String> {
    crate::window_guard::only_hub(&window)?;
    let entrada = tauri::async_runtime::spawn_blocking(cotas_escolha::cotas_para_escolha)
        .await
        .map_err(|_| LEITURA_FALHOU.to_string())?;
    Ok(visao(&entrada, &fixadas::fixadas_no_app(), agora_ms()))
}

/// Fixa uma conta a um agente, ou volta ao automático. Devolve a tela depois da mudança.
#[tauri::command]
pub async fn proativo_escolha_fixar(
    window: WebviewWindow,
    pedido: PedidoFixar,
) -> Result<VisaoEscolha, String> {
    crate::window_guard::only_hub(&window)?;
    tauri::async_runtime::spawn_blocking(move || -> Result<VisaoEscolha, String> {
        let entrada = cotas_escolha::cotas_para_escolha();
        let nova = fixadas::alterar_no_app(|atual| {
            pedir_fixacao(
                &entrada,
                atual,
                pedido.agente.trim(),
                pedido.conta.as_deref(),
            )
        })?;
        Ok(visao(&entrada, &nova, agora_ms()))
    })
    .await
    .map_err(|_| LEITURA_FALHOU.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proativo::escolha::{FonteCota, Janela};

    const MIN: i64 = 60_000;
    const AGORA: i64 = 1_800_000_000_000;

    fn conta(id: &str, provedor: Provedor) -> Conta {
        Conta {
            id: id.to_string(),
            provedor,
            modelo: "modelo-sintetico".to_string(),
            capacidades: vec!["texto".to_string()],
            privacidade_ok: false,
            disponivel: true,
            fixada: false,
            custo_extra: false,
        }
    }

    fn janela(restante: u32, renova_em_min: i64) -> Option<Janela> {
        Some(Janela {
            restante,
            total: 100,
            renova_ms: AGORA + renova_em_min * MIN,
            fonte: FonteCota::Confirmada,
        })
    }

    /// Cota lida agora: 5 h renova em 2 h; semana em 7 dias.
    fn cota(cinco: u32, semana: u32) -> Cota {
        Cota {
            cinco_horas: janela(cinco, 120),
            semanal: janela(semana, 7 * 24 * 60),
            atualizada_ms: AGORA,
        }
    }

    fn entrada(pares: Vec<(Conta, Cota)>) -> Entrada {
        Entrada {
            estado: "ok",
            contas: pares.iter().map(|(c, _)| c.clone()).collect(),
            cotas: pares.into_iter().map(|(c, k)| (c.id, k)).collect(),
        }
    }

    fn claude_a_e_b(a: Cota, b: Cota) -> Entrada {
        entrada(vec![
            (conta("conta-a", Provedor::Claude), a),
            (conta("conta-b", Provedor::Claude), b),
        ])
    }

    fn fixada(agente: &str, conta_id: &str) -> Fixadas {
        Fixadas::default().com(agente, Some(conta_id))
    }

    fn do_agente<'a>(v: &'a VisaoEscolha, agente: &str) -> &'a AgenteVisao {
        v.agentes.iter().find(|a| a.agente == agente).unwrap()
    }

    #[test]
    fn automatico_escolhe_entre_as_com_margem_a_que_renova_primeiro() {
        // conta-a tem mais margem (90 %), mas renova em 2 h; conta-b tem 40 % e renova em 30 min.
        // O núcleo só exige margem para o custo e desempata pela renovação mais próxima.
        let a = cota(90, 95);
        let b = Cota {
            cinco_horas: janela(40, 30),
            semanal: janela(50, 7 * 24 * 60),
            atualizada_ms: AGORA,
        };
        let e = claude_a_e_b(a, b);
        let v = visao(&e, &Fixadas::default(), AGORA);
        let claude = do_agente(&v, "claude");
        assert_eq!(claude.fixada, None);
        assert_eq!(claude.escolha.conta.as_deref(), Some("conta-b"));
        assert!(
            claude.escolha.motivo.contains("conta-b escolhida"),
            "{}",
            claude.escolha.motivo
        );
    }

    #[test]
    fn conta_fixada_e_respeitada_mesmo_com_menos_margem() {
        let e = claude_a_e_b(cota(30, 50), cota(80, 90));
        let v = visao(&e, &fixada("claude", "conta-a"), AGORA);
        let claude = do_agente(&v, "claude");
        assert_eq!(claude.fixada.as_deref(), Some("conta-a"));
        assert_eq!(claude.escolha.conta.as_deref(), Some("conta-a"));
        assert!(
            claude.escolha.motivo.contains("conta fixa"),
            "{}",
            claude.escolha.motivo
        );
        assert!(
            claude
                .contas
                .iter()
                .find(|c| c.id == "conta-a")
                .unwrap()
                .fixada
        );
    }

    #[test]
    fn conta_fixada_sem_margem_aguarda_e_nao_troca() {
        // conta-a tem 0 % livre: não cabe o custo de 1 %. conta-b tem margem, mas não pode ser usada.
        let e = claude_a_e_b(cota(0, 0), cota(80, 90));
        let v = visao(&e, &fixada("claude", "conta-a"), AGORA);
        let claude = do_agente(&v, "claude");
        assert_eq!(claude.escolha.conta, None);
        assert!(
            claude.escolha.motivo.contains("não é automática"),
            "{}",
            claude.escolha.motivo
        );
    }

    #[test]
    fn conta_fixada_que_sumiu_aguarda_em_vez_de_trocar_em_silencio() {
        let e = claude_a_e_b(cota(30, 50), cota(80, 90));
        let v = visao(&e, &fixada("claude", "conta-x"), AGORA);
        let claude = do_agente(&v, "claude");
        assert_eq!(claude.escolha.conta, None);
        assert!(
            claude.escolha.motivo.contains("não está na lista"),
            "{}",
            claude.escolha.motivo
        );
        // A conta que sobrou não aparece como fixada: a fixada é a que sumiu.
        assert!(claude.contas.iter().all(|c| !c.fixada));
    }

    #[test]
    fn cota_desconhecida_nunca_vira_saldo_nem_aparece_cheia() {
        // conta-a: leitura velha (16 min) com 100 % livre; não pode virar saldo.
        let velha = Cota {
            atualizada_ms: AGORA - 16 * MIN,
            ..cota(100, 100)
        };
        // conta-b: 5 h confirmada, semana desconhecida: a semana não tem número.
        let meio = Cota {
            semanal: Some(Janela {
                restante: 0,
                total: 100,
                renova_ms: AGORA,
                fonte: FonteCota::Desconhecida,
            }),
            ..cota(90, 0)
        };
        let e = claude_a_e_b(velha, meio);
        let v = visao(&e, &Fixadas::default(), AGORA);
        let claude = do_agente(&v, "claude");

        let a = claude.contas.iter().find(|c| c.id == "conta-a").unwrap();
        assert_eq!(a.livre, None);
        assert!(a.janelas.iter().all(|j| j.livre.is_none()));

        let b = claude.contas.iter().find(|c| c.id == "conta-b").unwrap();
        assert_eq!(b.livre, None, "semana desconhecida: a conta não tem saldo");
        assert_eq!(
            b.janelas[0].livre,
            Some(90),
            "5 h confirmada mostra a leitura dela"
        );
        assert_eq!(
            b.janelas[1].livre, None,
            "semana desconhecida não vira zero nem cheia"
        );

        // Nenhuma das duas é escolhida: sem saldo confirmado não há escolha automática.
        assert_eq!(claude.escolha.conta, None);
    }

    #[test]
    fn sem_capacidade_no_padrao_restritivo_o_nucleo_nao_escolhe() {
        // O adaptador devolve contas sem capacidade: a escolha diz o motivo e não dispara nada.
        let sem_capacidade = Conta {
            capacidades: Vec::new(),
            ..conta("conta-a", Provedor::Claude)
        };
        let e = entrada(vec![(sem_capacidade, cota(80, 90))]);
        let v = visao(&e, &Fixadas::default(), AGORA);
        let claude = do_agente(&v, "claude");
        assert_eq!(claude.escolha.conta, None);
        assert!(
            claude.escolha.motivo.contains("capacidade texto"),
            "{}",
            claude.escolha.motivo
        );
    }

    #[test]
    fn leitura_sem_ok_nao_mostra_agente_nenhum() {
        let ausente = Entrada {
            estado: "ausente",
            contas: Vec::new(),
            cotas: Vec::new(),
        };
        let v = visao(&ausente, &fixada("claude", "conta-a"), AGORA);
        assert_eq!(v.estado, "ausente");
        assert!(v.agentes.is_empty());
    }

    #[test]
    fn fixar_so_aceita_agente_conhecido_e_conta_daquele_agente() {
        let e = entrada(vec![
            (conta("conta-a", Provedor::Claude), cota(30, 50)),
            (conta("conta-c", Provedor::Codex), cota(30, 50)),
        ]);
        let vazio = Fixadas::default();
        // Conta que existe neste agente: vale.
        let ok = pedir_fixacao(&e, &vazio, "claude", Some("conta-a")).unwrap();
        assert_eq!(ok.conta_de("claude"), Some("conta-a"));
        // Conta inexistente falha.
        assert!(pedir_fixacao(&e, &vazio, "claude", Some("conta-x")).is_err());
        // Conta de outro agente falha: não se fixa Codex no Claude.
        assert!(pedir_fixacao(&e, &vazio, "claude", Some("conta-c")).is_err());
        // Agente desconhecido falha.
        assert!(pedir_fixacao(&e, &vazio, "outro", Some("conta-a")).is_err());
        // Vazio ou nulo é automático, e tira a fixada anterior.
        let antes = fixada("claude", "conta-a");
        assert_eq!(
            pedir_fixacao(&e, &antes, "claude", None)
                .unwrap()
                .conta_de("claude"),
            None
        );
        assert_eq!(
            pedir_fixacao(&e, &antes, "claude", Some("  "))
                .unwrap()
                .conta_de("claude"),
            None
        );
    }

    #[test]
    fn resposta_so_leva_os_campos_previstos() {
        let e = claude_a_e_b(cota(30, 50), cota(80, 90));
        let v = visao(&e, &fixada("claude", "conta-a"), AGORA);
        let json = serde_json::to_value(&v).unwrap();
        let topo: Vec<&str> = json
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(topo.len(), 2, "estado e agentes: {topo:?}");
        let agente = json["agentes"][0].as_object().unwrap();
        let mut chaves: Vec<&str> = agente.keys().map(String::as_str).collect();
        chaves.sort_unstable();
        assert_eq!(chaves, ["agente", "contas", "escolha", "fixada"]);
    }
}
