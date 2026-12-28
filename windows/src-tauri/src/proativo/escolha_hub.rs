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
// Configuração do dono (`proativo_escolha_configurar`): por conta, se ela entra no pró-ativo, quais
// capacidades atende e se pode receber conteúdo privado. Sem configuração nada fica autorizado (padrão
// restritivo). Quem aplica isso é `com_config`, por cima da leitura do OpenUsage, antes de o núcleo escolher.
// Uma conta configurada que sumiu da leitura fica marcada na tela (`sumida`) e não é escolhida.
//
// As leituras (OpenUsage) rodam fora da thread da UI, como em `openusage_cotas`.

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use super::cotas_escolha::{self, Entrada};
use super::dose::{Clock, SystemClock};
use super::escolha::{
    conta_fixa_sem_capacidade, cota_fresca, disponivel_para, escolher_com_reservas_janela,
    escolher_conta_com_reserva, reserva_por_janela, restante_confirmado, saldo_confirmado,
    sem_alternativa, Conta, Cota, Escolha, Ledger, ParametrosReserva, Pedido, Perfil, Provedor,
    ReservaJanela, CAPACIDADES_CONHECIDAS, LIMITE_RENOVACAO_PROXIMA_MS, MOTIVO_CONFLITO,
    MOTIVO_MANUAL, MOTIVO_RENOVACAO, MOTIVO_USO_INTENSO, RESERVA_BASE_PADRAO, VALIDADE_COTA_MS,
};
use super::fixadas::{self, ConfigConta, Fixadas};
use super::reserva::{self, ConfigReserva, RESERVA_MAXIMA};
use crate::i18n::t;

/// Capacidade que o pedido de referência exige. Sem autorização do dono nenhuma conta a tem, então a
/// escolha diz o motivo verdadeiro: "sem conta autorizada com a capacidade texto".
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

/// Fator D13 que ajustou a reserva de uma janela.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FatorReservaVisao {
    pub motivo: String,
    pub delta: i32,
}

/// Reserva efetiva e fatores D13 calculados para uma janela confirmada.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReservaJanelaVisao {
    /// `cinco_horas` ou `semanal`.
    pub janela: &'static str,
    pub efetiva: u32,
    pub fatores: Vec<FatorReservaVisao>,
}

/// Uma conta com a cota e o que o dono autorizou. `livre` é o saldo confirmado (a janela mais apertada);
/// `None` é cota desconhecida. `sumida` marca a conta configurada que não aparece na leitura atual.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContaVisao {
    pub id: String,
    pub livre: Option<u32>,
    pub janelas: Vec<JanelaVisao>,
    pub reservas: Vec<ReservaJanelaVisao>,
    pub fixada: bool,
    /// Custo que o OpenUsage informa; `None` é custo desconhecido (a tela diz "custo desconhecido").
    pub custo: Option<u32>,
    /// O dono autorizou a conta no pró-ativo.
    pub autorizada: bool,
    /// Capacidades que a conta pode atender.
    pub capacidades: Vec<String>,
    /// O dono deixou a conta receber conteúdo privado.
    pub contexto_pessoal: bool,
    /// Conta com configuração que não aparece na leitura atual: guardada, não usada, não apagada.
    pub sumida: bool,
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
    pub escolha_automatica: EscolhaVisao,
}

/// A tela inteira. Sem `ok`, a lista de agentes vem vazia e o estado diz de onde faltou o dado.
/// `capacidades` são as que o dono pode autorizar (as que o núcleo conhece).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisaoEscolha {
    pub estado: &'static str,
    pub capacidades: Vec<&'static str>,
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

/// O pedido de configurar uma conta: o que o dono autoriza. Ausente = nada (padrão restritivo).
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PedidoConfigurar {
    pub agente: String,
    pub conta: String,
    #[serde(default)]
    pub autorizada: bool,
    #[serde(default)]
    pub capacidades: Vec<String>,
    #[serde(default)]
    pub contexto_pessoal: bool,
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

/// A conta com a configuração do dono aplicada. Sem configuração (ou com a de outro agente) a conta fica
/// fora: indisponível, sem capacidade e sem contexto pessoal. A leitura do OpenUsage não traz nada disso.
fn com_config(conta: &Conta, config: Option<&ConfigConta>) -> Conta {
    let mut nova = conta.clone();
    match config.filter(|c| c.agente == chave(conta.provedor)) {
        Some(c) => {
            nova.disponivel = c.autorizada;
            nova.capacidades = c
                .capacidades
                .iter()
                .filter(|k| CAPACIDADES_CONHECIDAS.contains(&k.as_str()))
                .cloned()
                .collect();
            nova.privacidade_ok = c.contexto_pessoal;
        }
        None => {
            nova.disponivel = false;
            nova.capacidades = Vec::new();
            nova.privacidade_ok = false;
        }
    }
    nova
}

fn traduzir_motivo_reserva(motivo: &str) -> String {
    match motivo {
        MOTIVO_USO_INTENSO => t("Heavy use: raises reserve"),
        MOTIVO_RENOVACAO => t("Upcoming reset: lowers reserve, quota refreshes soon"),
        MOTIVO_CONFLITO => t("Heavy use and upcoming reset: upcoming reset takes priority"),
        MOTIVO_MANUAL => t("Manual override replaces automatic factors"),
        outro => outro.to_string(),
    }
}

fn reservas_janela_visao(reservas: &[ReservaJanela]) -> Vec<ReservaJanelaVisao> {
    reservas
        .iter()
        .map(|rj| ReservaJanelaVisao {
            janela: rj.janela,
            efetiva: rj.reserva.total(),
            fatores: rj
                .reserva
                .fatores
                .iter()
                .map(|(motivo, delta)| FatorReservaVisao {
                    motivo: traduzir_motivo_reserva(motivo),
                    delta: *delta,
                })
                .collect(),
        })
        .collect()
}

/// A conta da tela: o que o núcleo viu dela (já com a configuração) e a cota dela.
fn conta_visao(
    conta: &Conta,
    cota: &Cota,
    reservas: &[ReservaJanela],
    agora_ms: i64,
) -> ContaVisao {
    ContaVisao {
        id: conta.id.clone(),
        livre: saldo_confirmado(cota, agora_ms, VALIDADE_COTA_MS),
        janelas: janelas_visao(cota, agora_ms),
        reservas: reservas_janela_visao(reservas),
        fixada: conta.fixada,
        custo: conta.custo,
        autorizada: conta.disponivel,
        capacidades: conta.capacidades.clone(),
        contexto_pessoal: conta.privacidade_ok,
        sumida: false,
    }
}

/// Conta configurada que não aparece na leitura atual: fica na tela marcada, sem cota e sem escolha.
fn conta_sumida(id: &str, config: &ConfigConta, fixada: Option<&str>) -> ContaVisao {
    ContaVisao {
        id: id.to_string(),
        livre: None,
        janelas: Vec::new(),
        reservas: Vec::new(),
        fixada: fixada == Some(id),
        custo: None,
        autorizada: config.autorizada,
        capacidades: config.capacidades.clone(),
        contexto_pessoal: config.contexto_pessoal,
        sumida: true,
    }
}

fn para_escolha_visao(escolha: Escolha) -> EscolhaVisao {
    let (conta, motivo) = match escolha {
        Escolha::Conta { id, motivo } => (Some(id), motivo),
        Escolha::Adiar(motivo) | Escolha::SemAlternativaLocal(motivo) => (None, motivo),
    };
    EscolhaVisao { conta, motivo }
}

/// Um agente: as contas dele com a cota, as reservas dinâmicas D13, a fixada e as escolhas (direta e automática).
fn agente_visao(
    agente: &str,
    entrada: &Entrada,
    prefs: &Fixadas,
    config_reserva: ConfigReserva,
    agora_ms: i64,
) -> AgenteVisao {
    let fixada = prefs.conta_de(agente);
    let contas: Vec<Conta> = entrada
        .contas
        .iter()
        .filter(|c| chave(c.provedor) == agente)
        .map(|c| {
            let mut nova = com_config(c, prefs.config_de(&c.id));
            nova.fixada = fixada == Some(nova.id.as_str());
            nova
        })
        .collect();
    let reservas_janela: Vec<(String, Vec<ReservaJanela>)> = contas
        .iter()
        .map(|c| {
            let cota = entrada
                .cotas
                .iter()
                .find(|(id, _)| *id == c.id)
                .map(|(_, cota)| cota.clone())
                .unwrap_or_default();
            (
                c.id.clone(),
                reserva_por_janela(
                    &cota,
                    config_reserva.base,
                    config_reserva.ajuste_manual,
                    agora_ms,
                    LIMITE_RENOVACAO_PROXIMA_MS,
                ),
            )
        })
        .collect();
    // Pedidos de referência, só para mostrar as escolhas (direto e automático): nada é reservado nem disparado.
    let pedido_direto = Pedido {
        id: format!("referencia-{agente}"),
        direto: true,
        prioridade: 1,
        custo: CUSTO_REFERENCIA,
        capacidade_exigida: CAPACIDADE_REFERENCIA.to_string(),
        contexto_pessoal: false,
        conta_fixa: fixada.map(str::to_string),
        permite_trocar_provedor: true,
    };
    let pedido_automatico = Pedido {
        id: format!("referencia-auto-{agente}"),
        direto: false,
        ..pedido_direto.clone()
    };
    let escolha = para_escolha_visao(escolher_com_reservas_janela(
        &pedido_direto,
        &contas,
        &entrada.cotas,
        &reservas_janela,
        &Ledger::default(),
        agora_ms,
    ));
    let escolha_automatica = para_escolha_visao(escolher_com_reservas_janela(
        &pedido_automatico,
        &contas,
        &entrada.cotas,
        &reservas_janela,
        &Ledger::default(),
        agora_ms,
    ));
    let mut contas_visao: Vec<ContaVisao> = contas
        .iter()
        .map(|c| {
            let cota = entrada
                .cotas
                .iter()
                .find(|(id, _)| *id == c.id)
                .map(|(_, cota)| cota.clone())
                .unwrap_or_default();
            let rj = reservas_janela
                .iter()
                .find(|(id, _)| *id == c.id)
                .map(|(_, v)| v.as_slice())
                .unwrap_or(&[]);
            conta_visao(c, &cota, rj, agora_ms)
        })
        .collect();
    // Configuração guardada de conta que sumiu da leitura: marcada, não apagada e não escolhida.
    for (id, config) in prefs.configuradas_do(agente) {
        let presente = entrada
            .contas
            .iter()
            .any(|c| c.id == id && chave(c.provedor) == agente);
        if !presente {
            contas_visao.push(conta_sumida(id, config, fixada));
        }
    }
    AgenteVisao {
        agente: agente.to_string(),
        fixada: fixada.map(str::to_string),
        contas: contas_visao,
        escolha,
        escolha_automatica,
    }
}

/// A tela a partir da leitura, da preferência e da configuração de reserva. Função pura.
pub fn visao_com_reserva(
    entrada: &Entrada,
    prefs: &Fixadas,
    config_reserva: ConfigReserva,
    agora_ms: i64,
) -> VisaoEscolha {
    let capacidades = CAPACIDADES_CONHECIDAS.to_vec();
    if entrada.estado != "ok" {
        return VisaoEscolha {
            estado: entrada.estado,
            capacidades,
            agentes: Vec::new(),
        };
    }
    let agentes = AGENTES
        .iter()
        .copied()
        .filter(|agente| {
            prefs.conta_de(agente).is_some()
                || !prefs.configuradas_do(agente).is_empty()
                || entrada.contas.iter().any(|c| chave(c.provedor) == *agente)
        })
        .map(|agente| agente_visao(agente, entrada, prefs, config_reserva, agora_ms))
        .collect();
    VisaoEscolha {
        estado: "ok",
        capacidades,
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

/// Confere o pedido de configurar uma conta e devolve as preferências novas (sem gravar). A conta precisa existir
/// naquele agente na leitura atual, e as capacidades precisam ser conhecidas pelo núcleo. Não muda a conta fixada.
pub fn pedir_configuracao(
    entrada: &Entrada,
    atual: &Fixadas,
    pedido: &PedidoConfigurar,
) -> Result<Fixadas, String> {
    let agente = pedido.agente.trim();
    if !AGENTES.contains(&agente) {
        return Err("Este agente não está na lista de contas.".into());
    }
    let conta = pedido.conta.trim();
    let existe = entrada
        .contas
        .iter()
        .any(|c| chave(c.provedor) == agente && c.id == conta);
    if conta.is_empty() || !existe {
        return Err(
            "Esta conta não aparece neste agente agora. Atualize a lista e escolha de novo.".into(),
        );
    }
    let mut capacidades: Vec<String> = Vec::new();
    for cap in &pedido.capacidades {
        let cap = cap.trim();
        if !CAPACIDADES_CONHECIDAS.contains(&cap) {
            return Err("Esta capacidade não é conhecida pelo Lumen.".into());
        }
        if !capacidades.iter().any(|c| c == cap) {
            capacidades.push(cap.to_string());
        }
    }
    Ok(atual.com_config(
        conta,
        ConfigConta {
            agente: agente.to_string(),
            autorizada: pedido.autorizada,
            capacidades,
            contexto_pessoal: pedido.contexto_pessoal,
        },
    ))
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
    Ok(visao_com_reserva(
        &entrada,
        &fixadas::fixadas_no_app(),
        reserva::config_no_app(),
        agora_ms(),
    ))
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
        Ok(visao_com_reserva(
            &entrada,
            &nova,
            reserva::config_no_app(),
            agora_ms(),
        ))
    })
    .await
    .map_err(|_| LEITURA_FALHOU.to_string())?
}

/// Configura o que o dono autoriza numa conta: entra no pró-ativo, capacidades e conteúdo privado. Devolve a
/// tela depois da mudança. Não dispara nada e não muda a conta fixada.
#[tauri::command]
pub async fn proativo_escolha_configurar(
    window: WebviewWindow,
    pedido: PedidoConfigurar,
) -> Result<VisaoEscolha, String> {
    crate::window_guard::only_hub(&window)?;
    tauri::async_runtime::spawn_blocking(move || -> Result<VisaoEscolha, String> {
        let entrada = cotas_escolha::cotas_para_escolha();
        let nova = fixadas::alterar_no_app(|atual| pedir_configuracao(&entrada, atual, &pedido))?;
        Ok(visao_com_reserva(
            &entrada,
            &nova,
            reserva::config_no_app(),
            agora_ms(),
        ))
    })
    .await
    .map_err(|_| LEITURA_FALHOU.to_string())?
}

// ── Sugestão de conta por provedor e reserva base (AP05d.3 / AP05d.4) ────────

/// Pedido de sugestão: o agente (`claude`, `codex`, `antigravity`, `grok`), o perfil (`curto` ou `longo`)
/// e se é pedido direto (`true`, padrão) ou execução automática (`false`).
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PedidoSugestao {
    pub provedor: String,
    pub perfil: String,
    #[serde(default)]
    pub direto: Option<bool>,
}

/// A conta recomendada e o motivo; `conta` nulo é "nenhuma". Só recomenda: nada dispara nem troca de conta.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SugestaoVisao {
    pub conta: Option<String>,
    pub motivo: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reserva_efetiva: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fatores: Option<Vec<FatorReservaVisao>>,
}

/// A reserva base que vale agora, o padrão do núcleo, o máximo aceito e o ajuste manual opcional (em % da janela).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReservaVisao {
    pub base: u32,
    pub padrao: u32,
    pub maxima: u32,
    pub ajuste_manual: Option<u32>,
}

/// Pedido de gravar a reserva base e o ajuste manual opcional. Fora de 0 a 100 é recusado.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PedidoReserva {
    pub base: i64,
    #[serde(default)]
    pub ajuste_manual: Option<i64>,
}

fn visao_reserva(config: ConfigReserva) -> ReservaVisao {
    ReservaVisao {
        base: config.base,
        padrao: RESERVA_BASE_PADRAO,
        maxima: RESERVA_MAXIMA,
        ajuste_manual: config.ajuste_manual,
    }
}

/// O provedor do núcleo para a chave do agente. `None` para agente que a tela não conhece.
fn provedor_de_chave(agente: &str) -> Option<Provedor> {
    match agente {
        "claude" => Some(Provedor::Claude),
        "codex" => Some(Provedor::Codex),
        "antigravity" => Some(Provedor::Antigravity),
        "grok" => Some(Provedor::Grok),
        _ => None,
    }
}

fn reserva_da_janela_sugestao(
    cota: &Cota,
    janela_alvo: &str,
    config_reserva: ConfigReserva,
    agora_ms: i64,
) -> Option<(u32, Vec<FatorReservaVisao>)> {
    let rj = reserva_por_janela(
        cota,
        config_reserva.base,
        config_reserva.ajuste_manual,
        agora_ms,
        LIMITE_RENOVACAO_PROXIMA_MS,
    );
    rj.into_iter().find(|r| r.janela == janela_alvo).map(|r| {
        let efetiva = r.reserva.total();
        let fatores = r
            .reserva
            .fatores
            .into_iter()
            .map(|(motivo, delta)| FatorReservaVisao {
                motivo: traduzir_motivo_reserva(&motivo),
                delta,
            })
            .collect();
        (efetiva, fatores)
    })
}

fn janela_bloqueante(
    cota: &Cota,
    config_reserva: ConfigReserva,
    direto: bool,
    agora_ms: i64,
) -> Option<(&'static str, u32, u32, i64)> {
    if !cota_fresca(cota, agora_ms, VALIDADE_COTA_MS) {
        return None;
    }
    let (Some(cinco), Some(semana)) = (cota.cinco_horas.as_ref(), cota.semanal.as_ref()) else {
        return None;
    };
    let (Some(r5), Some(rs)) = (
        restante_confirmado(cinco, agora_ms),
        restante_confirmado(semana, agora_ms),
    ) else {
        return None;
    };
    let rj = reserva_por_janela(
        cota,
        config_reserva.base,
        config_reserva.ajuste_manual,
        agora_ms,
        LIMITE_RENOVACAO_PROXIMA_MS,
    );
    let p5 = rj
        .iter()
        .find(|r| r.janela == "cinco_horas")
        .map(|r| r.reserva.total())
        .unwrap_or(0);
    let ps = rj
        .iter()
        .find(|r| r.janela == "semanal")
        .map(|r| r.reserva.total())
        .unwrap_or(0);
    let pode5 = disponivel_para(r5, 0, p5, direto);
    let podes = disponivel_para(rs, 0, ps, direto);
    let gap = if direto {
        0
    } else {
        p5.saturating_sub(r5).max(ps.saturating_sub(rs))
    };
    let janela = if pode5 <= podes {
        "cinco_horas"
    } else {
        "semanal"
    };
    Some((
        janela,
        gap,
        pode5.min(podes),
        cinco.renova_ms.min(semana.renova_ms),
    ))
}

/// Sugestão com reserva dinâmica D13 por janela e diferenciação pedido direto vs. execução automática.
/// No adiamento, devolve a reserva e os fatores da conta elegível mais próxima.
pub fn sugestao_visao_com_reserva(
    entrada: &Entrada,
    prefs: &Fixadas,
    provedor: Provedor,
    perfil: Perfil,
    config_reserva: ConfigReserva,
    direto: bool,
    agora_ms: i64,
) -> SugestaoVisao {
    if entrada.estado != "ok" {
        return SugestaoVisao {
            conta: None,
            motivo: t("No account reading now: nothing is chosen."),
            reserva_efetiva: None,
            fatores: None,
        };
    }
    let agente = chave(provedor);
    let mut contas: Vec<Conta> = entrada
        .contas
        .iter()
        .filter(|c| c.provedor == provedor)
        .map(|c| {
            let mut nova = com_config(c, prefs.config_de(&c.id));
            nova.fixada = prefs.conta_de(agente) == Some(nova.id.as_str());
            nova
        })
        .collect();
    if let Some(fixada_id) = prefs.conta_de(agente) {
        if !contas.iter().any(|c| c.id == fixada_id) {
            return SugestaoVisao {
                conta: None,
                motivo: t(
                    "The pinned account is not in the current reading: I do not switch accounts.",
                ),
                reserva_efetiva: None,
                fatores: None,
            };
        }
    }
    // A mesma exigência do cartão do agente: sem a capacidade marcada a conta não é sugerida.
    let atende = |c: &Conta| c.capacidades.iter().any(|x| x == CAPACIDADE_REFERENCIA);
    let sem_capacidade = |motivo: String| SugestaoVisao {
        conta: None,
        motivo,
        reserva_efetiva: None,
        fatores: None,
    };
    if let Some(fixada) = contas.iter().find(|c| c.fixada && c.disponivel) {
        if !atende(fixada) {
            return sem_capacidade(conta_fixa_sem_capacidade(&fixada.id, CAPACIDADE_REFERENCIA));
        }
    }
    if contas.iter().any(|c| c.disponivel) {
        contas.retain(|c| c.fixada || !c.disponivel || atende(c));
        if !contas.iter().any(|c| c.disponivel) {
            return sem_capacidade(sem_alternativa(CAPACIDADE_REFERENCIA));
        }
    }
    let params = ParametrosReserva {
        base: config_reserva.base,
        ajuste_manual: config_reserva.ajuste_manual,
        direto,
        agora_ms,
        limite_renovacao_ms: LIMITE_RENOVACAO_PROXIMA_MS,
    };
    let escolha = escolher_conta_com_reserva(provedor, perfil, &contas, &entrada.cotas, params);
    let janela_perfil = match perfil {
        Perfil::Curto => "cinco_horas",
        Perfil::Longo => "semanal",
    };
    let (reserva_efetiva, fatores) = if let Some(id) = escolha.conta.as_deref() {
        entrada
            .cotas
            .iter()
            .find(|(cid, _)| cid == id)
            .and_then(|(_, cota)| {
                reserva_da_janela_sugestao(cota, janela_perfil, config_reserva, agora_ms)
            })
            .map(|(ef, fs)| (Some(ef), Some(fs)))
            .unwrap_or((None, None))
    } else if let Some(fixada_id) = prefs.conta_de(agente) {
        entrada
            .cotas
            .iter()
            .find(|(cid, _)| cid == fixada_id)
            .and_then(|(_, cota)| {
                let janela_alvo = janela_bloqueante(cota, config_reserva, direto, agora_ms)
                    .map(|(j, _, _, _)| j)
                    .unwrap_or(janela_perfil);
                reserva_da_janela_sugestao(cota, janela_alvo, config_reserva, agora_ms)
            })
            .map(|(ef, fs)| (Some(ef), Some(fs)))
            .unwrap_or((None, None))
    } else {
        contas
            .iter()
            .filter(|c| c.disponivel && !c.custo_extra)
            .filter_map(|c| {
                let (_, cota) = entrada.cotas.iter().find(|(cid, _)| *cid == c.id)?;
                let (janela_alvo, gap, pode_min, renova_ms) =
                    janela_bloqueante(cota, config_reserva, direto, agora_ms)?;
                Some((
                    gap,
                    std::cmp::Reverse(pode_min),
                    renova_ms,
                    c.id.as_str(),
                    cota,
                    janela_alvo,
                ))
            })
            .min_by_key(|&(gap, pode_rev, renova_ms, id, _, _)| (gap, pode_rev, renova_ms, id))
            .and_then(|(_, _, _, _, cota, janela_alvo)| {
                reserva_da_janela_sugestao(cota, janela_alvo, config_reserva, agora_ms)
            })
            .map(|(ef, fs)| (Some(ef), Some(fs)))
            .unwrap_or((None, None))
    };
    SugestaoVisao {
        conta: escolha.conta,
        motivo: escolha.motivo,
        reserva_efetiva,
        fatores,
    }
}

/// A conta sugerida para o agente e o perfil, com o motivo. Lê o OpenUsage fora da UI, como `proativo_escolha`.
/// Só a janela do Hub. Não dispara, não reserva e não troca de conta.
#[tauri::command]
pub async fn proativo_conta_sugerida(
    window: WebviewWindow,
    pedido: PedidoSugestao,
) -> Result<SugestaoVisao, String> {
    crate::window_guard::only_hub(&window)?;
    let provedor = provedor_de_chave(pedido.provedor.trim())
        .ok_or_else(|| t("This agent is not on the account list."))?;
    let perfil =
        Perfil::de_nome(pedido.perfil.trim()).ok_or_else(|| t("This profile does not exist."))?;
    let direto = pedido.direto.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        let entrada = cotas_escolha::cotas_para_escolha();
        sugestao_visao_com_reserva(
            &entrada,
            &fixadas::fixadas_no_app(),
            provedor,
            perfil,
            reserva::config_no_app(),
            direto,
            agora_ms(),
        )
    })
    .await
    .map_err(|_| LEITURA_FALHOU.to_string())
}

/// A reserva base que vale agora. A ilha e o Hub leem; só o Hub grava.
#[tauri::command]
pub async fn proativo_reserva(window: WebviewWindow) -> Result<ReservaVisao, String> {
    crate::window_guard::only_any(&window, &[crate::island::WINDOW_LABEL, crate::HUB_LABEL])?;
    Ok(visao_reserva(reserva::config_no_app()))
}

/// Grava a reserva base (0 a 100) e ajuste manual opcional. Só a janela do Hub.
#[tauri::command]
pub async fn proativo_reserva_definir(
    window: WebviewWindow,
    pedido: PedidoReserva,
) -> Result<ReservaVisao, String> {
    crate::window_guard::only_hub(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        reserva::definir_config_no_app(pedido.base, pedido.ajuste_manual).map(visao_reserva)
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

    /// Conta como o adaptador a entrega: sem capacidade, sem contexto pessoal, sem autorização.
    fn conta(id: &str, provedor: Provedor) -> Conta {
        Conta {
            id: id.to_string(),
            provedor,
            modelo: String::new(),
            capacidades: Vec::new(),
            privacidade_ok: false,
            disponivel: true,
            fixada: false,
            custo_extra: false,
            custo: None,
        }
    }

    fn visao(entrada: &Entrada, prefs: &Fixadas, agora_ms: i64) -> VisaoEscolha {
        visao_com_reserva(entrada, prefs, ConfigReserva::default(), agora_ms)
    }

    fn janela(restante: u32, renova_em_min: i64) -> Option<Janela> {
        Some(Janela {
            restante,
            total: 100,
            renova_ms: AGORA + renova_em_min * MIN,
            renova_estimada: false,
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

    /// A configuração que o dono dá a uma conta que entra no pró-ativo com `texto`.
    fn autorizada(agente: &str) -> ConfigConta {
        ConfigConta {
            agente: agente.to_string(),
            autorizada: true,
            capacidades: vec!["texto".to_string()],
            contexto_pessoal: false,
        }
    }

    /// Preferências com todas as contas da leitura autorizadas em `texto`, sobre `base`.
    fn liberadas(e: &Entrada, base: Fixadas) -> Fixadas {
        e.contas.iter().fold(base, |acc, c| {
            acc.com_config(&c.id, autorizada(chave(c.provedor)))
        })
    }

    fn fixada(agente: &str, conta_id: &str) -> Fixadas {
        Fixadas::default().com(agente, Some(conta_id))
    }

    fn pedido_config(
        agente: &str,
        conta_id: &str,
        autorizada: bool,
        capacidades: &[&str],
        privado: bool,
    ) -> PedidoConfigurar {
        PedidoConfigurar {
            agente: agente.to_string(),
            conta: conta_id.to_string(),
            autorizada,
            capacidades: capacidades.iter().map(|c| c.to_string()).collect(),
            contexto_pessoal: privado,
        }
    }

    fn pedido_privado() -> Pedido {
        Pedido {
            id: "privado".to_string(),
            direto: true,
            prioridade: 1,
            custo: CUSTO_REFERENCIA,
            capacidade_exigida: CAPACIDADE_REFERENCIA.to_string(),
            contexto_pessoal: true,
            conta_fixa: None,
            permite_trocar_provedor: true,
        }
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
        let v = visao(&e, &liberadas(&e, Fixadas::default()), AGORA);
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
        let v = visao(&e, &liberadas(&e, fixada("claude", "conta-a")), AGORA);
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
        let v = visao(&e, &liberadas(&e, fixada("claude", "conta-a")), AGORA);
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
        let v = visao(&e, &liberadas(&e, fixada("claude", "conta-x")), AGORA);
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
                renova_estimada: false,
                fonte: FonteCota::Desconhecida,
            }),
            ..cota(90, 0)
        };
        let e = claude_a_e_b(velha, meio);
        let v = visao(&e, &liberadas(&e, Fixadas::default()), AGORA);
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
    fn padrao_nada_autorizado_e_a_escolha_diz_o_motivo_verdadeiro() {
        // Sem configuração do dono, nenhuma conta é usada: a tela mostra o motivo, sem disparar nada.
        let e = claude_a_e_b(cota(80, 90), cota(80, 90));
        let v = visao(&e, &Fixadas::default(), AGORA);
        let claude = do_agente(&v, "claude");
        assert_eq!(claude.escolha.conta, None);
        assert!(
            claude
                .escolha
                .motivo
                .contains("sem conta autorizada com a capacidade texto"),
            "{}",
            claude.escolha.motivo
        );
        for c in &claude.contas {
            assert!(!c.autorizada && !c.contexto_pessoal && c.capacidades.is_empty());
        }
        assert_eq!(v.capacidades, vec!["texto"]);
    }

    #[test]
    fn autorizada_sem_capacidade_nao_escolhe() {
        let e = claude_a_e_b(cota(80, 90), cota(80, 90));
        let sem_cap = ConfigConta {
            capacidades: Vec::new(),
            ..autorizada("claude")
        };
        let prefs = Fixadas::default().com_config("conta-a", sem_cap);
        let v = visao(&e, &prefs, AGORA);
        let claude = do_agente(&v, "claude");
        assert_eq!(claude.escolha.conta, None);
        assert!(
            claude.escolha.motivo.contains("capacidade texto"),
            "{}",
            claude.escolha.motivo
        );
    }

    #[test]
    fn autorizar_texto_faz_o_nucleo_escolher() {
        let e = claude_a_e_b(cota(80, 90), cota(60, 70));
        let antes = visao(&e, &Fixadas::default(), AGORA);
        assert_eq!(do_agente(&antes, "claude").escolha.conta, None);

        let depois = visao(&e, &liberadas(&e, Fixadas::default()), AGORA);
        let claude = do_agente(&depois, "claude");
        assert!(claude.escolha.conta.is_some(), "{}", claude.escolha.motivo);
        let a = claude.contas.iter().find(|c| c.id == "conta-a").unwrap();
        assert!(a.autorizada);
        assert_eq!(a.capacidades, vec!["texto".to_string()]);
    }

    #[test]
    fn contexto_pessoal_negado_bloqueia_pedido_privado() {
        let e = entrada(vec![(conta("conta-a", Provedor::Claude), cota(80, 90))]);
        // Autorizada em texto, mas sem permissão para conteúdo privado.
        let sem = Fixadas::default().com_config("conta-a", autorizada("claude"));
        let contas_sem = vec![com_config(&e.contas[0], sem.config_de("conta-a"))];
        let negado = escolher_com_reservas_janela(
            &pedido_privado(),
            &contas_sem,
            &e.cotas,
            &[],
            &Ledger::default(),
            AGORA,
        );
        assert!(
            matches!(negado, Escolha::SemAlternativaLocal(_)),
            "{negado:?}"
        );

        // Com a permissão, o mesmo pedido privado escolhe a conta.
        let com = ConfigConta {
            contexto_pessoal: true,
            ..autorizada("claude")
        };
        let prefs = Fixadas::default().com_config("conta-a", com);
        let contas_com = vec![com_config(&e.contas[0], prefs.config_de("conta-a"))];
        let liberado = escolher_com_reservas_janela(
            &pedido_privado(),
            &contas_com,
            &e.cotas,
            &[],
            &Ledger::default(),
            AGORA,
        );
        assert!(matches!(liberado, Escolha::Conta { .. }), "{liberado:?}");
    }

    #[test]
    fn conta_configurada_que_sumiu_fica_marcada_e_nao_e_escolhida() {
        let e = entrada(vec![(conta("conta-a", Provedor::Claude), cota(80, 90))]);
        // conta-x tem configuração, mas não aparece na leitura atual.
        let prefs = Fixadas::default().com_config("conta-x", autorizada("claude"));
        let v = visao(&e, &prefs, AGORA);
        let claude = do_agente(&v, "claude");
        assert_eq!(claude.escolha.conta, None, "conta-x não é escolhida");
        let sumida = claude
            .contas
            .iter()
            .find(|c| c.id == "conta-x")
            .expect("a configuração da conta que sumiu continua na tela");
        assert!(sumida.sumida);
        assert!(sumida.autorizada);
        assert_eq!(sumida.livre, None);
        assert!(sumida.janelas.is_empty());
        assert!(claude.contas.iter().any(|c| c.id == "conta-a" && !c.sumida));

        // Com outra conta autorizada e com margem, a escolha vai para ela, nunca para a sumida.
        let prefs2 = liberadas(&e, Fixadas::default()).com_config("conta-x", autorizada("claude"));
        let v2 = visao(&e, &prefs2, AGORA);
        assert_eq!(
            do_agente(&v2, "claude").escolha.conta.as_deref(),
            Some("conta-a")
        );
    }

    #[test]
    fn custo_desconhecido_aparece_como_desconhecido_na_tela() {
        let e = claude_a_e_b(cota(80, 90), cota(80, 90));
        let v = visao(&e, &liberadas(&e, Fixadas::default()), AGORA);
        let claude = do_agente(&v, "claude");
        assert!(claude.contas.iter().all(|c| c.custo.is_none()));
    }

    #[test]
    fn pedido_de_configurar_so_aceita_conta_do_agente_e_capacidade_conhecida() {
        let e = entrada(vec![
            (conta("conta-a", Provedor::Claude), cota(30, 50)),
            (conta("conta-c", Provedor::Codex), cota(30, 50)),
        ]);
        let vazio = Fixadas::default();
        let ok = pedir_configuracao(
            &e,
            &vazio,
            &pedido_config("claude", "conta-a", true, &["texto"], false),
        )
        .unwrap();
        assert_eq!(ok.config_de("conta-a"), Some(&autorizada("claude")));
        // Conta de outro agente, conta inexistente, agente desconhecido e capacidade inventada falham.
        assert!(pedir_configuracao(
            &e,
            &vazio,
            &pedido_config("claude", "conta-c", true, &["texto"], false)
        )
        .is_err());
        assert!(pedir_configuracao(
            &e,
            &vazio,
            &pedido_config("claude", "conta-x", true, &["texto"], false)
        )
        .is_err());
        assert!(pedir_configuracao(
            &e,
            &vazio,
            &pedido_config("outro", "conta-a", true, &["texto"], false)
        )
        .is_err());
        assert!(pedir_configuracao(
            &e,
            &vazio,
            &pedido_config("claude", "conta-a", true, &["invento"], false)
        )
        .is_err());
        // Capacidade repetida não duplica.
        let dup = pedir_configuracao(
            &e,
            &vazio,
            &pedido_config("claude", "conta-a", true, &["texto", "texto"], false),
        )
        .unwrap();
        assert_eq!(
            dup.config_de("conta-a").unwrap().capacidades,
            vec!["texto".to_string()]
        );
        // Desligar não apaga a configuração: fica guardada e sem uso.
        let desligada = pedir_configuracao(
            &e,
            &ok,
            &pedido_config("claude", "conta-a", false, &["texto"], false),
        )
        .unwrap();
        assert!(!desligada.config_de("conta-a").unwrap().autorizada);
        // Mexer na configuração não muda a conta fixada.
        let fixa = ok.com("claude", Some("conta-a"));
        let depois = pedir_configuracao(
            &e,
            &fixa,
            &pedido_config("claude", "conta-a", false, &[], false),
        )
        .unwrap();
        assert_eq!(depois.conta_de("claude"), Some("conta-a"));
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
        let v = visao(&e, &liberadas(&e, fixada("claude", "conta-a")), AGORA);
        let json = serde_json::to_value(&v).unwrap();
        let topo: Vec<&str> = json
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        let mut topo_ordenado = topo.clone();
        topo_ordenado.sort_unstable();
        assert_eq!(topo_ordenado, ["agentes", "capacidades", "estado"]);
        let agente = json["agentes"][0].as_object().unwrap();
        let mut chaves: Vec<&str> = agente.keys().map(String::as_str).collect();
        chaves.sort_unstable();
        assert_eq!(
            chaves,
            ["agente", "contas", "escolha", "escolhaAutomatica", "fixada"]
        );
        let conta = json["agentes"][0]["contas"][0].as_object().unwrap();
        let mut campos: Vec<&str> = conta.keys().map(String::as_str).collect();
        campos.sort_unstable();
        assert_eq!(
            campos,
            [
                "autorizada",
                "capacidades",
                "contextoPessoal",
                "custo",
                "fixada",
                "id",
                "janelas",
                "livre",
                "reservas",
                "sumida"
            ]
        );
    }

    fn pt() {
        crate::i18n::set_for_test("pt-BR");
    }

    #[test]
    fn sugestao_sem_leitura_nao_escolhe_nada() {
        pt();
        let sem_leitura = Entrada {
            estado: "indisponivel",
            contas: Vec::new(),
            cotas: Vec::new(),
        };
        let s = sugestao_visao_com_reserva(
            &sem_leitura,
            &Fixadas::default(),
            Provedor::Claude,
            Perfil::Curto,
            ConfigReserva::default(),
            true,
            AGORA,
        );
        assert_eq!(s.conta, None);
        assert!(s.motivo.contains("nada é escolhido"), "{}", s.motivo);
    }

    #[test]
    fn sugestao_so_escolhe_conta_autorizada_mesmo_com_mais_folga_fora() {
        pt();
        let e = claude_a_e_b(cota(40, 60), cota(90, 90));
        let prefs = Fixadas::default().com_config("conta-a", autorizada("claude"));
        let s = sugestao_visao_com_reserva(
            &e,
            &prefs,
            Provedor::Claude,
            Perfil::Curto,
            ConfigReserva::default(),
            false,
            AGORA,
        );
        assert_eq!(s.conta.as_deref(), Some("conta-a"), "{}", s.motivo);
        assert!(
            s.motivo.starts_with("Mais saldo acima da reserva"),
            "{}",
            s.motivo
        );
    }

    #[test]
    fn sugestao_exige_a_capacidade_como_o_cartao_do_agente() {
        pt();
        let e = claude_a_e_b(cota(80, 90), cota(80, 90));
        let sem_cap = ConfigConta {
            capacidades: Vec::new(),
            ..autorizada("claude")
        };
        for (base, trecho) in [
            (Fixadas::default(), "sem conta autorizada com a capacidade"),
            (fixada("claude", "conta-a"), "não tem a capacidade"),
        ] {
            let prefs = base.com_config("conta-a", sem_cap.clone());
            let s = sugestao_visao_com_reserva(
                &e,
                &prefs,
                Provedor::Claude,
                Perfil::Curto,
                ConfigReserva::default(),
                false,
                AGORA,
            );
            assert_eq!(s.conta, None);
            assert!(s.motivo.contains(trecho), "{}", s.motivo);
        }
    }

    #[test]
    fn sugestao_sem_nenhuma_autorizada_devolve_nenhuma_com_motivo() {
        pt();
        let e = claude_a_e_b(cota(90, 90), cota(90, 90));
        let s = sugestao_visao_com_reserva(
            &e,
            &Fixadas::default(),
            Provedor::Claude,
            Perfil::Longo,
            ConfigReserva::default(),
            true,
            AGORA,
        );
        assert_eq!(s.conta, None);
        assert!(
            s.motivo.starts_with("Nenhuma conta autorizada para Claude"),
            "{}",
            s.motivo
        );
    }

    #[test]
    fn sugestao_fixada_que_sumiu_nao_e_trocada_em_silencio() {
        pt();
        let e = claude_a_e_b(cota(90, 90), cota(90, 90));
        let prefs = liberadas(&e, fixada("claude", "conta-z"));
        let s = sugestao_visao_com_reserva(
            &e,
            &prefs,
            Provedor::Claude,
            Perfil::Curto,
            ConfigReserva::default(),
            true,
            AGORA,
        );
        assert_eq!(s.conta, None, "{s:?}");
        assert!(
            s.motivo.contains("não aparece na leitura atual"),
            "{}",
            s.motivo
        );
    }

    #[test]
    fn provedor_e_perfil_so_aceitam_os_nomes_conhecidos() {
        assert_eq!(provedor_de_chave("claude"), Some(Provedor::Claude));
        assert_eq!(provedor_de_chave("grok"), Some(Provedor::Grok));
        for ruim in ["Claude", "gemini", ""] {
            assert_eq!(provedor_de_chave(ruim), None, "{ruim:?}");
        }
        assert_eq!(Perfil::de_nome("curto"), Some(Perfil::Curto));
        assert_eq!(Perfil::de_nome("longo"), Some(Perfil::Longo));
        assert_eq!(Perfil::de_nome("tudo"), None);
    }

    #[test]
    fn reserva_visao_leva_o_padrao_e_o_maximo_e_recusa_fora_da_faixa() {
        assert_eq!(
            visao_reserva(ConfigReserva {
                base: 10,
                ajuste_manual: None,
            }),
            ReservaVisao {
                base: 10,
                padrao: RESERVA_BASE_PADRAO,
                maxima: 100,
                ajuste_manual: None,
            }
        );
        pt();
        assert!(reserva::definir_config_no_app(101, None).is_err());
        assert!(reserva::definir_config_no_app(-1, None).is_err());
        assert!(reserva::definir_config_no_app(10, Some(101)).is_err());
    }

    #[test]
    fn visao_preenche_reservas_d13_e_diferencia_escolha_direta_e_automatica() {
        pt();
        let a = Cota {
            cinco_horas: janela(12, 15), // uso intenso + renovação próxima => prevalece renovação (base 10 -> 5)
            semanal: janela(20, 7 * 24 * 60), // uso intenso => base 10 -> 15
            atualizada_ms: AGORA,
        };
        let b = Cota {
            cinco_horas: janela(12, 120), // uso intenso sem renovação => 15 (12 <= 15 => bloqueia automação)
            semanal: janela(80, 7 * 24 * 60),
            atualizada_ms: AGORA,
        };
        let e = claude_a_e_b(a, b.clone());
        let cfg = ConfigReserva {
            base: 10,
            ajuste_manual: None,
        };
        let v = visao_com_reserva(&e, &liberadas(&e, Fixadas::default()), cfg, AGORA);
        let claude = do_agente(&v, "claude");

        let ca = claude.contas.iter().find(|c| c.id == "conta-a").unwrap();
        assert_eq!(ca.reservas.len(), 2);
        assert_eq!(ca.reservas[0].janela, "cinco_horas");
        assert_eq!(ca.reservas[0].efetiva, 5);
        assert!(ca.reservas[0]
            .fatores
            .iter()
            .any(|f| f.motivo == crate::proativo::escolha::MOTIVO_RENOVACAO));
        assert!(ca.reservas[0]
            .fatores
            .iter()
            .any(|f| f.motivo == crate::proativo::escolha::MOTIVO_CONFLITO));
        assert_eq!(ca.reservas[1].janela, "semanal");
        assert_eq!(ca.reservas[1].efetiva, 15);
        assert!(ca.reservas[1]
            .fatores
            .iter()
            .any(|f| f.motivo == crate::proativo::escolha::MOTIVO_USO_INTENSO));

        // Pedido direto encontra conta-a (renova primeiro e margem 12 >= 1).
        assert_eq!(claude.escolha.conta.as_deref(), Some("conta-a"));
        // Execução automática: conta-a tem 5 livre na semanal (20-15) >= 1, então passa;
        // conta-b tem 0 livre na 5h (12-15) e fica descartada pela parcela protegida.
        assert_eq!(claude.escolha_automatica.conta.as_deref(), Some("conta-a"));
        assert!(
            claude.escolha_automatica.motivo.contains("conta-b"),
            "{}",
            claude.escolha_automatica.motivo
        );

        // Agora com semanal = 14 em conta-a (14 < 15 => automação bloqueada nas duas contas, direto passa).
        let a_apertada = Cota {
            semanal: janela(14, 7 * 24 * 60),
            ..cota(12, 14)
        };
        let e2 = claude_a_e_b(a_apertada, b);
        let v2 = visao_com_reserva(&e2, &liberadas(&e2, Fixadas::default()), cfg, AGORA);
        let claude2 = do_agente(&v2, "claude");
        assert!(claude2.escolha.conta.is_some());
        assert_eq!(claude2.escolha_automatica.conta, None);
        assert!(
            claude2.escolha_automatica.motivo.contains("protegida"),
            "{}",
            claude2.escolha_automatica.motivo
        );
    }

    #[test]
    fn visao_nao_inventa_reserva_para_janela_desconhecida() {
        let meio = Cota {
            semanal: Some(Janela {
                restante: 50,
                total: 100,
                renova_ms: AGORA + 60 * MIN,
                renova_estimada: false,
                fonte: FonteCota::Desconhecida,
            }),
            ..cota(80, 50)
        };
        let e = entrada(vec![(conta("conta-a", Provedor::Claude), meio)]);
        let v = visao(&e, &liberadas(&e, Fixadas::default()), AGORA);
        let ca = &do_agente(&v, "claude").contas[0];
        assert_eq!(ca.reservas.len(), 1);
        assert_eq!(ca.reservas[0].janela, "cinco_horas");
    }

    #[test]
    fn sugestao_com_direto_false_respeita_reserva_dinamica_e_expoe_fatores() {
        pt();
        let a = Cota {
            cinco_horas: janela(12, 120), // uso intenso => reserva 15 (12 <= 15 => bloqueia automação)
            semanal: janela(80, 7 * 24 * 60),
            atualizada_ms: AGORA,
        };
        let e = entrada(vec![(conta("conta-a", Provedor::Claude), a)]);
        let prefs = liberadas(&e, Fixadas::default());
        let cfg = ConfigReserva {
            base: 10,
            ajuste_manual: None,
        };

        let direto = sugestao_visao_com_reserva(
            &e,
            &prefs,
            Provedor::Claude,
            Perfil::Curto,
            cfg,
            true,
            AGORA,
        );
        assert_eq!(direto.conta.as_deref(), Some("conta-a"));
        assert_eq!(direto.reserva_efetiva, Some(15));
        assert!(
            direto
                .motivo
                .contains("pedido direto pode usar a parcela reservada de 15%"),
            "{}",
            direto.motivo
        );
        assert!(direto.fatores.as_ref().is_some_and(|fs| !fs.is_empty()));

        let auto = sugestao_visao_com_reserva(
            &e,
            &prefs,
            Provedor::Claude,
            Perfil::Curto,
            cfg,
            false,
            AGORA,
        );
        assert_eq!(auto.conta, None);
        assert_eq!(auto.reserva_efetiva, Some(15));
        assert!(auto.fatores.as_ref().is_some_and(|fs| !fs.is_empty()));
        assert!(auto.motivo.contains("reserva de 15"), "{}", auto.motivo);
        assert!(
            !auto.motivo.contains("reserva de 10"),
            "não deve repetir a reserva base quando cada conta já informa a sua: {}",
            auto.motivo
        );

        // Com duas contas adiadas, devolve reserva e fatores da janela bloqueante da mais próxima.
        let perto = Cota {
            cinco_horas: janela(80, 120),
            semanal: janela(12, 7 * 24 * 60),
            atualizada_ms: AGORA,
        };
        let longe = Cota {
            cinco_horas: janela(50, 120),
            semanal: janela(4, 7 * 24 * 60),
            atualizada_ms: AGORA,
        };
        let e2 = claude_a_e_b(longe, perto);
        let auto2 = sugestao_visao_com_reserva(
            &e2,
            &liberadas(&e2, Fixadas::default()),
            Provedor::Claude,
            Perfil::Curto,
            cfg,
            false,
            AGORA,
        );
        assert_eq!(auto2.conta, None);
        assert_eq!(auto2.reserva_efetiva, Some(15));
        assert!(auto2.fatores.as_ref().is_some_and(|fs| fs
            .iter()
            .any(|f| f.motivo == crate::proativo::escolha::MOTIVO_USO_INTENSO)));
        assert!(!auto2.motivo.contains("reserva de 10"), "{}", auto2.motivo);

        // PedidoReserva e PedidoSugestao continuam retrocompatíveis sem os campos opcionais.
        let pr: PedidoReserva = serde_json::from_str(r#"{"base":20}"#).unwrap();
        assert_eq!(pr.ajuste_manual, None);
        let ps: PedidoSugestao =
            serde_json::from_str(r#"{"provedor":"claude","perfil":"curto"}"#).unwrap();
        assert_eq!(ps.direto, None);
    }

    #[test]
    fn fatores_de_reserva_sao_localizados_em_ingles_e_pt_br() {
        let a = Cota {
            cinco_horas: janela(12, 15),
            semanal: janela(20, 7 * 24 * 60),
            atualizada_ms: AGORA,
        };
        let e = entrada(vec![(conta("conta-a", Provedor::Claude), a)]);
        let prefs = liberadas(&e, Fixadas::default());
        let cfg_auto = ConfigReserva {
            base: 10,
            ajuste_manual: None,
        };
        let cfg_manual = ConfigReserva {
            base: 10,
            ajuste_manual: Some(25),
        };

        crate::i18n::set_for_test("en");
        let v_en = visao_com_reserva(&e, &prefs, cfg_auto, AGORA);
        let ca_en = &do_agente(&v_en, "claude").contas[0];
        assert!(ca_en.reservas[0]
            .fatores
            .iter()
            .any(|f| f.motivo == "Upcoming reset: lowers reserve, quota refreshes soon"));
        assert!(ca_en.reservas[0]
            .fatores
            .iter()
            .any(|f| f.motivo == "Heavy use and upcoming reset: upcoming reset takes priority"));
        assert!(ca_en.reservas[1]
            .fatores
            .iter()
            .any(|f| f.motivo == "Heavy use: raises reserve"));

        let s_en = sugestao_visao_com_reserva(
            &e,
            &prefs,
            Provedor::Claude,
            Perfil::Longo,
            cfg_auto,
            true,
            AGORA,
        );
        assert!(s_en
            .fatores
            .as_ref()
            .is_some_and(|fs| fs.iter().any(|f| f.motivo == "Heavy use: raises reserve")));

        let s_manual_en = sugestao_visao_com_reserva(
            &e,
            &prefs,
            Provedor::Claude,
            Perfil::Longo,
            cfg_manual,
            true,
            AGORA,
        );
        assert!(s_manual_en.fatores.as_ref().is_some_and(|fs| {
            fs.iter()
                .any(|f| f.motivo == "Manual override replaces automatic factors")
        }));

        pt();
        let v_pt = visao_com_reserva(&e, &prefs, cfg_manual, AGORA);
        let ca_pt = &do_agente(&v_pt, "claude").contas[0];
        assert!(ca_pt.reservas[0]
            .fatores
            .iter()
            .any(|f| f.motivo == crate::proativo::escolha::MOTIVO_MANUAL));
    }
}
