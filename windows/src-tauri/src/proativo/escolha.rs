//! AP05d: escolha de agente, cota e reserva (núcleo puro).
//!
//! Sem E/S, sem rede e sem relógio real: o tempo entra por `agora_ms`. Não lê cota real, não troca
//! conta e não desenha painel. Decide e explica; quem chama é que dispara e grava.

use crate::i18n::{t, tf};

/// Validade de uma leitura de cota (15 min). Leitura mais velha nunca vira saldo confirmado.
pub const VALIDADE_COTA_MS: i64 = 15 * 60_000;

/// Política da reserva dinâmica (D13). Uso intenso sobe a parcela protegida; renovação próxima a
/// reduz. Quando as duas coisas ocorrem, prevalece a renovação: o saldo volta logo e segurar a
/// parcela não ajuda. O resultado sempre sai com o motivo.
pub const MOTIVO_USO_INTENSO: &str = "uso intenso: sobe a reserva";
pub const MOTIVO_RENOVACAO: &str = "renovação próxima: libera a parcela, o saldo volta logo";
pub const MOTIVO_CONFLITO: &str = "uso intenso e renovação próxima: prevalece a renovação";
pub const MOTIVO_MANUAL: &str = "ajuste manual prevalece sobre os fatores automáticos";

/// Capacidades que o núcleo conhece. Hoje só `texto`, que é a do pedido de referência. Para o dono
/// autorizar outra, acrescente-a aqui: o núcleo casa a capacidade pelo texto exato.
pub const CAPACIDADES_CONHECIDAS: &[&str] = &["texto"];

// ── Tipos ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Provedor {
    Claude,
    Codex,
    Antigravity,
    Grok,
}

impl Provedor {
    pub fn nome(self) -> &'static str {
        match self {
            Provedor::Claude => "Claude",
            Provedor::Codex => "Codex",
            Provedor::Antigravity => "Antigravity",
            Provedor::Grok => "Grok",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Conta {
    pub id: String,
    pub provedor: Provedor,
    pub modelo: String,
    pub capacidades: Vec<String>,
    /// O dono confirmou que esta conta aceita contexto pessoal.
    pub privacidade_ok: bool,
    pub disponivel: bool,
    /// Preferência fixa do dono: não muda em silêncio.
    pub fixada: bool,
    /// Cobrança adicional não autorizada: esta conta nunca é usada.
    pub custo_extra: bool,
    /// Custo que o OpenUsage informa, na mesma escala do pedido. `None` é custo desconhecido: o núcleo
    /// trata como o mais caro, então uma conta de custo conhecido sai na frente dela.
    pub custo: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FonteCota {
    /// Lida do próprio provedor e ainda dentro da validade.
    Confirmada,
    /// Projeção local. Pode aparecer rotulada; nunca vira saldo confirmado.
    #[cfg(test)]
    Estimada,
    Desconhecida,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Janela {
    pub restante: u32,
    pub total: u32,
    /// Instante em que a janela renova (ms desde a época).
    pub renova_ms: i64,
    /// `true` quando `renova_ms` foi estimado (ex.: leitura + 5 h), não lido do provedor.
    pub renova_estimada: bool,
    pub fonte: FonteCota,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Cota {
    pub cinco_horas: Option<Janela>,
    pub semanal: Option<Janela>,
    pub atualizada_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pedido {
    pub id: String,
    /// `true` quando o próprio dono pediu. `false` é automação, que não pode gastar a parcela protegida.
    pub direto: bool,
    /// Só explica o adiamento. Não concede acesso.
    pub prioridade: u8,
    /// Custo na mesma escala de `Janela::restante`.
    pub custo: u32,
    pub capacidade_exigida: String,
    pub contexto_pessoal: bool,
    pub conta_fixa: Option<String>,
    pub permite_trocar_provedor: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reserva {
    pub base: u32,
    /// Ajustes à base, cada um com o motivo. Total = base + soma dos ajustes, nunca abaixo de zero.
    pub fatores: Vec<(String, i32)>,
}

impl Reserva {
    pub fn total(&self) -> u32 {
        let soma =
            i64::from(self.base) + self.fatores.iter().map(|(_, v)| i64::from(*v)).sum::<i64>();
        u32::try_from(soma.clamp(0, 100)).unwrap_or(0)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Escolha {
    Conta { id: String, motivo: String },
    Adiar(String),
    SemAlternativaLocal(String),
}

// ── Cota ──────────────────────────────────────────────────────────────────────

/// Margem de uma conta: a janela mais apertada decide.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Margem {
    restante: u32,
    janela: &'static str,
    renova_ms: i64,
}

/// Restante só vale se a janela foi lida como confirmada e ainda não renovou depois da leitura.
pub(crate) fn restante_confirmado(j: &Janela, agora_ms: i64) -> Option<u32> {
    (j.fonte == FonteCota::Confirmada && j.renova_ms > agora_ms).then_some(j.restante)
}

/// A leitura da cota ainda vale: não é do futuro e tem no máximo `validade_ms`.
pub(crate) fn cota_fresca(cota: &Cota, agora_ms: i64, validade_ms: i64) -> bool {
    agora_ms >= cota.atualizada_ms && agora_ms.saturating_sub(cota.atualizada_ms) <= validade_ms
}

fn margem_da_cota(cota: &Cota, agora_ms: i64, validade_ms: i64) -> Result<Margem, String> {
    if !cota_fresca(cota, agora_ms, validade_ms) {
        return Err("cota desatualizada: não vira saldo confirmado".to_string());
    }
    let (Some(cinco), Some(semana)) = (cota.cinco_horas.as_ref(), cota.semanal.as_ref()) else {
        return Err("falta a leitura de uma das janelas: não vira saldo confirmado".to_string());
    };
    let (Some(r5), Some(rs)) = (
        restante_confirmado(cinco, agora_ms),
        restante_confirmado(semana, agora_ms),
    ) else {
        return Err(
            "cota estimada, desconhecida ou já renovada: não vira saldo confirmado".to_string(),
        );
    };
    let (restante, janela) = if r5 <= rs {
        (r5, "5 h")
    } else {
        (rs, "semana")
    };
    Ok(Margem {
        restante,
        janela,
        renova_ms: cinco.renova_ms.min(semana.renova_ms),
    })
}

/// Saldo que pode ser afirmado como confirmado: o menor restante entre as duas janelas.
/// Cota desconhecida, estimada, desatualizada ou sem uma das janelas devolve `None`.
pub fn saldo_confirmado(cota: &Cota, agora_ms: i64, validade_ms: i64) -> Option<u32> {
    margem_da_cota(cota, agora_ms, validade_ms)
        .ok()
        .map(|m| m.restante)
}

/// Rótulos para o painel: consumo observado, estimado ou desconhecido, por janela.
#[cfg(test)]
pub fn rotulo_consumo(cota: &Cota) -> Vec<String> {
    [
        ("5 h", cota.cinco_horas.as_ref()),
        ("semana", cota.semanal.as_ref()),
    ]
    .into_iter()
    .map(|(nome, janela)| match janela {
        None => format!("{nome}: sem leitura"),
        Some(j) => match j.fonte {
            FonteCota::Confirmada => format!(
                "{nome}: {} de {} usados (observado)",
                j.total.saturating_sub(j.restante),
                j.total
            ),
            FonteCota::Estimada => format!(
                "{nome}: cerca de {} de {} usados (estimativa, não saldo)",
                j.total.saturating_sub(j.restante),
                j.total
            ),
            FonteCota::Desconhecida => format!("{nome}: consumo desconhecido"),
        },
    })
    .collect()
}

/// Limite padrão de proximidade da renovação (30 min).
pub const LIMITE_RENOVACAO_PROXIMA_MS: i64 = 30 * 60_000;

/// Limite de saldo restante (% da janela) a partir do qual o uso é considerado intenso (<= 30% restante).
pub const LIMITE_USO_INTENSO_PCT: u32 = 30;

/// Reserva efetiva e fatores D13 calculados para uma janela específica.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReservaJanela {
    /// `"cinco_horas"` ou `"semanal"`.
    pub janela: &'static str,
    pub reserva: Reserva,
}

/// Uso intenso numa janela confirmada e ainda não renovada: restante <= `LIMITE_USO_INTENSO_PCT`% do total.
pub fn uso_intenso_na_janela(janela: &Janela, agora_ms: i64) -> bool {
    if janela.total == 0 {
        return false;
    }
    restante_confirmado(janela, agora_ms).is_some_and(|restante| {
        u64::from(restante) * 100 <= u64::from(janela.total) * u64::from(LIMITE_USO_INTENSO_PCT)
    })
}

/// A janela renova dentro de `limite_ms` a partir de `agora_ms`.
/// Renovação estimada (ex.: janela de 5 h sem data do roteador) nunca conta como próxima.
pub fn renovacao_proxima_na_janela(janela: &Janela, agora_ms: i64, limite_ms: i64) -> bool {
    !janela.renova_estimada
        && janela.renova_ms > agora_ms
        && janela.renova_ms.saturating_sub(agora_ms) <= limite_ms
}

/// Alguma janela renova dentro de `limite_ms` a partir de agora.
#[cfg(test)]
pub fn renovacao_proxima(cota: &Cota, agora_ms: i64, limite_ms: i64) -> bool {
    [cota.cinco_horas.as_ref(), cota.semanal.as_ref()]
        .into_iter()
        .flatten()
        .any(|j| renovacao_proxima_na_janela(j, agora_ms, limite_ms))
}

/// Calcula a reserva efetiva (D13) para cada janela confirmada e fresca da cota.
/// Janela ausente, estimada, desconhecida, expirada ou de cota desatualizada não gera entrada.
pub fn reserva_por_janela(
    cota: &Cota,
    base: u32,
    ajuste_manual: Option<u32>,
    agora_ms: i64,
    limite_renovacao_ms: i64,
) -> Vec<ReservaJanela> {
    if !cota_fresca(cota, agora_ms, VALIDADE_COTA_MS) {
        return Vec::new();
    }
    let mut saida = Vec::new();
    for (nome, opt) in [
        ("cinco_horas", cota.cinco_horas.as_ref()),
        ("semanal", cota.semanal.as_ref()),
    ] {
        let Some(j) = opt else { continue };
        if restante_confirmado(j, agora_ms).is_none() {
            continue;
        }
        let intenso = uso_intenso_na_janela(j, agora_ms);
        let renovando = renovacao_proxima_na_janela(j, agora_ms, limite_renovacao_ms);
        saida.push(ReservaJanela {
            janela: nome,
            reserva: reserva_efetiva(base, intenso, renovando, ajuste_manual),
        });
    }
    saida
}

fn reserva_da_janela(reservas: &[ReservaJanela], janela: &str) -> Option<u32> {
    reservas
        .iter()
        .find(|r| r.janela == janela)
        .map(|r| r.reserva.total())
}

// ── Reserva ───────────────────────────────────────────────────────────────────

/// Reserva efetiva (D13), sempre limitada entre 0 e 100.
/// O ajuste manual, quando existe, prevalece e ignora os fatores automáticos.
pub fn reserva_efetiva(
    base: u32,
    uso_intenso: bool,
    renovacao_proxima: bool,
    ajuste_manual: Option<u32>,
) -> Reserva {
    let base = base.min(100);
    if let Some(manual) = ajuste_manual {
        let manual = manual.min(100);
        let delta = i32::try_from(i64::from(manual) - i64::from(base)).unwrap_or(0);
        return Reserva {
            base,
            fatores: vec![(MOTIVO_MANUAL.to_string(), delta)],
        };
    }
    let metade = i32::try_from(base / 2).unwrap_or(0);
    let mut fatores: Vec<(String, i32)> = Vec::new();
    if renovacao_proxima {
        fatores.push((MOTIVO_RENOVACAO.to_string(), -metade));
        if uso_intenso {
            fatores.push((MOTIVO_CONFLITO.to_string(), 0));
        }
    } else if uso_intenso {
        let delta = (100_i64 - i64::from(base)).clamp(0, i64::from(metade)) as i32;
        fatores.push((MOTIVO_USO_INTENSO.to_string(), delta));
    }
    Reserva { base, fatores }
}

// ── Orçamento por disparo ─────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
struct Entrada {
    conta: String,
    custo: u32,
}

/// Orçamento já reservado por disparo.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Ledger {
    entradas: Vec<Entrada>,
}

impl Ledger {
    pub fn reservado(&self, conta_id: &str) -> u32 {
        self.entradas
            .iter()
            .filter(|e| e.conta == conta_id)
            .fold(0, |acc, e| acc.saturating_add(e.custo))
    }
}

/// Quanto um pedido pode levar desta conta. Pedido direto usa tudo o que sobra; automação deixa a
/// parcela protegida intacta.
pub fn disponivel_para(janela_restante: u32, reservado: u32, protegida: u32, direto: bool) -> u32 {
    let livre = janela_restante.saturating_sub(reservado);
    if direto {
        livre
    } else {
        livre.saturating_sub(protegida)
    }
}

// ── Escolha ───────────────────────────────────────────────────────────────────

struct Ctx<'a> {
    cotas: &'a [(String, Cota)],
    reservas: &'a [(String, Reserva)],
    reservas_janela: &'a [(String, Vec<ReservaJanela>)],
    ledger: &'a Ledger,
    agora_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Avaliada {
    disponivel: u32,
    janela: &'static str,
    renova_ms: i64,
}

fn atende(conta: &Conta, capacidade: &str) -> bool {
    conta.capacidades.iter().any(|k| k.as_str() == capacidade)
}

pub(super) fn conta_fixa_sem_capacidade(id: &str, cap: &str) -> String {
    format!("conta fixa {id} não tem a capacidade {cap}; não troco em silêncio")
}

pub(super) fn sem_alternativa(capacidade: &str) -> String {
    format!(
        "sem conta autorizada com a capacidade {capacidade}: mantém funções locais e mostra o que aguarda IA"
    )
}

fn quando(renova_ms: i64, agora_ms: i64) -> String {
    let min = renova_ms.saturating_sub(agora_ms) / 60_000;
    if min <= 0 {
        "já".to_string()
    } else {
        format!("em {min} min")
    }
}

fn ids(contas: &[&Conta]) -> String {
    contas
        .iter()
        .map(|c| c.id.as_str())
        .collect::<Vec<_>>()
        .join(", ")
}

/// Margem da conta para este pedido: confirmada, não consumida pelo ledger e com a parcela protegida
/// por janela reservada para pedido direto.
fn avaliar_margem(pedido: &Pedido, conta: &Conta, ctx: &Ctx) -> Result<Avaliada, String> {
    let cota = ctx
        .cotas
        .iter()
        .find(|par| par.0 == conta.id)
        .map(|par| &par.1)
        .ok_or_else(|| "sem leitura de cota".to_string())?;
    if !cota_fresca(cota, ctx.agora_ms, VALIDADE_COTA_MS) {
        return Err("cota desatualizada: não vira saldo confirmado".to_string());
    }
    let (Some(cinco), Some(semana)) = (cota.cinco_horas.as_ref(), cota.semanal.as_ref()) else {
        return Err("falta a leitura de uma das janelas: não vira saldo confirmado".to_string());
    };
    let (Some(r5), Some(rs)) = (
        restante_confirmado(cinco, ctx.agora_ms),
        restante_confirmado(semana, ctx.agora_ms),
    ) else {
        return Err(
            "cota estimada, desconhecida ou já renovada: não vira saldo confirmado".to_string(),
        );
    };
    let reserva_fixa = ctx
        .reservas
        .iter()
        .find(|par| par.0 == conta.id)
        .map(|par| par.1.total())
        .unwrap_or(0);
    let por_janela = ctx
        .reservas_janela
        .iter()
        .find(|par| par.0 == conta.id)
        .map(|par| par.1.as_slice())
        .unwrap_or(&[]);
    let p5 = reserva_da_janela(por_janela, "cinco_horas").unwrap_or(reserva_fixa);
    let ps = reserva_da_janela(por_janela, "semanal").unwrap_or(reserva_fixa);
    let reservado = ctx.ledger.reservado(&conta.id);
    let pode5 = disponivel_para(r5, reservado, p5, pedido.direto);
    let podes = disponivel_para(rs, reservado, ps, pedido.direto);
    let (pode, janela, protegida) = if pode5 <= podes {
        (pode5, "5 h", p5)
    } else {
        (podes, "semana", ps)
    };
    if pode >= pedido.custo {
        return Ok(Avaliada {
            disponivel: pode,
            janela,
            renova_ms: cinco.renova_ms.min(semana.renova_ms),
        });
    }
    let sem_reserva5 = disponivel_para(r5, reservado, 0, true);
    let sem_reservas = disponivel_para(rs, reservado, 0, true);
    let so_faltou_a_protegida =
        !pedido.direto && sem_reserva5 >= pedido.custo && sem_reservas >= pedido.custo;
    if so_faltou_a_protegida {
        Err(format!(
            "automação adiada: o que sobra ({pode}) na janela de {janela} está na parcela protegida ({protegida}), só para pedido direto"
        ))
    } else {
        Err(format!(
            "margem de {pode} na janela de {janela} para custo {}",
            pedido.custo
        ))
    }
}

/// Conta fixa (do pedido ou preferência do dono): ou ela serve, ou a fila aguarda. Nunca troca.
fn escolher_fixa(pedido: &Pedido, id: &str, contas: &[Conta], ctx: &Ctx) -> Escolha {
    let cap = pedido.capacidade_exigida.as_str();
    let Some(conta) = contas.iter().find(|c| c.id == id) else {
        return Escolha::Adiar(format!(
            "conta fixa {id} não está na lista; não troco em silêncio"
        ));
    };
    // Sem autorização do dono a conta fica indisponível, e isso vem antes da capacidade: é o motivo certo.
    if !conta.disponivel {
        return Escolha::Adiar(format!(
            "conta fixa {id} indisponível ou sem autorização para o pró-ativo; a fila aguarda, a troca não é automática"
        ));
    }
    if !atende(conta, cap) {
        return Escolha::Adiar(conta_fixa_sem_capacidade(id, cap));
    }
    if pedido.contexto_pessoal && !conta.privacidade_ok {
        return Escolha::Adiar(format!(
            "conta fixa {id} não tem privacidade para contexto pessoal; a fila aguarda"
        ));
    }
    if conta.custo_extra {
        return Escolha::Adiar(format!(
            "conta fixa {id} só teria cobrança adicional não autorizada; a fila aguarda"
        ));
    }
    match avaliar_margem(pedido, conta, ctx) {
        Ok(a) => Escolha::Conta {
            id: conta.id.clone(),
            motivo: format!(
                "{} {} (conta fixa) escolhida: margem de {} após reservas para custo {}; a janela de {} é a mais apertada; renova {}.",
                conta.provedor.nome(),
                conta.id,
                a.disponivel,
                pedido.custo,
                a.janela,
                quando(a.renova_ms, ctx.agora_ms)
            ),
        },
        Err(motivo) => Escolha::Adiar(format!(
            "conta fixa {id}: {motivo}; a fila aguarda, a troca não é automática"
        )),
    }
}

/// Escolhe a conta para um pedido com reservas dinâmicas D13 por janela (`cinco_horas` e `semanal`).
/// Não grava nada.
pub fn escolher_com_reservas_janela(
    pedido: &Pedido,
    contas: &[Conta],
    cotas: &[(String, Cota)],
    reservas_janela: &[(String, Vec<ReservaJanela>)],
    ledger: &Ledger,
    agora_ms: i64,
) -> Escolha {
    let ctx = Ctx {
        cotas,
        reservas: &[],
        reservas_janela,
        ledger,
        agora_ms,
    };
    escolher_no_ctx(pedido, contas, &ctx)
}

/// Escolhe a conta para um pedido. Ordem: conta fixa (exclusiva) -> provedor de referência ->
/// capacidade, privacidade e disponibilidade -> cobrança adicional -> margem -> renovação mais próxima.
/// Não grava nada.
#[cfg(test)]
pub fn escolher(
    pedido: &Pedido,
    contas: &[Conta],
    cotas: &[(String, Cota)],
    reservas: &[(String, Reserva)],
    ledger: &Ledger,
    agora_ms: i64,
) -> Escolha {
    let ctx = Ctx {
        cotas,
        reservas,
        reservas_janela: &[],
        ledger,
        agora_ms,
    };
    escolher_no_ctx(pedido, contas, &ctx)
}

fn escolher_no_ctx(pedido: &Pedido, contas: &[Conta], ctx: &Ctx) -> Escolha {
    let agora_ms = ctx.agora_ms;
    let cap = pedido.capacidade_exigida.as_str();
    let atendem: Vec<&Conta> = contas.iter().filter(|c| atende(c, cap)).collect();

    let fixa = pedido
        .conta_fixa
        .as_deref()
        .or_else(|| contas.iter().find(|c| c.fixada).map(|c| c.id.as_str()));
    if let Some(id) = fixa {
        return escolher_fixa(pedido, id, contas, ctx);
    }

    if atendem.is_empty() {
        return Escolha::SemAlternativaLocal(sem_alternativa(cap));
    }
    if !pedido.permite_trocar_provedor {
        return Escolha::Adiar(format!(
            "pedido {} não pode trocar de provedor e não tem conta de referência; aguarda o dono escolher a conta",
            pedido.id
        ));
    }

    let elegiveis: Vec<&Conta> = atendem
        .iter()
        .copied()
        .filter(|c| c.disponivel && (!pedido.contexto_pessoal || c.privacidade_ok))
        .collect();
    if elegiveis.is_empty() {
        return Escolha::SemAlternativaLocal(sem_alternativa(cap));
    }

    let (com_custo, sem_custo): (Vec<&Conta>, Vec<&Conta>) =
        elegiveis.into_iter().partition(|c| c.custo_extra);
    if sem_custo.is_empty() {
        return Escolha::Adiar(format!(
            "pedido {}: só há alternativa com cobrança adicional não autorizada ({}); a fila aguarda",
            pedido.id,
            ids(&com_custo)
        ));
    }

    let mut aprovadas: Vec<(&Conta, Avaliada)> = Vec::new();
    let mut descartadas: Vec<String> = Vec::new();
    for &conta in &sem_custo {
        match avaliar_margem(pedido, conta, ctx) {
            Ok(a) => aprovadas.push((conta, a)),
            Err(motivo) => {
                descartadas.push(format!("{} {}: {motivo}", conta.provedor.nome(), conta.id))
            }
        }
    }
    if aprovadas.is_empty() {
        return Escolha::Adiar(format!(
            "pedido {} (prioridade {}) aguarda: nenhuma conta elegível tem margem para custo {}: {}",
            pedido.id,
            pedido.prioridade,
            pedido.custo,
            descartadas.join("; ")
        ));
    }

    // Desempate: custo conhecido e mais baixo primeiro (desconhecido é o mais caro); depois a renovação
    // mais próxima; por fim o id, para o resultado ser repetível.
    let chave =
        |a: &(&Conta, Avaliada)| (a.0.custo.unwrap_or(u32::MAX), a.1.renova_ms, a.0.id.clone());
    aprovadas.sort_by_key(chave);
    let (conta, a) = aprovadas[0];
    let mut motivo = format!(
        "{} {} escolhida: margem de {} após reservas para custo {}; a janela de {} é a mais apertada; renova {}.",
        conta.provedor.nome(),
        conta.id,
        a.disponivel,
        pedido.custo,
        a.janela,
        quando(a.renova_ms, agora_ms)
    );
    if aprovadas.len() > 1 {
        motivo.push_str(" Desempate: renova primeiro entre as elegíveis.");
    }
    if !descartadas.is_empty() {
        motivo.push_str(&format!(" Descartadas: {}.", descartadas.join("; ")));
    }
    if !com_custo.is_empty() {
        motivo.push_str(&format!(
            " Não usei {} (cobrança adicional não autorizada).",
            ids(&com_custo)
        ));
    }
    Escolha::Conta {
        id: conta.id.clone(),
        motivo,
    }
}

// ── Identidade do executor ────────────────────────────────────────────────────

#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Confirmacao {
    Confirmada,
    Divergente,
    NaoConfirmada,
}

#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Selecao {
    Automatica,
    Manual,
}

/// Lacuna registrada quando a conta efetiva não pode ser confirmada como a pedida.
#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lacuna {
    pub pedida: String,
    pub motivo: String,
}

#[cfg(test)]
pub fn conta_efetiva_confirmada(pedida: &str, efetiva: Option<&str>) -> Confirmacao {
    match efetiva {
        None => Confirmacao::NaoConfirmada,
        Some(e) if e.trim().is_empty() => Confirmacao::NaoConfirmada,
        Some(e) if e == pedida => Confirmacao::Confirmada,
        Some(_) => Confirmacao::Divergente,
    }
}

/// Sem confirmação, a seleção fica manual e a lacuna fica registrada. Nunca se anuncia troca.
#[cfg(test)]
pub fn selecao_apos_confirmacao(confirmacao: Confirmacao) -> Selecao {
    match confirmacao {
        Confirmacao::Confirmada => Selecao::Automatica,
        Confirmacao::Divergente | Confirmacao::NaoConfirmada => Selecao::Manual,
    }
}

#[cfg(test)]
pub fn registrar_lacuna(pedida: &str, confirmacao: Confirmacao) -> Option<Lacuna> {
    let motivo = match confirmacao {
        Confirmacao::Confirmada => return None,
        Confirmacao::Divergente => {
            "a conta efetiva diverge da pedida; seleção manual, sem trocar em silêncio"
        }
        Confirmacao::NaoConfirmada => "não foi possível confirmar a conta efetiva; seleção manual",
    };
    Some(Lacuna {
        pedida: pedida.to_string(),
        motivo: motivo.to_string(),
    })
}

// ── Transferência de contexto ─────────────────────────────────────────────────

/// Dado que não deve seguir para outro agente: e-mail, link ou sequência longa de dígitos.
#[cfg(test)]
fn parece_dado_pessoal(texto: &str) -> bool {
    let mut seguidos = 0usize;
    let mut maior = 0usize;
    for c in texto.chars() {
        if c.is_ascii_digit() {
            seguidos += 1;
            maior = maior.max(seguidos);
        } else {
            seguidos = 0;
        }
    }
    texto.contains('@') || texto.contains("http") || maior >= 8
}

/// Só objetivo e estado confirmado, mais as pendências que estão na lista de permitidas. Itens
/// vazios, duplicados ou com cara de dado pessoal ficam de fora.
#[cfg(test)]
pub fn transferir(
    estado_confirmado: &[String],
    pendencias: &[String],
    permitidas: &[String],
) -> Vec<String> {
    let mut saida: Vec<String> = Vec::new();
    let pendencias_ok = pendencias
        .iter()
        .filter(|p| permitidas.iter().any(|a| a == *p));
    for item in estado_confirmado.iter().chain(pendencias_ok) {
        let limpo = item.trim();
        if limpo.is_empty() || parece_dado_pessoal(limpo) || saida.iter().any(|s| s == limpo) {
            continue;
        }
        saida.push(limpo.to_string());
    }
    saida
}

// ── Disparo incerto ───────────────────────────────────────────────────────────

#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EstadoDisparo {
    Confirmado,
    Incerto,
    Ausente,
}

#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Acao {
    NaoRepetir,
    Reconciliar,
    PodeRepetir,
}

/// Antes de repetir um disparo, confere se a primeira tentativa já gravou. Incerto não é ausente.
#[cfg(test)]
pub fn reconciliar_antes_de_repetir(estado: EstadoDisparo) -> Acao {
    match estado {
        EstadoDisparo::Confirmado => Acao::NaoRepetir,
        EstadoDisparo::Incerto => Acao::Reconciliar,
        EstadoDisparo::Ausente => Acao::PodeRepetir,
    }
}

// ── Testes ────────────────────────────────────────────────────────────────────

// ── Escolha por provedor (AP05d.3) ────────────────────────────────────────────

/// Reserva base padrão para pedidos diretos, em % da janela. Vale quando o arquivo está ausente ou inválido.
pub const RESERVA_BASE_PADRAO: u32 = 10;

/// O que o pedido pesa: `Curto` pesa a janela de 5 h, `Longo` pesa a semanal (como no roteador de cotas).
/// Ordena as contas que têm folga; não dispensa a folga na outra janela.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Perfil {
    Curto,
    Longo,
}

impl Perfil {
    /// `curto` ou `longo`, como chega do Hub. Qualquer outro texto não é perfil.
    pub fn de_nome(nome: &str) -> Option<Perfil> {
        match nome {
            "curto" => Some(Perfil::Curto),
            "longo" => Some(Perfil::Longo),
            _ => None,
        }
    }
}

/// A conta recomendada (`None` é "nenhuma") e o motivo em pt-BR, inclusive quando nada serve.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EscolhaConta {
    pub conta: Option<String>,
    pub motivo: String,
}

/// Folga de uma conta elegível: o que sobra na janela do perfil acima da reserva, e quando ela renova.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Folga {
    acima_da_reserva: u32,
    renova_ms: i64,
}

/// Parâmetros de política para cálculo da reserva dinâmica D13 na escolha de conta.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParametrosReserva {
    pub base: u32,
    pub ajuste_manual: Option<u32>,
    pub direto: bool,
    pub agora_ms: i64,
    pub limite_renovacao_ms: i64,
}

/// Folga da conta considerando reserva dinâmica D13 por janela e tipo de pedido (`direto` vs. automático).
/// Devolve sempre a reserva efetiva real da janela do perfil (0..=100), mesmo para pedido direto.
fn folga_da_conta_dinamica(
    conta: &Conta,
    perfil: Perfil,
    cotas: &[(String, Cota)],
    params: ParametrosReserva,
) -> Result<(Folga, u32), String> {
    let desconhecida = || t("Unknown quota: not chosen");
    let cota = cotas
        .iter()
        .find(|(id, _)| *id == conta.id)
        .map(|(_, c)| c)
        .filter(|c| cota_fresca(c, params.agora_ms, VALIDADE_COTA_MS));
    let Some(cota) = cota else {
        return Err(desconhecida());
    };
    let (Some(cinco), Some(semana)) = (cota.cinco_horas.as_ref(), cota.semanal.as_ref()) else {
        return Err(desconhecida());
    };
    let (Some(r5), Some(rs)) = (
        restante_confirmado(cinco, params.agora_ms),
        restante_confirmado(semana, params.agora_ms),
    ) else {
        return Err(desconhecida());
    };
    let por_janela = reserva_por_janela(
        cota,
        params.base,
        params.ajuste_manual,
        params.agora_ms,
        params.limite_renovacao_ms,
    );
    let p5 = reserva_da_janela(&por_janela, "cinco_horas").unwrap_or(0);
    let ps = reserva_da_janela(&por_janela, "semanal").unwrap_or(0);
    let pode5 = disponivel_para(r5, 0, p5, params.direto);
    let podes = disponivel_para(rs, 0, ps, params.direto);
    let (pode_min, livre_apertado, reserva_apertada) = if pode5 <= podes {
        (pode5, r5, p5)
    } else {
        (podes, rs, ps)
    };
    let (restante_perfil, reserva_perfil, renova_ms) = match perfil {
        Perfil::Curto => (r5, p5, cinco.renova_ms),
        Perfil::Longo => (rs, ps, semana.renova_ms),
    };
    if pode_min == 0 {
        let (reserva_s, livre_s) = (reserva_apertada.to_string(), livre_apertado.to_string());
        let args = [("reserva", reserva_s.as_str()), ("livre", livre_s.as_str())];
        return Err(if params.direto {
            tf(
                "no balance left ({livre} free; direct request may use the reserved {reserva}%)",
                &args,
            )
        } else {
            tf(
                "no margin above the reserve of {reserva}: {livre} left",
                &args,
            )
        });
    }
    Ok((
        Folga {
            acima_da_reserva: disponivel_para(restante_perfil, 0, reserva_perfil, params.direto),
            renova_ms,
        },
        reserva_perfil,
    ))
}

/// Escolhe a conta do provedor considerando reservas dinâmicas D13 por janela e se o pedido é direto ou automático.
pub fn escolher_conta_com_reserva(
    provedor: Provedor,
    perfil: Perfil,
    contas_autorizadas: &[Conta],
    cotas: &[(String, Cota)],
    params: ParametrosReserva,
) -> EscolhaConta {
    let nome = provedor.nome();
    let nenhuma = |motivo: String| EscolhaConta {
        conta: None,
        motivo,
    };
    let do_provedor: Vec<&Conta> = contas_autorizadas
        .iter()
        .filter(|c| c.provedor == provedor)
        .collect();

    if let Some(fixada) = do_provedor.iter().find(|c| c.fixada) {
        if !fixada.disponivel {
            return nenhuma(tf(
                "Account pinned by you ({id}) is not authorized for the proactive. I do not switch accounts.",
                &[("id", fixada.id.as_str())],
            ));
        }
        return match folga_da_conta_dinamica(fixada, perfil, cotas, params) {
            Ok((f, res_ef)) => {
                let (livre_s, res_s, quando_s) = (
                    f.acima_da_reserva.to_string(),
                    res_ef.to_string(),
                    quando(f.renova_ms, params.agora_ms),
                );
                let args = [
                    ("id", fixada.id.as_str()),
                    ("livre", livre_s.as_str()),
                    ("reserva", res_s.as_str()),
                    ("quando", quando_s.as_str()),
                ];
                let motivo = if params.direto {
                    tf(
                        "Account pinned by you: {id}, with {livre} available (direct request may use the reserved {reserva}%). Renews {quando}.",
                        &args,
                    )
                } else {
                    tf(
                        "Account pinned by you: {id}, with {livre} above the reserve of {reserva}. Renews {quando}.",
                        &args,
                    )
                };
                EscolhaConta {
                    conta: Some(fixada.id.clone()),
                    motivo,
                }
            }
            Err(motivo) => nenhuma(tf(
                "Account pinned by you ({id}), but {motivo}. I do not switch accounts.",
                &[("id", fixada.id.as_str()), ("motivo", motivo.as_str())],
            )),
        };
    }

    let autorizadas: Vec<&Conta> = do_provedor
        .iter()
        .copied()
        .filter(|c| c.disponivel)
        .collect();
    if autorizadas.is_empty() {
        return nenhuma(tf(
            "No authorized account for {agente}: keeps local functions and shows what waits for AI.",
            &[("agente", nome)],
        ));
    }
    let (com_cobranca, sem_cobranca): (Vec<&Conta>, Vec<&Conta>) =
        autorizadas.into_iter().partition(|c| c.custo_extra);
    if sem_cobranca.is_empty() {
        let lista = ids(&com_cobranca);
        return nenhuma(tf(
            "Only {agente} accounts with extra charge not authorized ({ids}): the queue waits.",
            &[("agente", nome), ("ids", lista.as_str())],
        ));
    }

    let mut elegiveis: Vec<(&Conta, Folga, u32)> = Vec::new();
    let mut descartadas: Vec<String> = Vec::new();
    for conta in sem_cobranca {
        match folga_da_conta_dinamica(conta, perfil, cotas, params) {
            Ok((f, res_ef)) => elegiveis.push((conta, f, res_ef)),
            Err(motivo) => descartadas.push(format!("{}: {motivo}", conta.id)),
        }
    }
    let descartadas_txt = descartadas.join("; ");
    if elegiveis.is_empty() {
        return nenhuma(tf(
            "No authorized account has enough margin: {lista}.",
            &[("lista", descartadas_txt.as_str())],
        ));
    }

    elegiveis.sort_by(|a, b| {
        b.1.acima_da_reserva
            .cmp(&a.1.acima_da_reserva)
            .then_with(|| {
                a.0.custo
                    .unwrap_or(u32::MAX)
                    .cmp(&b.0.custo.unwrap_or(u32::MAX))
            })
            .then_with(|| a.1.renova_ms.cmp(&b.1.renova_ms))
            .then_with(|| a.0.id.cmp(&b.0.id))
    });
    let (escolhida, folga, res_ef) = elegiveis[0];
    let (livre_s, res_s, quando_s) = (
        folga.acima_da_reserva.to_string(),
        res_ef.to_string(),
        quando(folga.renova_ms, params.agora_ms),
    );
    let args = [
        ("id", escolhida.id.as_str()),
        ("livre", livre_s.as_str()),
        ("reserva", res_s.as_str()),
        ("quando", quando_s.as_str()),
    ];
    let mut motivo = if params.direto {
        tf(
            "More balance available: {id}, with {livre} available (direct request may use the reserved {reserva}%). Renews {quando}.",
            &args,
        )
    } else {
        tf(
            "More balance above the reserve: {id}, with {livre} above the reserve of {reserva}. Renews {quando}.",
            &args,
        )
    };
    if !descartadas.is_empty() {
        motivo.push(' ');
        motivo.push_str(&tf(
            "Not chosen: {lista}.",
            &[("lista", descartadas_txt.as_str())],
        ));
    }
    if !com_cobranca.is_empty() {
        let lista = ids(&com_cobranca);
        motivo.push(' ');
        motivo.push_str(&tf(
            "Not used: {ids} (extra charge not authorized).",
            &[("ids", lista.as_str())],
        ));
    }
    EscolhaConta {
        conta: Some(escolhida.id.clone()),
        motivo,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: i64 = 60_000;
    const AGORA: i64 = 1_800_000_000_000;

    fn janela(restante: u32, renova_em_min: i64) -> Option<Janela> {
        Some(Janela {
            restante,
            total: 100,
            renova_ms: AGORA + renova_em_min * MIN,
            renova_estimada: false,
            fonte: FonteCota::Confirmada,
        })
    }

    /// 5 h renova em 2 h; semana renova em 7 dias.
    fn cota(cinco: u32, semana: u32) -> Cota {
        Cota {
            cinco_horas: janela(cinco, 120),
            semanal: janela(semana, 7 * 24 * 60),
            atualizada_ms: AGORA,
        }
    }

    fn par(id: &str, c: Cota) -> (String, Cota) {
        (id.to_string(), c)
    }

    fn conta(id: &str, provedor: Provedor) -> Conta {
        Conta {
            id: id.to_string(),
            provedor,
            modelo: "modelo-sintetico".to_string(),
            capacidades: vec!["texto".to_string()],
            privacidade_ok: true,
            disponivel: true,
            fixada: false,
            custo_extra: false,
            custo: None,
        }
    }

    fn pedido(id: &str, direto: bool, custo: u32) -> Pedido {
        Pedido {
            id: id.to_string(),
            direto,
            prioridade: 1,
            custo,
            capacidade_exigida: "texto".to_string(),
            contexto_pessoal: false,
            conta_fixa: None,
            permite_trocar_provedor: true,
        }
    }

    fn sem_reservas() -> Vec<(String, Reserva)> {
        Vec::new()
    }

    #[test]
    fn conta_fixada_nao_muda_em_silencio() {
        let contas = vec![
            conta("claude-1", Provedor::Claude),
            conta("codex-1", Provedor::Codex),
        ];
        let cotas = vec![par("claude-1", cota(1, 50)), par("codex-1", cota(50, 50))];

        // Conta fixa do pedido sem margem: aguarda, não troca para a conta com saldo.
        let mut p = pedido("p1", true, 5);
        p.conta_fixa = Some("claude-1".to_string());
        let e = escolher(
            &p,
            &contas,
            &cotas,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(matches!(e, Escolha::Adiar(_)), "{e:?}");

        // Preferência fixa do dono (Conta.fixada) segue a mesma regra.
        let mut contas_fixada = contas.clone();
        contas_fixada[0].fixada = true;
        let p2 = pedido("p2", true, 5);
        let e2 = escolher(
            &p2,
            &contas_fixada,
            &cotas,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(matches!(e2, Escolha::Adiar(_)), "{e2:?}");
    }

    #[test]
    fn cota_desconhecida_nao_vira_saldo_confirmado() {
        // Estimada não é confirmada.
        let mut estimada = cota(50, 50);
        if let Some(j) = estimada.semanal.as_mut() {
            j.fonte = FonteCota::Estimada;
        }
        assert_eq!(saldo_confirmado(&estimada, AGORA, VALIDADE_COTA_MS), None);
        // Sem leitura nenhuma.
        assert_eq!(
            saldo_confirmado(&Cota::default(), AGORA, VALIDADE_COTA_MS),
            None
        );
        // Desatualizada.
        let velha = Cota {
            atualizada_ms: AGORA - VALIDADE_COTA_MS - 1,
            ..cota(50, 50)
        };
        assert_eq!(saldo_confirmado(&velha, AGORA, VALIDADE_COTA_MS), None);
        // Confirmada e fresca: vale o menor restante.
        assert_eq!(
            saldo_confirmado(&cota(50, 30), AGORA, VALIDADE_COTA_MS),
            Some(30)
        );
        // Renovada depois da leitura: a leitura deixou de valer.
        assert_eq!(
            saldo_confirmado(&cota(50, 30), AGORA + 121 * MIN, VALIDADE_COTA_MS),
            None
        );

        // A escolha também não usa cota desconhecida.
        let contas = vec![conta("claude-1", Provedor::Claude)];
        let cotas = vec![par("claude-1", Cota::default())];
        let e = escolher(
            &pedido("p", true, 1),
            &contas,
            &cotas,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(!matches!(e, Escolha::Conta { .. }), "{e:?}");
    }

    #[test]
    fn automacao_nao_consome_a_reserva_pedido_direto_pode() {
        let contas = vec![conta("claude-1", Provedor::Claude)];
        let cotas = vec![par("claude-1", cota(5, 100))];
        let reservas = vec![par_reserva(
            "claude-1",
            reserva_efetiva(3, false, false, None),
        )];
        let ledger = Ledger::default();

        // Mesmo custo (3): a automação fica com 2 livres e 3 de parcela protegida, então adia.
        let auto = escolher(
            &pedido("auto", false, 3),
            &contas,
            &cotas,
            &reservas,
            &ledger,
            AGORA,
        );
        assert!(
            matches!(auto, Escolha::Adiar(ref m) if m.contains("protegida")),
            "{auto:?}"
        );

        // O pedido direto de mesmo custo pode usar a parcela protegida.
        let direto = escolher(
            &pedido("dono", true, 3),
            &contas,
            &cotas,
            &reservas,
            &ledger,
            AGORA,
        );
        assert!(matches!(direto, Escolha::Conta { .. }), "{direto:?}");
    }

    fn par_reserva(id: &str, r: Reserva) -> (String, Reserva) {
        (id.to_string(), r)
    }

    #[test]
    fn margem_em_cinco_horas_mas_nao_na_semana_nao_escolhe() {
        let contas = vec![conta("claude-1", Provedor::Claude)];
        // 5 h sobra 50; a semana sobra 2. Pedido de 10 não cabe na semana.
        let cotas = vec![par("claude-1", cota(50, 2))];
        let e = escolher(
            &pedido("p", true, 10),
            &contas,
            &cotas,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(
            matches!(e, Escolha::Adiar(ref m) if m.contains("semana")),
            "{e:?}"
        );
    }

    #[test]
    fn troca_autorizada_entre_provedores_explica_o_motivo() {
        let contas = vec![
            conta("claude-1", Provedor::Claude),
            conta("grok-1", Provedor::Grok),
        ];
        // Claude sem margem; Grok com margem. A troca é permitida pelo pedido.
        let cotas = vec![par("claude-1", cota(1, 50)), par("grok-1", cota(50, 50))];
        let e = escolher(
            &pedido("p", true, 5),
            &contas,
            &cotas,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        match e {
            Escolha::Conta { id, motivo } => {
                assert_eq!(id, "grok-1");
                assert!(motivo.contains("Grok"), "{motivo}");
                assert!(
                    motivo.contains("Descartadas") && motivo.contains("claude-1"),
                    "{motivo}"
                );
            }
            outro => panic!("esperava Conta, veio {outro:?}"),
        }
    }

    #[test]
    fn desempate_por_renovacao_mais_proxima() {
        let contas = vec![
            conta("claude-1", Provedor::Claude),
            conta("codex-1", Provedor::Codex),
        ];
        let cotas = vec![
            par("claude-1", cota(50, 50)),
            // 5 h da conta codex renova em 30 min: é a primeira a renovar.
            par(
                "codex-1",
                Cota {
                    cinco_horas: janela(50, 30),
                    semanal: janela(50, 7 * 24 * 60),
                    atualizada_ms: AGORA,
                },
            ),
        ];
        let e = escolher(
            &pedido("p", true, 5),
            &contas,
            &cotas,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(
            matches!(e, Escolha::Conta { ref id, .. } if id == "codex-1"),
            "{e:?}"
        );
    }

    #[test]
    fn contexto_que_nao_pode_mudar_de_provedor_fica_no_mesmo() {
        let contas = vec![
            conta("claude-1", Provedor::Claude),
            conta("codex-1", Provedor::Codex),
        ];

        // Com a conta de referência com margem, o pedido fica nela.
        let cotas_ok = vec![par("claude-1", cota(50, 50)), par("codex-1", cota(50, 50))];
        let mut p = pedido("p", false, 5);
        p.permite_trocar_provedor = false;
        p.conta_fixa = Some("claude-1".to_string());
        let e = escolher(
            &p,
            &contas,
            &cotas_ok,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(
            matches!(e, Escolha::Conta { ref id, .. } if id == "claude-1"),
            "{e:?}"
        );

        // Sem margem na conta de referência, não vai para o Codex.
        let cotas_sem = vec![par("claude-1", cota(1, 50)), par("codex-1", cota(50, 50))];
        let e2 = escolher(
            &p,
            &contas,
            &cotas_sem,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(matches!(e2, Escolha::Adiar(_)), "{e2:?}");

        // Sem conta de referência e sem permissão de trocar: aguarda, não escolhe.
        let mut sem_ref = pedido("q", true, 5);
        sem_ref.permite_trocar_provedor = false;
        let e3 = escolher(
            &sem_ref,
            &contas,
            &cotas_ok,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(matches!(e3, Escolha::Adiar(_)), "{e3:?}");
    }

    #[test]
    fn so_alternativa_com_custo_extra_aguarda() {
        let mut cara = conta("claude-1", Provedor::Claude);
        cara.custo_extra = true;
        let contas = vec![cara];
        let cotas = vec![par("claude-1", cota(50, 50))];
        let e = escolher(
            &pedido("p", true, 5),
            &contas,
            &cotas,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(
            matches!(e, Escolha::Adiar(ref m) if m.contains("cobrança adicional")),
            "{e:?}"
        );
    }

    #[test]
    fn renovacao_proxima_e_uso_intenso_politica_previsivel() {
        // Conflito: a renovação prevalece e o motivo aparece.
        let conflito = reserva_efetiva(10, true, true, None);
        assert_eq!(conflito.total(), 5);
        assert!(conflito.fatores.iter().any(|(m, _)| m == MOTIVO_RENOVACAO));
        assert!(conflito.fatores.iter().any(|(m, _)| m == MOTIVO_CONFLITO));
        assert_eq!(reserva_efetiva(10, true, true, None), conflito);

        assert_eq!(reserva_efetiva(10, true, false, None).total(), 15);
        assert_eq!(reserva_efetiva(10, false, true, None).total(), 5);

        // Relógio falso: renovação próxima depende do instante escolhido.
        let c = cota(50, 50);
        assert!(!renovacao_proxima(&c, AGORA, 30 * MIN));
        assert!(renovacao_proxima(&c, AGORA + 100 * MIN, 30 * MIN));
        assert!(!renovacao_proxima(&c, AGORA + 200 * MIN, 30 * MIN));
    }

    #[test]
    fn conta_efetiva_divergente_mantem_selecao_manual_e_registra_lacuna() {
        let divergente = conta_efetiva_confirmada("claude-1", Some("codex-1"));
        assert_eq!(divergente, Confirmacao::Divergente);
        assert_eq!(selecao_apos_confirmacao(divergente), Selecao::Manual);
        let lacuna = registrar_lacuna("claude-1", divergente).expect("lacuna");
        assert_eq!(lacuna.pedida, "claude-1");
        assert!(lacuna.motivo.contains("manual"));

        let sem_identidade = conta_efetiva_confirmada("claude-1", None);
        assert_eq!(sem_identidade, Confirmacao::NaoConfirmada);
        assert_eq!(selecao_apos_confirmacao(sem_identidade), Selecao::Manual);
        assert!(registrar_lacuna("claude-1", sem_identidade).is_some());

        let ok = conta_efetiva_confirmada("claude-1", Some("claude-1"));
        assert_eq!(selecao_apos_confirmacao(ok), Selecao::Automatica);
        assert!(registrar_lacuna("claude-1", ok).is_none());
    }

    #[test]
    fn disparo_incerto_reconcilia_antes_de_repetir() {
        assert_eq!(
            reconciliar_antes_de_repetir(EstadoDisparo::Confirmado),
            Acao::NaoRepetir
        );
        assert_eq!(
            reconciliar_antes_de_repetir(EstadoDisparo::Incerto),
            Acao::Reconciliar
        );
        assert_eq!(
            reconciliar_antes_de_repetir(EstadoDisparo::Ausente),
            Acao::PodeRepetir
        );
    }

    #[test]
    fn transferir_so_o_permitido() {
        let estado = vec![
            "objetivo: revisar a pauta".to_string(),
            "confirmado: reunião às 15h".to_string(),
            "confirmado: reunião às 15h".to_string(),
        ];
        let pendencias = vec![
            "revisar o PR".to_string(),
            "enviar e-mail a ana@exemplo.invalido".to_string(),
            "pagar boleto 12345678901".to_string(),
        ];
        let permitidas = vec![
            "revisar o PR".to_string(),
            "enviar e-mail a ana@exemplo.invalido".to_string(),
        ];
        let saida = transferir(&estado, &pendencias, &permitidas);
        // Objetivo e estado confirmado, sem duplicar. Pendência permitida e sem dado pessoal.
        assert_eq!(
            saida,
            vec![
                "objetivo: revisar a pauta".to_string(),
                "confirmado: reunião às 15h".to_string(),
                "revisar o PR".to_string(),
            ]
        );
    }

    #[test]
    fn contexto_pessoal_so_em_conta_com_privacidade() {
        let mut sem_privacidade = conta("claude-1", Provedor::Claude);
        sem_privacidade.privacidade_ok = false;
        let com_privacidade = conta("codex-1", Provedor::Codex);
        let cotas = vec![par("claude-1", cota(50, 50)), par("codex-1", cota(50, 50))];

        let mut p = pedido("p", true, 5);
        p.contexto_pessoal = true;
        let e = escolher(
            &p,
            &[sem_privacidade.clone(), com_privacidade],
            &cotas,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(
            matches!(e, Escolha::Conta { ref id, .. } if id == "codex-1"),
            "{e:?}"
        );

        // Só conta sem privacidade: o contexto pessoal não sai daqui; funções locais seguem.
        let e2 = escolher(
            &p,
            &[sem_privacidade],
            &cotas,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(matches!(e2, Escolha::SemAlternativaLocal(_)), "{e2:?}");
    }

    #[test]
    fn sem_alternativa_mantem_funcoes_locais() {
        // Nenhuma conta com a capacidade exigida.
        let mut imagem = conta("claude-1", Provedor::Claude);
        imagem.capacidades = vec!["imagem".to_string()];
        let e = escolher(
            &pedido("p", true, 1),
            &[imagem],
            &[],
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        match e {
            Escolha::SemAlternativaLocal(m) => {
                assert!(
                    m.contains("funções locais") && m.contains("aguarda IA"),
                    "{m}"
                );
            }
            outro => panic!("esperava SemAlternativaLocal, veio {outro:?}"),
        }

        // Todas indisponíveis.
        let mut fora = conta("codex-1", Provedor::Codex);
        fora.disponivel = false;
        let e2 = escolher(
            &pedido("p", true, 1),
            &[fora],
            &[par("codex-1", cota(50, 50))],
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(matches!(e2, Escolha::SemAlternativaLocal(_)), "{e2:?}");
    }

    #[test]
    fn reserva_mostra_fatores_e_manual_prevalece() {
        let automatica = reserva_efetiva(10, true, false, None);
        assert_eq!(automatica.total(), 15);
        assert!(automatica
            .fatores
            .iter()
            .any(|(m, v)| m == MOTIVO_USO_INTENSO && *v == 5));

        let manual = reserva_efetiva(10, true, false, Some(4));
        assert_eq!(manual.total(), 4);
        assert_eq!(manual.fatores, vec![(MOTIVO_MANUAL.to_string(), -6)]);
        assert!(!manual.fatores.iter().any(|(m, _)| m == MOTIVO_USO_INTENSO));

        // Reserva nunca fica negativa.
        assert_eq!(reserva_efetiva(0, false, true, None).total(), 0);
    }

    #[test]
    fn rotulo_separa_observado_de_estimado() {
        let mut c = cota(40, 50);
        if let Some(j) = c.semanal.as_mut() {
            j.fonte = FonteCota::Estimada;
        }
        let rotulos = rotulo_consumo(&c);
        assert_eq!(rotulos[0], "5 h: 60 de 100 usados (observado)");
        assert!(rotulos[1].contains("estimativa"));
        assert_eq!(rotulo_consumo(&Cota::default())[0], "5 h: sem leitura");
    }

    #[test]
    fn custo_desconhecido_e_o_mais_caro_e_sai_depois_do_conhecido() {
        // A desconhecida renova antes e tem mais margem; a de custo conhecido ainda assim sai na frente.
        let mut conhecida = conta("claude-1", Provedor::Claude);
        conhecida.custo = Some(3);
        let desconhecida = conta("claude-2", Provedor::Claude);
        let cotas = vec![
            par("claude-1", cota(60, 60)),
            (
                "claude-2".to_string(),
                Cota {
                    cinco_horas: janela(90, 30),
                    semanal: janela(90, 30),
                    atualizada_ms: AGORA,
                },
            ),
        ];
        let e = escolher(
            &pedido("p", true, 1),
            &[desconhecida.clone(), conhecida.clone()],
            &cotas,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(
            matches!(e, Escolha::Conta { ref id, .. } if id == "claude-1"),
            "{e:?}"
        );

        // Sem custo conhecido em nenhuma, volta a valer a renovação mais próxima.
        let e2 = escolher(
            &pedido("p", true, 1),
            &[desconhecida, conta("claude-1", Provedor::Claude)],
            &cotas,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(
            matches!(e2, Escolha::Conta { ref id, .. } if id == "claude-2"),
            "{e2:?}"
        );
    }

    #[test]
    fn conta_fixa_sem_autorizacao_aguarda_com_o_motivo_certo() {
        let mut nao_autorizada = conta("claude-1", Provedor::Claude);
        nao_autorizada.disponivel = false;
        let contas = vec![nao_autorizada, conta("codex-1", Provedor::Codex)];
        let cotas = vec![par("claude-1", cota(80, 90)), par("codex-1", cota(80, 90))];
        let mut p = pedido("p", true, 1);
        p.conta_fixa = Some("claude-1".to_string());
        let e = escolher(
            &p,
            &contas,
            &cotas,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(
            matches!(e, Escolha::Adiar(ref m) if m.contains("sem autorização") && m.contains("não é automática")),
            "{e:?}"
        );
    }

    #[test]
    fn reserva_por_janela_separa_renovacao_em_5h_e_uso_intenso_na_semanal() {
        let c = Cota {
            cinco_horas: janela(60, 15),
            semanal: janela(20, 7 * 24 * 60),
            atualizada_ms: AGORA,
        };
        assert!(!uso_intenso_na_janela(
            c.cinco_horas.as_ref().unwrap(),
            AGORA
        ));
        assert!(uso_intenso_na_janela(c.semanal.as_ref().unwrap(), AGORA));

        let reservas = reserva_por_janela(&c, 10, None, AGORA, LIMITE_RENOVACAO_PROXIMA_MS);
        assert_eq!(reservas.len(), 2);

        let r5 = reservas.iter().find(|r| r.janela == "cinco_horas").unwrap();
        assert_eq!(r5.reserva.total(), 5);
        assert!(r5
            .reserva
            .fatores
            .iter()
            .any(|(m, d)| m == MOTIVO_RENOVACAO && *d == -5));

        let rs = reservas.iter().find(|r| r.janela == "semanal").unwrap();
        assert_eq!(rs.reserva.total(), 15);
        assert!(rs
            .reserva
            .fatores
            .iter()
            .any(|(m, d)| m == MOTIVO_USO_INTENSO && *d == 5));
    }

    #[test]
    fn reserva_por_janela_conflito_na_mesma_janela_prevalece_renovacao() {
        let c = Cota {
            cinco_horas: janela(15, 10),
            semanal: janela(80, 7 * 24 * 60),
            atualizada_ms: AGORA,
        };
        let reservas = reserva_por_janela(&c, 10, None, AGORA, LIMITE_RENOVACAO_PROXIMA_MS);
        let r5 = reservas.iter().find(|r| r.janela == "cinco_horas").unwrap();
        assert_eq!(r5.reserva.total(), 5);
        assert!(r5
            .reserva
            .fatores
            .iter()
            .any(|(m, _)| m == MOTIVO_RENOVACAO));
        assert!(r5.reserva.fatores.iter().any(|(m, _)| m == MOTIVO_CONFLITO));

        // Ajuste manual substitui fatores automáticos em ambas as janelas.
        let manuais = reserva_por_janela(&c, 10, Some(22), AGORA, LIMITE_RENOVACAO_PROXIMA_MS);
        assert!(manuais.iter().all(|r| r.reserva.total() == 22));
        assert!(manuais
            .iter()
            .all(|r| r.reserva.fatores.iter().any(|(m, _)| m == MOTIVO_MANUAL)));
    }

    #[test]
    fn direto_vs_automacao_na_parcela_protegida_por_janela() {
        // 5 h sobra 25 (não intenso, reserva 10 -> 15 livre p/ automação).
        // semanal sobra 20 (uso intenso <=30%, reserva 15 -> 5 livre p/ automação).
        let contas = vec![conta("claude-1", Provedor::Claude)];
        let cotas = vec![par(
            "claude-1",
            Cota {
                cinco_horas: janela(25, 120),
                semanal: janela(20, 7 * 24 * 60),
                atualizada_ms: AGORA,
            },
        )];
        let reservas = vec![(
            "claude-1".to_string(),
            reserva_por_janela(&cotas[0].1, 10, None, AGORA, LIMITE_RENOVACAO_PROXIMA_MS),
        )];

        // Mesmo custo 10: automação não pode entrar na parcela protegida da semanal (5 < 10).
        let auto = escolher_com_reservas_janela(
            &pedido("auto-sem", false, 10),
            &contas,
            &cotas,
            &reservas,
            &Ledger::default(),
            AGORA,
        );
        assert!(
            matches!(auto, Escolha::Adiar(ref m) if m.contains("semana") && m.contains("protegida")),
            "{auto:?}"
        );

        // Pedido direto de mesmo custo (10) pode usar a parcela protegida.
        let direto = escolher_com_reservas_janela(
            &pedido("direto-sem", true, 10),
            &contas,
            &cotas,
            &reservas,
            &Ledger::default(),
            AGORA,
        );
        assert!(matches!(direto, Escolha::Conta { .. }), "{direto:?}");
    }

    #[test]
    fn reserva_efetiva_nunca_passa_de_cem_e_delta_bate_com_total() {
        let alta = reserva_efetiva(80, true, false, None);
        assert_eq!(alta.total(), 100);
        assert_eq!(alta.fatores, vec![(MOTIVO_USO_INTENSO.to_string(), 20)]);

        let manual = reserva_efetiva(80, false, false, Some(150));
        assert_eq!(manual.total(), 100);
        assert_eq!(manual.fatores, vec![(MOTIVO_MANUAL.to_string(), 20)]);

        let cem = reserva_efetiva(100, true, false, None);
        assert_eq!(cem.total(), 100);
        assert_eq!(cem.fatores, vec![(MOTIVO_USO_INTENSO.to_string(), 0)]);
    }

    #[test]
    fn renovacao_estimada_nao_conta_como_proxima_nem_reduz_reserva() {
        let estimada = Janela {
            restante: 20,
            total: 100,
            renova_ms: AGORA + 10 * MIN,
            renova_estimada: true,
            fonte: FonteCota::Confirmada,
        };
        assert!(!renovacao_proxima_na_janela(
            &estimada,
            AGORA,
            LIMITE_RENOVACAO_PROXIMA_MS
        ));
        let c = Cota {
            cinco_horas: Some(estimada),
            semanal: janela(80, 7 * 24 * 60),
            atualizada_ms: AGORA,
        };
        let rj = reserva_por_janela(&c, 10, None, AGORA, LIMITE_RENOVACAO_PROXIMA_MS);
        let r5 = rj.iter().find(|r| r.janela == "cinco_horas").unwrap();
        // Uso intenso (20 <= 30) aplica +5 em vez de liberar pela renovação estimada.
        assert_eq!(r5.reserva.total(), 15);
        assert!(r5
            .reserva
            .fatores
            .iter()
            .any(|(m, d)| m == MOTIVO_USO_INTENSO && *d == 5));
        assert!(!r5
            .reserva
            .fatores
            .iter()
            .any(|(m, _)| m == MOTIVO_RENOVACAO));
    }

    #[test]
    fn conta_fixada_sem_capacidade_adia_sem_trocar_em_silencio() {
        let mut fixada = conta("claude-fixa", Provedor::Claude);
        fixada.fixada = true;
        fixada.capacidades = vec!["imagem".to_string()];
        let outra = conta("codex-livre", Provedor::Codex);
        let cotas = vec![
            par("claude-fixa", cota(80, 80)),
            par("codex-livre", cota(90, 90)),
        ];
        let e = escolher(
            &pedido("p-cap", true, 1),
            &[fixada, outra],
            &cotas,
            &sem_reservas(),
            &Ledger::default(),
            AGORA,
        );
        assert!(
            matches!(e, Escolha::Adiar(ref m) if m.contains("não tem a capacidade texto") && m.contains("não troco em silêncio")),
            "{e:?}"
        );
    }
}

#[cfg(test)]
mod escolher_conta_tests {
    use super::*;

    const MIN: i64 = 60_000;
    const AGORA: i64 = 1_800_000_000_000;

    fn janela(restante: u32, fonte: FonteCota) -> Option<Janela> {
        Some(Janela {
            restante,
            total: 100,
            renova_ms: AGORA + 120 * MIN,
            renova_estimada: false,
            fonte,
        })
    }

    /// Cota confirmada e fresca: 5 h com `cinco`, semanal com `semana`.
    fn cota(cinco: u32, semana: u32) -> Cota {
        Cota {
            cinco_horas: janela(cinco, FonteCota::Confirmada),
            semanal: janela(semana, FonteCota::Confirmada),
            atualizada_ms: AGORA,
        }
    }

    fn par(id: &str, c: Cota) -> (String, Cota) {
        (id.to_string(), c)
    }

    fn conta(id: &str) -> Conta {
        Conta {
            id: id.to_string(),
            provedor: Provedor::Claude,
            modelo: "modelo-sintetico".to_string(),
            capacidades: vec!["texto".to_string()],
            privacidade_ok: true,
            disponivel: true,
            fixada: false,
            custo_extra: false,
            custo: None,
        }
    }

    fn pt() {
        crate::i18n::set_for_test("pt-BR");
    }

    fn escolher_claude(contas: &[Conta], cotas: &[(String, Cota)], perfil: Perfil) -> EscolhaConta {
        // Reserva manual: fica em 10, sem os fatores dinâmicos.
        let params = ParametrosReserva {
            base: 10,
            ajuste_manual: Some(10),
            direto: false,
            agora_ms: AGORA,
            limite_renovacao_ms: LIMITE_RENOVACAO_PROXIMA_MS,
        };
        escolher_conta_com_reserva(Provedor::Claude, perfil, contas, cotas, params)
    }

    #[test]
    fn escolhe_a_conta_com_mais_folga_acima_da_reserva() {
        pt();
        let contas = [conta("a"), conta("b")];
        let cotas = [par("a", cota(40, 60)), par("b", cota(70, 80))];
        let e = escolher_claude(&contas, &cotas, Perfil::Curto);
        assert_eq!(e.conta.as_deref(), Some("b"), "{e:?}");
        assert!(
            e.motivo.starts_with("Mais saldo acima da reserva"),
            "{}",
            e.motivo
        );
    }

    #[test]
    fn conta_fixada_vence_mesmo_com_menos_folga() {
        pt();
        let mut b = conta("b");
        b.fixada = true;
        let contas = [conta("a"), b];
        let cotas = [par("a", cota(90, 90)), par("b", cota(30, 30))];
        let e = escolher_claude(&contas, &cotas, Perfil::Curto);
        assert_eq!(e.conta.as_deref(), Some("b"), "{e:?}");
        assert!(
            e.motivo.starts_with("Conta fixada por você"),
            "{}",
            e.motivo
        );
    }

    #[test]
    fn conta_fixada_sem_folga_aguarda_e_nao_troca() {
        pt();
        let mut b = conta("b");
        b.fixada = true;
        let contas = [conta("a"), b];
        let cotas = [par("a", cota(90, 90)), par("b", cota(5, 50))];
        let e = escolher_claude(&contas, &cotas, Perfil::Curto);
        assert_eq!(e.conta, None, "{e:?}");
        assert!(e.motivo.contains("Não troco de conta"), "{}", e.motivo);
    }

    #[test]
    fn conta_fixada_com_cota_desconhecida_nao_troca_por_outra() {
        pt();
        let mut b = conta("b");
        b.fixada = true;
        let mut estimada = cota(80, 80);
        estimada.cinco_horas = janela(80, FonteCota::Estimada);
        let contas = [conta("a"), b];
        let cotas = [par("a", cota(90, 90)), par("b", estimada)];
        let e = escolher_claude(&contas, &cotas, Perfil::Curto);
        assert_eq!(e.conta, None, "{e:?}");
        assert!(
            e.motivo.contains("Cota desconhecida: não escolhida"),
            "{}",
            e.motivo
        );
    }

    #[test]
    fn conta_fixada_nao_autorizada_nao_troca() {
        pt();
        let mut b = conta("b");
        b.fixada = true;
        b.disponivel = false;
        let contas = [conta("a"), b];
        let cotas = [par("a", cota(90, 90)), par("b", cota(90, 90))];
        let e = escolher_claude(&contas, &cotas, Perfil::Curto);
        assert_eq!(e.conta, None, "{e:?}");
        assert!(e.motivo.contains("não está autorizada"), "{}", e.motivo);
    }

    #[test]
    fn cota_desconhecida_nunca_e_escolhida_sozinha() {
        pt();
        let mut estimada = cota(90, 90);
        estimada.semanal = janela(90, FonteCota::Estimada);
        let mut desatualizada = cota(90, 90);
        desatualizada.atualizada_ms = AGORA - 16 * MIN;
        for cotas in [
            vec![par("a", estimada.clone())],
            vec![par("a", desatualizada)],
            vec![],
        ] {
            let e = escolher_claude(&[conta("a")], &cotas, Perfil::Longo);
            assert_eq!(e.conta, None, "{e:?}");
            assert!(
                e.motivo.contains("Cota desconhecida: não escolhida"),
                "{}",
                e.motivo
            );
        }
    }

    #[test]
    fn cota_desconhecida_nao_vence_a_conhecida_mesmo_com_mais_folga() {
        pt();
        let mut estimada = cota(95, 95);
        estimada.cinco_horas = janela(95, FonteCota::Desconhecida);
        let contas = [conta("a"), conta("b")];
        let cotas = [par("a", estimada), par("b", cota(30, 30))];
        let e = escolher_claude(&contas, &cotas, Perfil::Curto);
        assert_eq!(e.conta.as_deref(), Some("b"), "{e:?}");
        assert!(
            e.motivo.contains("a: Cota desconhecida: não escolhida"),
            "{}",
            e.motivo
        );
    }

    #[test]
    fn empate_e_estavel_e_nao_depende_da_ordem_da_lista() {
        pt();
        let contas = [conta("b"), conta("a")];
        let cotas = [par("a", cota(60, 60)), par("b", cota(60, 60))];
        let ida = escolher_claude(&contas, &cotas, Perfil::Longo);
        let volta = escolher_claude(&[conta("a"), conta("b")], &cotas, Perfil::Longo);
        assert_eq!(ida.conta.as_deref(), Some("a"));
        assert_eq!(ida, volta);
    }

    #[test]
    fn custo_conhecido_sai_na_frente_no_empate_de_folga() {
        pt();
        let mut b = conta("b");
        b.custo = Some(1);
        let contas = [conta("a"), b];
        let cotas = [par("a", cota(60, 60)), par("b", cota(60, 60))];
        let e = escolher_claude(&contas, &cotas, Perfil::Curto);
        assert_eq!(e.conta.as_deref(), Some("b"), "{e:?}");
    }

    #[test]
    fn sem_conta_autorizada_devolve_nenhuma_com_motivo() {
        pt();
        let mut desligada = conta("a");
        desligada.disponivel = false;
        let mut outro_provedor = conta("b");
        outro_provedor.provedor = Provedor::Grok;
        let cotas = [par("a", cota(90, 90)), par("b", cota(90, 90))];
        for contas in [vec![], vec![desligada.clone()], vec![outro_provedor]] {
            let e = escolher_claude(&contas, &cotas, Perfil::Curto);
            assert_eq!(e.conta, None, "{e:?}");
            assert!(
                e.motivo.starts_with("Nenhuma conta autorizada para Claude"),
                "{}",
                e.motivo
            );
        }
    }

    #[test]
    fn reserva_base_bloqueia_conta_que_nao_passa_dela() {
        pt();
        let contas = [conta("a")];
        let cotas = [par("a", cota(10, 90))];
        let e = escolher_claude(&contas, &cotas, Perfil::Curto);
        assert_eq!(e.conta, None, "{e:?}");
        assert!(
            e.motivo.contains("margem acima da reserva de 10"),
            "{}",
            e.motivo
        );
    }

    #[test]
    fn so_cobranca_adicional_aguarda_sem_escolher() {
        pt();
        let mut a = conta("a");
        a.custo_extra = true;
        let e = escolher_claude(&[a], &[par("a", cota(90, 90))], Perfil::Curto);
        assert_eq!(e.conta, None, "{e:?}");
        assert!(
            e.motivo.contains("cobrança adicional não autorizada"),
            "{}",
            e.motivo
        );
    }

    #[test]
    fn perfil_curto_e_longo_podem_escolher_contas_diferentes() {
        pt();
        let contas = [conta("a"), conta("b")];
        // a: 5 h com 40, semana com 90. b: 5 h com 70, semana com 30 (reserva 10 nas duas).
        let cotas = [par("a", cota(40, 90)), par("b", cota(70, 30))];
        assert_eq!(
            escolher_claude(&contas, &cotas, Perfil::Curto)
                .conta
                .as_deref(),
            Some("b")
        );
        assert_eq!(
            escolher_claude(&contas, &cotas, Perfil::Longo)
                .conta
                .as_deref(),
            Some("a")
        );
    }

    #[test]
    fn perfil_so_aceita_curto_e_longo() {
        assert_eq!(Perfil::de_nome("curto"), Some(Perfil::Curto));
        assert_eq!(Perfil::de_nome("longo"), Some(Perfil::Longo));
        for ruim in ["Curto", "short", "", "longo "] {
            assert_eq!(Perfil::de_nome(ruim), None, "{ruim:?}");
        }
    }
}
