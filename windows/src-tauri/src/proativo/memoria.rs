// A memória pessoal (AP05a): o que o Lumen pode lembrar, de onde veio, por quanto tempo, e como o
// dono corrige ou esquece. **Núcleo puro**: sem disco, sem cifra, sem rede e sem relógio do
// sistema. Quem chama passa `agora_ms` e o consentimento da fonte. A única E/S fica depois das
// regras, na seção de armazenamento (`Cofre`), como em `silencio.rs`.
//
// Regras centrais:
// - aprender exige `aprendizado` da fonte; consultar é outra permissão (`pode_aprender`);
// - modo privado bloqueia antes de qualquer gravação: nada fica pendente, nada entra no estado;
// - cada período privado fica guardado como intervalo `[início, fim]` (só instantes). Item com
//   instante dentro de um período não entra depois, nem por evento atrasado, nem por restauração;
// - o mesmo `id_evento` reprocessado é `Repetido` e não conta como outro dia;
// - pedido explícito lembra de imediato (Declarado, Diaria no mínimo);
// - inferência só vira Permanente com recorrência em dias distintos (`recorrente`, limiar 3);
//   sensível ou ambígua exige `confirmar` antes de virar permanente;
// - correção explícita prevalece: inferência em conflito é bloqueada, nunca a substitui;
// - `esquecer` fica guardado no próprio estado. `restaurar` e `reconstruir_indice` nunca trazem de
//   volta item esquecido, nem vindo de um resumo antigo;
// - a fonte original não é tocada: este módulo não tem acesso a ela.
//
// Dias distintos de recorrência usam `em_ms` em UTC (`dia_de`). Só a chave de consolidação diária
// é o dia local (`dia_local`), e quem chama a passa (AP05a.2, ciclo do app).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::tasks::model::local_parts_at;

/// Um dia em milissegundos.
pub const DIA_MS: i64 = 86_400_000;
/// Janela de validade para inferências recorrentes aguardando confirmação do dono (14 dias).
pub const VALIDEZ_CONFIRMACAO_MS: i64 = 14 * DIA_MS;
/// Janela de validade para um evento único relevante aguardando confirmação do dono (7 dias).
pub const VALIDEZ_RELEVANTE_MS: i64 = 7 * DIA_MS;
/// Motivo de bloqueio quando outra inferência do mesmo assunto ainda tem mais ou igual recorrência.
pub const MOTIVO_CONFLITO_RIVAL: &str = "inferência em conflito com outra mais recorrente";
/// Dias distintos a partir dos quais um padrão é recorrente.
pub const LIMITE_RECORRENCIA: u32 = 3;
/// Certeza perdida por consolidação diária em inferência com mais de `IDADE_DECAIMENTO_DIAS`.
const DECAIMENTO: u8 = 10;
const IDADE_DECAIMENTO_DIAS: i64 = 7;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Origem {
    Declarado,
    Inferido,
}

/// Ordem de força: `Temporaria < Diaria < Permanente`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Duracao {
    Temporaria,
    Diaria,
    Permanente,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Memoria {
    pub id: String,
    pub fonte: String,
    pub categoria: String,
    /// Pessoa ou assunto a que a memória se refere.
    pub sujeito: String,
    pub valor: String,
    pub origem: Origem,
    pub duracao: Duracao,
    pub criada_ms: i64,
    pub valida_ate_ms: Option<i64>,
    /// 0 a 100.
    pub certeza: u8,
    pub sensivel: bool,
    pub ambigua: bool,
    pub confirmada: bool,
    pub correcao_explicita: bool,
    /// Dias distintos em que o padrão apareceu (1 para pedido ou fato isolado).
    pub dias_distintos: u32,
}

/// Permissões de uma fonte. Consultar e aprender são coisas diferentes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Consentimento {
    pub consulta: bool,
    pub aprendizado: bool,
}

/// Só o consentimento para aprender conta. Fonte só para consulta não gera memória derivada.
pub fn pode_aprender(c: &Consentimento) -> bool {
    c.aprendizado
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Evento {
    pub id_evento: String,
    pub fonte: String,
    pub categoria: String,
    pub sujeito: String,
    pub valor: String,
    pub em_ms: i64,
    /// O dono pediu para lembrar.
    pub pedido_explicito: bool,
    pub sensivel: bool,
    pub ambigua: bool,
    /// Evento único relevante: fica como Diaria por 7 dias aguardando confirmação.
    pub relevante: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resultado {
    Aprendeu,
    Repetido,
    Bloqueado(String),
}

/// Dias em que um padrão apareceu, por (sujeito, categoria, valor). Sobrevive à expiração das
/// memórias, para que a recorrência seja contada por dias e não por vida de um registro.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Contagem {
    pub sujeito: String,
    pub categoria: String,
    pub valor: String,
    pub dias: Vec<i64>,
}

/// Critério de esquecimento. Campos vazios não restringem. Pelo menos um campo é obrigatório.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Esquecido {
    pub sujeito: Option<String>,
    pub fonte: Option<String>,
    /// Instantes inclusivos, em ms.
    pub periodo: Option<(i64, i64)>,
    pub assunto: Option<String>,
}

/// Um período em que o modo privado ficou ligado. Só instantes, nenhum conteúdo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Periodo {
    pub inicio_ms: i64,
    /// `None`: o período ainda está em curso.
    pub fim_ms: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Estado {
    pub memorias: Vec<Memoria>,
    pub esquecidos: Vec<Esquecido>,
    pub ids_vistos: Vec<String>,
    pub contagem_dias: Vec<Contagem>,
    /// Dia da última consolidação (chave de `dia_local` no ciclo do app). Evita consolidar duas
    /// vezes no mesmo dia, inclusive depois de reabrir o arquivo.
    pub consolidado_dia: Option<i64>,
    /// Períodos em que o modo privado esteve ligado. Ausente no arquivo antigo = nenhum.
    #[serde(default)]
    pub periodos_privados: Vec<Periodo>,
    /// Fontes com aprendizado inferido desligado pelo dono (`id -> true`). Ausente = pode aprender.
    #[serde(default)]
    pub fontes_sem_aprendizado: BTreeMap<String, bool>,
}

/// Consentimento efetivo de uma fonte segundo o estado cifrado. Ausente no mapa = pode aprender.
pub fn consentimento_da_fonte(estado: &Estado, fonte: &str) -> Consentimento {
    let bloqueada = estado
        .fontes_sem_aprendizado
        .get(fonte)
        .copied()
        .unwrap_or(false);
    Consentimento {
        consulta: true,
        aprendizado: !bloqueada,
    }
}

/// Liga ou desliga o aprendizado inferido de uma fonte. Devolve `true` se o estado mudou.
pub fn definir_aprendizado_fonte(estado: &mut Estado, fonte: &str, aprendizado: bool) -> bool {
    let atual = pode_aprender(&consentimento_da_fonte(estado, fonte));
    if atual == aprendizado {
        return false;
    }
    if aprendizado {
        estado.fontes_sem_aprendizado.remove(fonte);
    } else {
        estado
            .fontes_sem_aprendizado
            .insert(fonte.to_string(), true);
    }
    true
}

/// Uma linha do painel: origem e tipo do aprendizado, e o motivo de uso.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Linha {
    pub id: String,
    pub origem: Origem,
    pub tipo: Duracao,
    pub motivo_de_uso: String,
}

pub fn recorrente(dias_distintos: u32) -> bool {
    dias_distintos >= LIMITE_RECORRENCIA
}

/// Sensível ou ambígua exige confirmação. Declarado pode ser permanente. Inferido exige recorrência
/// ou confirmação explícita de um evento relevante (`Diaria` já confirmada).
pub fn pode_ser_permanente(m: &Memoria) -> bool {
    if (m.sensivel || m.ambigua) && !m.confirmada {
        return false;
    }
    match m.origem {
        Origem::Declarado => true,
        Origem::Inferido => {
            recorrente(m.dias_distintos) || (m.duracao >= Duracao::Diaria && m.confirmada)
        }
    }
}

fn dia_de(em_ms: i64) -> i64 {
    em_ms.div_euclid(DIA_MS)
}

fn mesmo_texto(a: &str, b: &str) -> bool {
    crate::text_fold::fold_pt_search(a.trim()) == crate::text_fold::fold_pt_search(b.trim())
}

/// O critério casa com (pessoa, fonte, instante, assunto)? Campo ausente não restringe.
/// Pessoa e assunto casam sem diferenciar maiúsculas nem acentos.
fn casa(k: &Esquecido, sujeito: &str, fonte: &str, em_ms: i64, categoria: &str) -> bool {
    k.sujeito.as_deref().is_none_or(|s| mesmo_texto(s, sujeito))
        && k.fonte.as_deref().is_none_or(|f| f == fonte)
        && k.periodo
            .is_none_or(|(ini, fim)| ini <= em_ms && em_ms <= fim)
        && k.assunto
            .as_deref()
            .is_none_or(|a| mesmo_texto(a, categoria))
}

fn esquecida(esquecidos: &[Esquecido], m: &Memoria) -> bool {
    esquecidos
        .iter()
        .any(|k| casa(k, &m.sujeito, &m.fonte, m.criada_ms, &m.categoria))
}

/// Há um período privado em curso (o modo privado está ligado, segundo o registro da memória).
pub fn privado_em_curso(estado: &Estado) -> bool {
    estado.periodos_privados.iter().any(|p| p.fim_ms.is_none())
}

/// O instante cai dentro de algum período privado (em curso ou já fechado)? Limites inclusivos.
pub fn em_periodo_privado(estado: &Estado, em_ms: i64) -> bool {
    estado
        .periodos_privados
        .iter()
        .any(|p| em_ms >= p.inicio_ms && p.fim_ms.is_none_or(|fim| em_ms <= fim))
}

/// Registra o começo ou o fim de um período privado. Ligar com um período já em curso, ou desligar
/// sem nenhum, não muda nada. Devolve `true` se o estado mudou.
pub fn marcar_privado(estado: &mut Estado, ligado: bool, agora_ms: i64) -> bool {
    let aberto = privado_em_curso(estado);
    if ligado && !aberto {
        estado.periodos_privados.push(Periodo {
            inicio_ms: agora_ms,
            fim_ms: None,
        });
        return true;
    }
    if !ligado && aberto {
        if let Some(p) = estado
            .periodos_privados
            .iter_mut()
            .find(|p| p.fim_ms.is_none())
        {
            p.fim_ms = Some(agora_ms.max(p.inicio_ms));
        }
        return true;
    }
    false
}

fn tem_correcao(estado: &Estado, sujeito: &str, categoria: &str) -> bool {
    estado
        .memorias
        .iter()
        .any(|m| m.correcao_explicita && m.sujeito == sujeito && m.categoria == categoria)
}

fn certeza_inferida(dias: u32) -> u8 {
    (30 + 20 * dias.saturating_sub(1)).min(100) as u8
}

fn nova(
    ev: &Evento,
    id: String,
    origem: Origem,
    duracao: Duracao,
    certeza: u8,
    valida_ate_ms: Option<i64>,
    dias: u32,
) -> Memoria {
    Memoria {
        id,
        fonte: ev.fonte.clone(),
        categoria: ev.categoria.clone(),
        sujeito: ev.sujeito.clone(),
        valor: ev.valor.clone(),
        origem,
        duracao,
        criada_ms: ev.em_ms,
        valida_ate_ms,
        certeza,
        sensivel: ev.sensivel,
        ambigua: ev.ambigua,
        confirmada: false,
        correcao_explicita: false,
        dias_distintos: dias,
    }
}

/// Registra um evento. Ordem: privado, consentimento, período privado, repetição, depois pedido ou
/// inferência. Privado, sem consentimento ou com instante em período privado não gravam nada, nem o
/// id do evento.
pub fn registrar_evento(
    estado: &mut Estado,
    ev: &Evento,
    consent: &Consentimento,
    privado: bool,
    agora_ms: i64,
) -> Resultado {
    if privado {
        return Resultado::Bloqueado("modo privado: nada é aprendido nem guardado".to_string());
    }
    if !pode_aprender(consent) {
        return Resultado::Bloqueado("fonte sem permissão para aprender".to_string());
    }
    if em_periodo_privado(estado, ev.em_ms) {
        return Resultado::Bloqueado(
            "instante dentro de um período privado: nada é importado".to_string(),
        );
    }
    if estado.ids_vistos.contains(&ev.id_evento) {
        return Resultado::Repetido;
    }
    estado.ids_vistos.push(ev.id_evento.clone());
    if ev.pedido_explicito {
        return pedido(estado, ev);
    }
    if estado
        .esquecidos
        .iter()
        .any(|k| casa(k, &ev.sujeito, &ev.fonte, ev.em_ms, &ev.categoria))
    {
        return Resultado::Bloqueado("assunto esquecido pelo dono".to_string());
    }
    match inferir(estado, ev, agora_ms) {
        Ok(()) => Resultado::Aprendeu,
        Err(motivo) => Resultado::Bloqueado(motivo),
    }
}

/// Pedido explícito: lembra de imediato, como Declarado e Diaria. Substitui inferências do mesmo
/// assunto. Não passa por cima de uma correção explícita.
fn pedido(estado: &mut Estado, ev: &Evento) -> Resultado {
    if tem_correcao(estado, &ev.sujeito, &ev.categoria) {
        return Resultado::Bloqueado(
            "já há correção sua para este assunto; corrija por ela".to_string(),
        );
    }
    estado.memorias.retain(|m| {
        !(m.origem == Origem::Inferido && m.sujeito == ev.sujeito && m.categoria == ev.categoria)
    });
    estado.memorias.push(nova(
        ev,
        format!("pedido:{}", ev.id_evento),
        Origem::Declarado,
        Duracao::Diaria,
        90,
        Some(ev.em_ms + DIA_MS),
        1,
    ));
    Resultado::Aprendeu
}

/// Inferência a partir de um evento sem pedido. Conta o dia distinto; uma inferência só substitui
/// outra do mesmo assunto se tiver mais dias distintos. Empate ou menos é `Err`.
pub fn inferir(estado: &mut Estado, ev: &Evento, agora_ms: i64) -> Result<(), String> {
    if tem_correcao(estado, &ev.sujeito, &ev.categoria) {
        return Err("correção explícita prevalece sobre a inferência".to_string());
    }
    let dia = dia_de(ev.em_ms);
    let i =
        match estado.contagem_dias.iter().position(|c| {
            c.sujeito == ev.sujeito && c.categoria == ev.categoria && c.valor == ev.valor
        }) {
            Some(i) => i,
            None => {
                estado.contagem_dias.push(Contagem {
                    sujeito: ev.sujeito.clone(),
                    categoria: ev.categoria.clone(),
                    valor: ev.valor.clone(),
                    dias: Vec::new(),
                });
                estado.contagem_dias.len() - 1
            }
        };
    if !estado.contagem_dias[i].dias.contains(&dia) {
        estado.contagem_dias[i].dias.push(dia);
    }
    let dias = estado.contagem_dias[i].dias.len() as u32;

    let mesmo_assunto_outro_valor = |m: &Memoria| {
        m.origem == Origem::Inferido
            && m.sujeito == ev.sujeito
            && m.categoria == ev.categoria
            && m.valor != ev.valor
    };
    let rival = estado
        .memorias
        .iter()
        .filter(|m| mesmo_assunto_outro_valor(m))
        .map(|m| m.dias_distintos)
        .max();
    if rival.is_some_and(|d| d >= dias) {
        return Err(MOTIVO_CONFLITO_RIVAL.to_string());
    }
    // Se a inferência rival já foi confirmada pelo dono, mantém ativa para consulta até o dono
    // confirmar explicitamente a nova candidata; se ainda não foi confirmada, substitui direto.
    estado
        .memorias
        .retain(|m| !(mesmo_assunto_outro_valor(m) && !m.confirmada));

    let pos = estado.memorias.iter().position(|m| {
        m.origem == Origem::Inferido
            && m.sujeito == ev.sujeito
            && m.categoria == ev.categoria
            && m.valor == ev.valor
    });
    let i = match pos {
        Some(i) => i,
        None => {
            estado.memorias.push(nova(
                ev,
                format!("inf:{}/{}/{}", ev.sujeito, ev.categoria, ev.valor),
                Origem::Inferido,
                Duracao::Temporaria,
                30,
                None,
                0,
            ));
            estado.memorias.len() - 1
        }
    };
    let m = &mut estado.memorias[i];
    let relevante = ev.relevante || m.duracao >= Duracao::Diaria;
    m.dias_distintos = dias;
    m.certeza = certeza_inferida(dias);
    m.sensivel |= ev.sensivel;
    m.ambigua |= ev.ambigua;
    if recorrente(dias) && pode_ser_permanente(m) {
        m.duracao = Duracao::Permanente;
        m.valida_ate_ms = None;
    } else if recorrente(dias) {
        m.duracao = Duracao::Diaria;
        m.valida_ate_ms = Some(agora_ms + VALIDEZ_CONFIRMACAO_MS);
    } else if relevante {
        if m.confirmada && pode_ser_permanente(m) {
            m.duracao = Duracao::Permanente;
            m.valida_ate_ms = None;
        } else {
            m.duracao = Duracao::Diaria;
            m.valida_ate_ms = Some(agora_ms + VALIDEZ_RELEVANTE_MS);
        }
    } else {
        m.duracao = Duracao::Temporaria;
        m.valida_ate_ms = Some(agora_ms + DIA_MS);
    }
    Ok(())
}

/// Confirmação do dono. Se a memória puder ser permanente agora, vira Permanente.
/// Ao confirmar uma inferência, substitui qualquer outra inferência anterior do mesmo assunto/categoria.
/// Devolve `false` se o id não existir.
pub fn confirmar(estado: &mut Estado, id: &str) -> bool {
    let confirmada_info = match estado.memorias.iter_mut().find(|m| m.id == id) {
        Some(m) => {
            m.confirmada = true;
            if pode_ser_permanente(m) {
                m.duracao = Duracao::Permanente;
                m.valida_ate_ms = None;
            }
            Some((m.origem, m.sujeito.clone(), m.categoria.clone()))
        }
        None => None,
    };
    let Some((origem, sujeito, categoria)) = confirmada_info else {
        return false;
    };
    if origem == Origem::Inferido {
        estado.memorias.retain(|m| {
            !(m.origem == Origem::Inferido
                && m.sujeito == sujeito
                && m.categoria == categoria
                && m.id != id)
        });
    }
    true
}

/// Correção explícita do dono. Substitui o que havia no mesmo assunto e prevalece sobre inferências.
/// Se algo sensível havia ali, a correção continua sensível. Com o modo privado ligado (ou com o
/// instante num período privado), recusa e não muda nada.
pub fn aplicar_correcao(
    estado: &mut Estado,
    sujeito: &str,
    categoria: &str,
    novo_valor: &str,
    agora_ms: i64,
    privado: bool,
) -> Result<(), String> {
    if privado || em_periodo_privado(estado, agora_ms) {
        return Err("modo privado: a correção não é guardada agora".to_string());
    }
    let era_sensivel = estado
        .memorias
        .iter()
        .any(|m| m.sujeito == sujeito && m.categoria == categoria && m.sensivel);
    estado
        .memorias
        .retain(|m| !(m.sujeito == sujeito && m.categoria == categoria));
    estado
        .contagem_dias
        .retain(|c| !(c.sujeito == sujeito && c.categoria == categoria));
    estado.memorias.push(Memoria {
        id: format!("corr:{sujeito}/{categoria}@{agora_ms}"),
        fonte: "correcao-do-dono".to_string(),
        categoria: categoria.to_string(),
        sujeito: sujeito.to_string(),
        valor: novo_valor.to_string(),
        origem: Origem::Declarado,
        duracao: Duracao::Permanente,
        criada_ms: agora_ms,
        valida_ate_ms: None,
        certeza: 100,
        sensivel: era_sensivel,
        ambigua: false,
        confirmada: true,
        correcao_explicita: true,
        dias_distintos: 1,
    });
    Ok(())
}

/// Esquece tudo que casa com o critério e guarda o critério. Devolve quantas memórias saíram.
/// Critério vazio ou período invertido é recusado.
/// As contagens do assunto também zeram. Sem pessoa nem assunto, zera todas (conservador).
pub fn esquecer(estado: &mut Estado, mut criterio: Esquecido) -> Result<usize, String> {
    criterio.sujeito = criterio
        .sujeito
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    criterio.fonte = criterio
        .fonte
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    criterio.assunto = criterio
        .assunto
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some((ini, fim)) = criterio.periodo {
        if ini > fim {
            return Err("período inválido: o início deve ser anterior ao fim".to_string());
        }
    }
    if criterio.sujeito.is_none()
        && criterio.fonte.is_none()
        && criterio.periodo.is_none()
        && criterio.assunto.is_none()
    {
        return Err("critério vazio: informe pessoa, fonte, período ou assunto".to_string());
    }
    let antes = estado.memorias.len();
    estado
        .memorias
        .retain(|m| !casa(&criterio, &m.sujeito, &m.fonte, m.criada_ms, &m.categoria));
    estado.contagem_dias.retain(|c| {
        !(criterio
            .sujeito
            .as_deref()
            .is_none_or(|s| mesmo_texto(s, &c.sujeito))
            && criterio
                .assunto
                .as_deref()
                .is_none_or(|a| mesmo_texto(a, &c.categoria)))
    });
    if !estado.esquecidos.contains(&criterio) {
        estado.esquecidos.push(criterio);
    }
    Ok(antes - estado.memorias.len())
}

/// Refaz o índice a partir de memórias antigas, sem o que foi esquecido e sem duplicatas.
#[cfg(test)]
pub fn reconstruir_indice(estado: &Estado, memorias_antigas: &[Memoria]) -> Vec<Memoria> {
    let mut indice: Vec<Memoria> = Vec::new();
    for m in memorias_antigas {
        if esquecida(&estado.esquecidos, m)
            || em_periodo_privado(estado, m.criada_ms)
            || indice.iter().any(|x| x.id == m.id)
        {
            continue;
        }
        indice.push(m.clone());
    }
    indice
}

/// Devolve memórias de um backup ou resumo antigo. Nunca traz item esquecido, nem duplicata, nem
/// nada de um assunto que tenha correção explícita, nem item com instante em período privado, nem
/// inferência de fonte atualmente desligada. Com o modo privado ligado, não traz nada. Devolve
/// quantas entraram.
#[cfg(test)]
pub fn restaurar(estado: &mut Estado, backup: &[Memoria], privado: bool) -> usize {
    if privado {
        return 0;
    }
    let mut entradas = 0;
    for m in backup {
        if esquecida(&estado.esquecidos, m)
            || em_periodo_privado(estado, m.criada_ms)
            || estado.memorias.iter().any(|x| x.id == m.id)
            || tem_correcao(estado, &m.sujeito, &m.categoria)
            || (m.origem == Origem::Inferido
                && !pode_aprender(&consentimento_da_fonte(estado, &m.fonte)))
        {
            continue;
        }
        estado.memorias.push(m.clone());
        entradas += 1;
    }
    entradas
}

fn mesma_chave(a: &Memoria, b: &Memoria) -> bool {
    a.sujeito == b.sujeito
        && a.categoria == b.categoria
        && a.valor == b.valor
        && a.origem == b.origem
        && a.correcao_explicita == b.correcao_explicita
}

/// Funde duplicatas. Fica com a mais recente. Preserva o mais protetor: sensível e ambígua se
/// alguma for; confirmada só se as duas forem; expiração só se as duas expirarem.
fn fundir(a: Memoria, b: Memoria) -> Memoria {
    let (mut base, outra) = if a.criada_ms >= b.criada_ms {
        (a, b)
    } else {
        (b, a)
    };
    base.certeza = base.certeza.max(outra.certeza);
    base.sensivel |= outra.sensivel;
    base.ambigua |= outra.ambigua;
    base.confirmada &= outra.confirmada;
    base.dias_distintos = base.dias_distintos.max(outra.dias_distintos);
    base.duracao = base.duracao.max(outra.duracao);
    base.valida_ate_ms = match (base.valida_ate_ms, outra.valida_ate_ms) {
        (Some(x), Some(y)) => Some(x.max(y)),
        _ => None,
    };
    base
}

/// Dia local (AAAAMMDD) de `agora_ms` no fuso `zone`. É a chave de "uma vez por dia" do ciclo.
pub fn dia_local(agora_ms: i64, zone: &str) -> i64 {
    let (ano, mes, dia, _, _) = local_parts_at(agora_ms, zone);
    ano * 10_000 + mes * 100 + dia
}

/// Consolidação diária pelo ciclo do app: roda uma vez para cada `dia` (ver `dia_local`). Se
/// `consolidado_dia` já é esse dia, não muda nada e devolve `false`.
pub fn consolidar_do_dia(estado: &mut Estado, agora_ms: i64, dia: i64) -> bool {
    if estado.consolidado_dia == Some(dia) {
        return false;
    }
    consolidar_no_dia(estado, agora_ms, dia);
    true
}

/// Consolidação diária: expira, respeita exclusões e correções, decai inferências antigas, funde
/// duplicatas e corta permanências que não são mais permitidas.
/// O decaimento roda uma vez por dia. Chamadas repetidas no mesmo dia não decaem de novo.
/// O dia é o UTC de `agora_ms`; o ciclo do app usa `consolidar_do_dia` com o dia local.
#[cfg(test)]
pub fn consolidar_dia(estado: &mut Estado, agora_ms: i64) {
    consolidar_no_dia(estado, agora_ms, dia_de(agora_ms));
}

fn consolidar_no_dia(estado: &mut Estado, agora_ms: i64, hoje: i64) {
    let primeira_do_dia = estado.consolidado_dia != Some(hoje);

    estado
        .memorias
        .retain(|m| m.valida_ate_ms.is_none_or(|v| agora_ms < v));

    let esquecidos = &estado.esquecidos;
    estado.memorias.retain(|m| !esquecida(esquecidos, m));

    if primeira_do_dia {
        for m in estado.memorias.iter_mut() {
            if m.origem == Origem::Inferido
                && agora_ms - m.criada_ms >= IDADE_DECAIMENTO_DIAS * DIA_MS
            {
                m.certeza = m.certeza.saturating_sub(DECAIMENTO);
            }
        }
        estado.consolidado_dia = Some(hoje);
    }

    let corrigidos: Vec<(String, String)> = estado
        .memorias
        .iter()
        .filter(|m| m.correcao_explicita)
        .map(|m| (m.sujeito.clone(), m.categoria.clone()))
        .collect();
    estado.memorias.retain(|m| {
        m.correcao_explicita
            || !corrigidos
                .iter()
                .any(|(s, c)| *s == m.sujeito && *c == m.categoria)
    });

    let antigas = std::mem::take(&mut estado.memorias);
    let mut fundidas: Vec<Memoria> = Vec::with_capacity(antigas.len());
    for m in antigas {
        match fundidas.iter().position(|x| mesma_chave(x, &m)) {
            Some(i) => {
                let base = fundidas.remove(i);
                fundidas.insert(i, fundir(base, m));
            }
            None => fundidas.push(m),
        }
    }
    for m in fundidas.iter_mut() {
        if m.duracao == Duracao::Permanente && !pode_ser_permanente(m) {
            m.duracao = Duracao::Diaria;
            m.valida_ate_ms = Some(agora_ms + DIA_MS);
        }
    }
    estado.memorias = fundidas;
}

fn motivo(m: &Memoria) -> String {
    match (m.origem, m.correcao_explicita) {
        (_, true) => "correção sua; prevalece sobre inferências".to_string(),
        (Origem::Declarado, _) => "você pediu para lembrar".to_string(),
        (Origem::Inferido, _) if recorrente(m.dias_distintos) => {
            format!("padrão em {} dias distintos", m.dias_distintos)
        }
        (Origem::Inferido, _) if m.duracao >= Duracao::Diaria => {
            "evento relevante aguardando sua confirmação".to_string()
        }
        (Origem::Inferido, _) => format!(
            "fato isolado observado em {} dia(s); ainda não é padrão",
            m.dias_distintos
        ),
    }
}

/// O que o painel mostra: origem, tipo e motivo de cada memória viva. Chamar depois de
/// `consolidar_dia`.
pub fn painel(estado: &Estado) -> Vec<Linha> {
    estado
        .memorias
        .iter()
        .filter(|m| !esquecida(&estado.esquecidos, m))
        .map(|m| Linha {
            id: m.id.clone(),
            origem: m.origem,
            tipo: m.duracao,
            motivo_de_uso: motivo(m),
        })
        .collect()
}

/// Memórias ativas para consulta (recall): não esquecidas e não expiradas em `agora_ms`.
pub fn ativas(estado: &Estado, agora_ms: i64) -> Vec<Memoria> {
    estado
        .memorias
        .iter()
        .filter(|m| {
            !esquecida(&estado.esquecidos, m) && m.valida_ate_ms.is_none_or(|v| agora_ms < v)
        })
        .cloned()
        .collect()
}

/// Sincronização só leva o que não é sensível e não foi esquecido. Sensível sai mesmo confirmado:
/// a confirmação libera a permanência local, não a saída para outro lugar.
#[cfg(test)]
pub fn exportavel(estado: &Estado) -> Vec<Memoria> {
    estado
        .memorias
        .iter()
        .filter(|m| !m.sensivel && !esquecida(&estado.esquecidos, m))
        .cloned()
        .collect()
}

/// Verdadeiro se a saída de sincronização não tem nenhuma memória sensível.
#[cfg(test)]
pub fn conteudo_privado_ausente(estado: &Estado) -> bool {
    exportavel(estado).iter().all(|m| !m.sensivel)
}

// ── Armazenamento cifrado (AP05a) ─────────────────────────────────────────────────────────────
//
// Cifra: AES-256-GCM da `ring`, a mesma do armazenamento do WhatsApp pessoal (`whatsapp::store`).
// Nonce aleatório de 96 bits novo a cada gravação; o cabeçalho é dado autenticado.
// Formato do arquivo `memoria.lumen`: `LUMENME1` (8 bytes) | nonce (12) | texto cifrado + tag (16).
// O texto em claro é o JSON de `Estado`.
//
// Chave: 32 bytes aleatórios, criados na primeira vez e guardados só no Credential Manager
// (`proativo-memoria-key`, pelo `secrets`). Nunca em disco, nunca em log.
//
// Regra de bloqueio: se o arquivo existe e a chave falta, não confere ou o arquivo está corrompido,
// o cofre fica bloqueado. Bloqueado não descarta, não sobrescreve e não cria chave nova (uma chave
// nova deixaria o arquivo ilegível para sempre). Só se cria chave quando não há arquivo nenhum.
// A única coisa registrada no log é `LOG_BLOQUEADO`.

/// Cabeçalho do arquivo e dado autenticado da cifra: formato e versão.
const MAGIC: &[u8; 8] = b"LUMENME1";
/// Nome da entrada no Credential Manager (`secrets::PROATIVO_INTERNAL_KEYS`).
pub const CHAVE_NOME: &str = "proativo-memoria-key";
/// Nome do arquivo cifrado, no diretório do pró-ativo.
pub const ARQUIVO: &str = "memoria.lumen";
/// A única linha de log deste módulo. Não traz conteúdo nem chave.
pub const LOG_BLOQUEADO: &str = "proativo: memória bloqueada";

/// Confere cabeçalho e tamanho mínimo de um arquivo `memoria.lumen` (magic + nonce + tag GCM).
pub fn parece_arquivo_valido(bytes: &[u8]) -> bool {
    bytes.len() >= MAGIC.len() + crate::sealed_store::NONCE_LEN + 16 && bytes.starts_with(MAGIC)
}

/// Decifra um arquivo `memoria.lumen` (ex.: backup) usando a chave vinda de `fonte`.
pub fn decifrar_estado(bytes: &[u8], fonte: &dyn FonteDeChave) -> Option<Estado> {
    let chave = fonte.ler().ok().flatten()?;
    let plain = crate::sealed_store::open_sealed(MAGIC, &chave, bytes)?;
    serde_json::from_slice(&plain).ok()
}

/// De onde vem a chave da memória. Produção: Credential Manager. Testes: memória.
pub trait FonteDeChave {
    /// `Ok(Some)`: a chave guardada. `Ok(None)`: o cofre diz com certeza que não há chave.
    /// `Err`: cofre trancado, indisponível ou com um valor que não é chave.
    fn ler(&self) -> Result<Option<[u8; 32]>, String>;
    /// Guarda a chave.
    fn guardar(&self, chave: &[u8; 32]) -> Result<(), String>;
}

/// A chave no Credential Manager, pelo `secrets`. Nada disto vai a log.
pub struct CredentialManager;

impl FonteDeChave for CredentialManager {
    fn ler(&self) -> Result<Option<[u8; 32]>, String> {
        match crate::secrets::read_internal(CHAVE_NOME)? {
            None => Ok(None),
            Some(hex) => crate::sealed_store::decode_key(&hex)
                .map(Some)
                .ok_or_else(|| "chave guardada inválida".to_string()),
        }
    }

    fn guardar(&self, chave: &[u8; 32]) -> Result<(), String> {
        crate::secrets::set_internal(CHAVE_NOME, &crate::sealed_store::encode_key(chave))
    }
}

/// A memória aberta. Sem `estado` (`None`) o cofre está bloqueado: quem chama não pode tratar isso
/// como "vazio", e `gravar` recusa. Sem `derive(Debug)`, para a chave não sair em log por acidente.
pub struct Cofre {
    caminho: PathBuf,
    chave: Option<[u8; 32]>,
    estado: Option<Estado>,
}

impl Cofre {
    /// Abre a memória do app (diretório do pró-ativo, Credential Manager).
    pub fn abrir_do_app() -> Cofre {
        Cofre::abrir(&super::estado::dir(), &CredentialManager)
    }

    /// Abre a memória de `dir`. Ver o cabeçalho da seção para as regras de bloqueio.
    pub fn abrir(dir: &Path, fonte: &dyn FonteDeChave) -> Cofre {
        Cofre::abrir_com(dir, fonte, &|m: &str| crate::log::line(m))
    }

    /// Como `abrir`, com o registro de log injetado (os testes conferem o que foi registrado).
    pub fn abrir_com(dir: &Path, fonte: &dyn FonteDeChave, registro: &dyn Fn(&str)) -> Cofre {
        let caminho = dir.join(ARQUIVO);
        let bloqueado = |caminho: PathBuf| {
            registro(LOG_BLOQUEADO);
            Cofre {
                caminho,
                chave: None,
                estado: None,
            }
        };
        let bytes = match std::fs::read(&caminho) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => return bloqueado(caminho),
        };
        match bytes {
            None => match chave_sem_arquivo(fonte) {
                Some(chave) => Cofre {
                    caminho,
                    chave: Some(chave),
                    estado: Some(Estado::default()),
                },
                None => bloqueado(caminho),
            },
            Some(bytes) => {
                let aberto = fonte.ler().ok().flatten().and_then(|chave| {
                    let plain = crate::sealed_store::open_sealed(MAGIC, &chave, &bytes)?;
                    let estado: Estado = serde_json::from_slice(&plain).ok()?;
                    Some((chave, estado))
                });
                match aberto {
                    Some((chave, estado)) => Cofre {
                        caminho,
                        chave: Some(chave),
                        estado: Some(estado),
                    },
                    None => bloqueado(caminho),
                }
            }
        }
    }

    /// O estado, quando o cofre abriu. `None`: bloqueado.
    pub fn estado(&self) -> Option<&Estado> {
        self.estado.as_ref()
    }

    /// O estado para alterar. Só vale para `gravar` se o cofre estiver aberto.
    pub fn estado_mut(&mut self) -> Option<&mut Estado> {
        self.estado.as_mut()
    }

    #[cfg(test)]
    pub fn bloqueado(&self) -> bool {
        self.estado.is_none()
    }

    /// Grava o arquivo inteiro de novo, por temporário e troca. Recusa se o cofre estiver bloqueado.
    pub fn gravar(&self) -> Result<(), String> {
        let (Some(chave), Some(estado)) = (self.chave, self.estado.as_ref()) else {
            return Err("memória bloqueada".to_string());
        };
        let plain = serde_json::to_vec(estado).map_err(|e| e.to_string())?;
        let cifrado =
            crate::sealed_store::seal(MAGIC, &chave, &plain).ok_or("cifra indisponível")?;
        let dir = self.caminho.parent().ok_or("sem pasta para a memória")?;
        crate::platform::ensure_private_dir(dir).map_err(|e| e.to_string())?;
        crate::tasks::store::write_atomic(&self.caminho, &cifrado)
    }
}

/// Sem arquivo: usa a chave guardada ou cria uma nova e confere que o cofre a devolve.
fn chave_sem_arquivo(fonte: &dyn FonteDeChave) -> Option<[u8; 32]> {
    crate::sealed_store::load_or_create_key_with(|| fonte.ler(), |chave| fonte.guardar(chave))
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_800_000_000_000;
    const UMA_HORA: i64 = 3_600_000;
    const APRENDE: Consentimento = Consentimento {
        consulta: true,
        aprendizado: true,
    };
    const SO_LEITURA: Consentimento = Consentimento {
        consulta: true,
        aprendizado: false,
    };

    fn ev(id: &str, sujeito: &str, categoria: &str, valor: &str, em_ms: i64) -> Evento {
        Evento {
            id_evento: id.to_string(),
            fonte: "fonte-sintetica".to_string(),
            categoria: categoria.to_string(),
            sujeito: sujeito.to_string(),
            valor: valor.to_string(),
            em_ms,
            pedido_explicito: false,
            sensivel: false,
            ambigua: false,
            relevante: false,
        }
    }

    fn pedido_de(id: &str, sujeito: &str, categoria: &str, valor: &str, em_ms: i64) -> Evento {
        let mut e = ev(id, sujeito, categoria, valor, em_ms);
        e.pedido_explicito = true;
        e
    }

    fn reg(estado: &mut Estado, e: &Evento, agora_ms: i64) -> Resultado {
        registrar_evento(estado, e, &APRENDE, false, agora_ms)
    }

    fn por_sujeito<'a>(estado: &'a Estado, sujeito: &str) -> Option<&'a Memoria> {
        estado.memorias.iter().find(|m| m.sujeito == sujeito)
    }

    fn so_pessoa(sujeito: &str) -> Esquecido {
        Esquecido {
            sujeito: Some(sujeito.to_string()),
            ..Default::default()
        }
    }

    #[test]
    fn exclusao_sobrevive_a_reinicio_reindexacao_e_consolidacao() {
        let mut e = Estado::default();
        reg(
            &mut e,
            &pedido_de("p1", "Ana", "contato", "prefere manhã", T0),
            T0,
        );
        reg(
            &mut e,
            &pedido_de("p2", "Bruno", "contato", "prefere tarde", T0),
            T0,
        );
        assert_eq!(esquecer(&mut e, so_pessoa("Ana")), Ok(1));

        // Reinício: o estado sai e volta por serialização, sem disco.
        let salvo = serde_json::to_string(&e).unwrap();
        let mut reiniciado: Estado = serde_json::from_str(&salvo).unwrap();
        consolidar_dia(&mut reiniciado, T0 + UMA_HORA);

        let r = reg(
            &mut reiniciado,
            &ev("i1", "Ana", "contato", "prefere noite", T0 + UMA_HORA),
            T0 + UMA_HORA,
        );
        assert!(matches!(r, Resultado::Bloqueado(_)));
        assert!(reiniciado.memorias.iter().all(|m| m.sujeito != "Ana"));
        assert!(por_sujeito(&reiniciado, "Bruno").is_some());
    }

    #[test]
    fn sem_consentimento_para_aprender_nao_gera_memoria() {
        let mut e = Estado::default();
        let antes = e.clone();
        let sem = Consentimento::default();
        assert!(!pode_aprender(&sem));

        let r1 = registrar_evento(
            &mut e,
            &pedido_de("p1", "Ana", "contato", "x", T0),
            &sem,
            false,
            T0,
        );
        let r2 = registrar_evento(
            &mut e,
            &ev("i1", "Ana", "contato", "x", T0),
            &sem,
            false,
            T0,
        );
        assert!(matches!(r1, Resultado::Bloqueado(_)));
        assert!(matches!(r2, Resultado::Bloqueado(_)));
        assert_eq!(e, antes);
    }

    #[test]
    fn fonte_somente_leitura_bloqueia_aprendizado() {
        const { assert!(SO_LEITURA.consulta) };
        assert!(!pode_aprender(&SO_LEITURA));

        let mut e = Estado::default();
        for dia in 0..3i64 {
            let agora = T0 + dia * DIA_MS;
            let r = registrar_evento(
                &mut e,
                &ev(&format!("i{dia}"), "Ana", "contato", "x", agora),
                &SO_LEITURA,
                false,
                agora,
            );
            assert!(matches!(r, Resultado::Bloqueado(_)));
        }
        assert!(e.memorias.is_empty());
        assert!(e.contagem_dias.is_empty());
        assert!(e.ids_vistos.is_empty());
    }

    #[test]
    fn pedido_explicito_padrao_em_dias_distintos_e_fato_isolado() {
        let mut e = Estado::default();

        // Pedido explícito: lembra de imediato, como Declarado e Diaria.
        let r = reg(
            &mut e,
            &pedido_de("p1", "Carla", "lembrete", "reunião às 9h", T0),
            T0,
        );
        assert_eq!(r, Resultado::Aprendeu);
        let c = por_sujeito(&e, "Carla").unwrap();
        assert_eq!((c.origem, c.duracao), (Origem::Declarado, Duracao::Diaria));

        // Fato isolado: uma vez, temporário e inferido.
        reg(
            &mut e,
            &ev("f1", "Diego", "pauta", "relatório atrasou", T0),
            T0,
        );
        let f = por_sujeito(&e, "Diego").unwrap();
        assert_eq!(
            (f.origem, f.duracao),
            (Origem::Inferido, Duracao::Temporaria)
        );
        assert_eq!(f.dias_distintos, 1);

        // Padrão: dois dias não bastam; três dias distintos tornam permanente.
        for d in 0..2i64 {
            reg(
                &mut e,
                &ev(
                    &format!("q{d}"),
                    "Bruno",
                    "pauta",
                    "terça 9h",
                    T0 + d * DIA_MS,
                ),
                T0 + d * DIA_MS,
            );
        }
        let b = por_sujeito(&e, "Bruno").unwrap().clone();
        assert_eq!(b.dias_distintos, 2);
        assert_ne!(b.duracao, Duracao::Permanente);

        reg(
            &mut e,
            &ev("q2", "Bruno", "pauta", "terça 9h", T0 + 2 * DIA_MS),
            T0 + 2 * DIA_MS,
        );
        let b = por_sujeito(&e, "Bruno").unwrap();
        assert_eq!(b.dias_distintos, 3);
        assert_eq!(
            (b.origem, b.duracao),
            (Origem::Inferido, Duracao::Permanente)
        );
        assert!(pode_ser_permanente(b));
    }

    #[test]
    fn mesmo_evento_reprocessado_nao_conta_como_repeticao() {
        let mut e = Estado::default();
        let x = ev("dup", "Eva", "pauta", "x", T0);
        assert_eq!(reg(&mut e, &x, T0), Resultado::Aprendeu);
        assert_eq!(reg(&mut e, &x, T0), Resultado::Repetido);
        assert_eq!(reg(&mut e, &x, T0 + UMA_HORA), Resultado::Repetido);
        assert_eq!(por_sujeito(&e, "Eva").unwrap().dias_distintos, 1);

        // Um segundo dia real conta; o reprocessamento não.
        assert_eq!(
            reg(
                &mut e,
                &ev("dois", "Eva", "pauta", "x", T0 + DIA_MS),
                T0 + DIA_MS
            ),
            Resultado::Aprendeu
        );
        assert_eq!(por_sujeito(&e, "Eva").unwrap().dias_distintos, 2);
    }

    #[test]
    fn inferencia_recorrente_nao_substitui_correcao_explicita() {
        let mut e = Estado::default();
        aplicar_correcao(&mut e, "Carla", "horario", "tarde", T0, false).unwrap();

        for d in 0..3i64 {
            let agora = T0 + d * DIA_MS;
            let r = reg(
                &mut e,
                &ev(&format!("m{d}"), "Carla", "horario", "manhã", agora),
                agora,
            );
            assert!(matches!(r, Resultado::Bloqueado(_)));
        }
        let r = reg(
            &mut e,
            &pedido_de("pm", "Carla", "horario", "manhã", T0),
            T0,
        );
        assert!(matches!(r, Resultado::Bloqueado(_)));
        assert!(e.memorias.iter().all(|m| m.valor != "manhã"));

        consolidar_dia(&mut e, T0 + 3 * DIA_MS);
        let c = por_sujeito(&e, "Carla").unwrap();
        assert_eq!(c.valor, "tarde");
        assert!(c.correcao_explicita);
    }

    #[test]
    fn sensivel_ou_ambiguo_sem_confirmacao_nao_vira_permanente() {
        let mut e = Estado::default();
        for d in 0..3i64 {
            let mut x = ev(
                &format!("s{d}"),
                "Diego",
                "saude",
                "remédio às 8h",
                T0 + d * DIA_MS,
            );
            x.sensivel = true;
            reg(&mut e, &x, T0 + d * DIA_MS);
        }
        let m = por_sujeito(&e, "Diego").unwrap().clone();
        assert_eq!(m.dias_distintos, 3);
        assert!(!pode_ser_permanente(&m));
        assert_eq!(m.duracao, Duracao::Diaria);

        assert!(confirmar(&mut e, &m.id));
        let m = por_sujeito(&e, "Diego").unwrap();
        assert!(pode_ser_permanente(m));
        assert_eq!(m.duracao, Duracao::Permanente);

        // Ambígua em pedido explícito: Diaria até confirmar.
        let mut a = pedido_de("amb", "Fabio", "pagamento", "valor a confirmar", T0);
        a.ambigua = true;
        reg(&mut e, &a, T0);
        let id = "pedido:amb";
        let m = e.memorias.iter().find(|m| m.id == id).unwrap();
        assert!(!pode_ser_permanente(m));
        assert_eq!(m.duracao, Duracao::Diaria);
        assert!(confirmar(&mut e, id));
        let m = e.memorias.iter().find(|m| m.id == id).unwrap();
        assert_eq!(m.duracao, Duracao::Permanente);
    }

    #[test]
    fn esquecer_pessoa_reiniciar_e_reconstruir_indice_nao_traz_de_volta() {
        let mut e = Estado::default();
        reg(&mut e, &pedido_de("p1", "Ana", "contato", "x", T0), T0);
        reg(&mut e, &pedido_de("p2", "Bruno", "contato", "y", T0), T0);
        let antigas = e.memorias.clone();

        assert_eq!(esquecer(&mut e, so_pessoa("Ana")), Ok(1));
        assert!(esquecer(&mut e, Esquecido::default()).is_err());

        // Reindexação a partir de cópia antiga que ainda tem Ana.
        let indice = reconstruir_indice(&e, &antigas);
        assert_eq!(indice.len(), 1);
        assert!(indice.iter().all(|m| m.sujeito != "Ana"));

        // Esquecer por período também vale.
        let periodo = Esquecido {
            periodo: Some((T0 - 1, T0 + 1)),
            ..Default::default()
        };
        assert_eq!(esquecer(&mut e, periodo), Ok(1));
        assert!(e.memorias.is_empty());
        assert!(reconstruir_indice(&e, &antigas).is_empty());
    }

    #[test]
    fn resumo_antigo_nao_restaura_dado_esquecido() {
        let mut e = Estado::default();
        reg(&mut e, &pedido_de("p1", "Ana", "contato", "x", T0), T0);
        reg(&mut e, &pedido_de("p2", "Bruno", "contato", "y", T0), T0);
        let resumo = e.memorias.clone();

        esquecer(&mut e, so_pessoa("Ana")).unwrap();
        // Bruno ainda está no estado: nada é duplicado.
        assert_eq!(restaurar(&mut e, &resumo, false), 0);

        // Bruno some por outro motivo: o resumo devolve só ele.
        e.memorias.retain(|m| m.sujeito != "Bruno");
        assert_eq!(restaurar(&mut e, &resumo, false), 1);
        assert!(e.memorias.iter().all(|m| m.sujeito != "Ana"));
        assert!(por_sujeito(&e, "Bruno").is_some());
    }

    #[test]
    fn expiracao_e_conflito_de_memorias() {
        let mut e = Estado::default();

        // Expiração: pedido de um dia some depois da consolidação de dois dias.
        reg(&mut e, &pedido_de("p1", "Eva", "lembrete", "x", T0), T0);
        consolidar_dia(&mut e, T0 + 2 * DIA_MS);
        assert!(por_sujeito(&e, "Eva").is_none());

        // Conflito: "A" com dois dias distintos ganha de "B" com um dia.
        reg(
            &mut e,
            &ev("a0", "Dani", "horario", "A", T0 + 3 * DIA_MS),
            T0 + 3 * DIA_MS,
        );
        reg(
            &mut e,
            &ev("a1", "Dani", "horario", "A", T0 + 4 * DIA_MS),
            T0 + 4 * DIA_MS,
        );
        let r = reg(
            &mut e,
            &ev("b0", "Dani", "horario", "B", T0 + 4 * DIA_MS),
            T0 + 4 * DIA_MS,
        );
        assert!(matches!(r, Resultado::Bloqueado(_)));
        assert!(e.memorias.iter().any(|m| m.valor == "A"));
        assert!(e.memorias.iter().all(|m| m.valor != "B"));

        // B empata com dois dias e continua perdendo; com três dias, supera A.
        let r = reg(
            &mut e,
            &ev("b1", "Dani", "horario", "B", T0 + 5 * DIA_MS),
            T0 + 5 * DIA_MS,
        );
        assert!(matches!(r, Resultado::Bloqueado(_)));
        let r = reg(
            &mut e,
            &ev("b2", "Dani", "horario", "B", T0 + 6 * DIA_MS),
            T0 + 6 * DIA_MS,
        );
        assert_eq!(r, Resultado::Aprendeu);
        assert!(e.memorias.iter().all(|m| m.valor != "A"));
        assert!(e.memorias.iter().any(|m| m.valor == "B"));
    }

    #[test]
    fn modo_privado_suspende_aprendizado_inclusive_fila() {
        let mut e = Estado::default();
        reg(&mut e, &pedido_de("p0", "Ana", "contato", "x", T0), T0);
        let antes = e.clone();

        let r1 = registrar_evento(
            &mut e,
            &pedido_de("p1", "Bruno", "contato", "y", T0),
            &APRENDE,
            true,
            T0,
        );
        let r2 = registrar_evento(
            &mut e,
            &ev("i1", "Carla", "contato", "z", T0),
            &APRENDE,
            true,
            T0,
        );
        assert!(matches!(r1, Resultado::Bloqueado(_)));
        assert!(matches!(r2, Resultado::Bloqueado(_)));
        // Nada entrou, nem o id: o mesmo evento aprende depois, fora do privado.
        assert_eq!(e, antes);
        assert_eq!(
            registrar_evento(
                &mut e,
                &ev("i1", "Carla", "contato", "z", T0),
                &APRENDE,
                false,
                T0
            ),
            Resultado::Aprendeu
        );
    }

    #[test]
    fn periodo_privado_recusa_item_com_instante_dentro_depois_do_fim() {
        let mut e = Estado::default();
        // Privado de T0 a T0 + 1 h. Desligado depois; o evento de dentro chega atrasado.
        assert!(marcar_privado(&mut e, true, T0));
        assert!(marcar_privado(&mut e, false, T0 + UMA_HORA));
        let dentro = ev("atrasado", "Ana", "contato", "x", T0 + UMA_HORA / 2);
        let r = reg(&mut e, &dentro, T0 + 2 * UMA_HORA);
        assert!(matches!(r, Resultado::Bloqueado(_)), "{r:?}");
        assert!(e.memorias.is_empty());
        assert!(e.ids_vistos.is_empty(), "o id não entra");
        assert!(e.contagem_dias.is_empty());
        // Um instante fora do período (antes ou depois) aprende normalmente.
        let antes = ev("antes", "Bruno", "contato", "y", T0 - 1);
        assert_eq!(reg(&mut e, &antes, T0 + 2 * UMA_HORA), Resultado::Aprendeu);
        let depois = ev("depois", "Carla", "contato", "z", T0 + 2 * UMA_HORA);
        assert_eq!(reg(&mut e, &depois, T0 + 2 * UMA_HORA), Resultado::Aprendeu);
    }

    #[test]
    fn periodo_privado_em_curso_recusa_no_proprio_privado_e_depois_do_fim() {
        let mut e = Estado::default();
        marcar_privado(&mut e, true, T0);
        assert!(privado_em_curso(&e));
        // Mesmo com o flag desligado, um instante já dentro do período em curso é recusado.
        let r = registrar_evento(
            &mut e,
            &ev("x", "Ana", "contato", "x", T0 + 1),
            &APRENDE,
            false,
            T0 + 2,
        );
        assert!(matches!(r, Resultado::Bloqueado(_)));
        assert!(e.memorias.is_empty());
    }

    #[test]
    fn marcar_privado_e_idempotente_e_sem_privado_nada_muda() {
        let mut e = Estado::default();
        assert!(
            !marcar_privado(&mut e, false, T0),
            "desligar sem período não muda"
        );
        assert!(marcar_privado(&mut e, true, T0));
        assert!(
            !marcar_privado(&mut e, true, T0 + 5),
            "ligar de novo não abre outro"
        );
        assert!(marcar_privado(&mut e, false, T0 + 9));
        assert!(
            !marcar_privado(&mut e, false, T0 + 10),
            "desligar de novo não fecha outro"
        );
        assert_eq!(e.periodos_privados.len(), 1);
        // Sem período nenhum, o aprendizado segue como antes.
        let mut limpo = Estado::default();
        assert_eq!(
            reg(&mut limpo, &ev("n", "Ana", "contato", "x", T0), T0),
            Resultado::Aprendeu
        );
    }

    #[test]
    fn restauracao_e_correcao_recusam_no_privado_e_em_periodo() {
        let mut e = Estado::default();
        reg(&mut e, &pedido_de("p1", "Ana", "contato", "x", T0), T0);
        let backup = e.memorias.clone();
        let mut sem_nada = Estado::default();

        // Com o modo privado ligado, nada volta nem é corrigido.
        assert_eq!(restaurar(&mut sem_nada, &backup, true), 0);
        assert!(aplicar_correcao(&mut sem_nada, "Ana", "contato", "y", T0, true).is_err());
        assert!(sem_nada.memorias.is_empty());

        // Item com instante dentro de um período privado não volta por restauração nem por índice.
        marcar_privado(&mut sem_nada, true, T0 - DIA_MS);
        marcar_privado(&mut sem_nada, false, T0 + DIA_MS);
        assert_eq!(restaurar(&mut sem_nada, &backup, false), 0);
        assert!(reconstruir_indice(&sem_nada, &backup).is_empty());
        assert!(aplicar_correcao(&mut sem_nada, "Ana", "contato", "y", T0, false).is_err());
        // Fora do período, a correção entra.
        assert!(
            aplicar_correcao(&mut sem_nada, "Ana", "contato", "y", T0 + 3 * DIA_MS, false).is_ok()
        );
    }

    #[test]
    fn estado_antigo_sem_periodos_carrega_como_vazio() {
        let antigo = r#"{"memorias":[],"esquecidos":[],"ids_vistos":[],"contagem_dias":[],"consolidado_dia":null}"#;
        let e: Estado = serde_json::from_str(antigo).expect("arquivo antigo carrega");
        assert!(e.periodos_privados.is_empty());
        assert!(!em_periodo_privado(&e, T0));
    }

    #[test]
    fn consolidar_do_dia_roda_uma_vez_por_dia_e_a_virada_roda_de_novo() {
        let mut e = Estado::default();
        assert!(consolidar_do_dia(&mut e, T0, 20261215));
        assert!(!consolidar_do_dia(&mut e, T0 + UMA_HORA, 20261215));
        assert!(consolidar_do_dia(&mut e, T0 + 24 * UMA_HORA, 20261216));
        assert_eq!(e.consolidado_dia, Some(20261216));
    }

    #[test]
    fn dia_local_muda_a_meia_noite_do_fuso_e_nao_a_do_utc() {
        // 02:30 UTC ainda é o dia anterior em São Paulo (UTC-3); 03:30 UTC já é o dia seguinte.
        let zona = "America/Sao_Paulo";
        assert_eq!(dia_local(1_797_388_200_000, zona), 20261215);
        assert_eq!(dia_local(1_797_391_800_000, zona), 20261216);
    }

    #[test]
    fn painel_mostra_origem_e_tipo_apos_consolidacao() {
        let mut e = Estado::default();
        reg(
            &mut e,
            &ev("f0", "Diego", "pauta", "relatório atrasou", T0),
            T0,
        );
        for d in 0..3i64 {
            let agora = T0 + d * DIA_MS;
            reg(
                &mut e,
                &ev(&format!("q{d}"), "Bruno", "pauta", "terça 9h", agora),
                agora,
            );
        }
        let agora = T0 + 2 * DIA_MS;
        reg(
            &mut e,
            &pedido_de("p1", "Carla", "lembrete", "reunião às 9h", agora),
            agora,
        );
        consolidar_dia(&mut e, agora);

        let p = painel(&e);
        assert_eq!(p.len(), 2);
        assert!(p.iter().all(|l| !l.id.starts_with("inf:Diego")));

        let carla = p.iter().find(|l| l.id == "pedido:p1").unwrap();
        assert_eq!(
            (carla.origem, carla.tipo),
            (Origem::Declarado, Duracao::Diaria)
        );
        assert!(carla.motivo_de_uso.contains("pediu"));

        let bruno = p.iter().find(|l| l.id.starts_with("inf:Bruno")).unwrap();
        assert_eq!(
            (bruno.origem, bruno.tipo),
            (Origem::Inferido, Duracao::Permanente)
        );
        assert!(bruno.motivo_de_uso.contains("padrão"));
    }

    #[test]
    fn exportavel_sem_conteudo_privado() {
        let mut e = Estado::default();
        reg(&mut e, &pedido_de("p1", "Ana", "contato", "x", T0), T0);
        let mut sens = pedido_de("p2", "Diego", "saude", "x", T0);
        sens.sensivel = true;
        reg(&mut e, &sens, T0);
        assert!(confirmar(&mut e, "pedido:p2"));
        reg(&mut e, &pedido_de("p3", "Eva", "contato", "y", T0), T0);
        // Eva foi esquecida, mas a memória ainda estaria no estado (ex.: antes da reindexação).
        e.esquecidos.push(so_pessoa("Eva"));

        let ex = exportavel(&e);
        assert!(ex.iter().all(|m| !m.sensivel));
        assert!(ex.iter().all(|m| m.sujeito != "Eva"));
        assert!(ex.iter().any(|m| m.sujeito == "Ana"));
        assert!(conteudo_privado_ausente(&e));
    }
}

#[cfg(test)]
mod armazenamento_tests {
    use super::*;
    use std::sync::Mutex;

    const T0: i64 = 1_800_000_000_000;
    const APRENDE: Consentimento = Consentimento {
        consulta: true,
        aprendizado: true,
    };
    /// Frase sintética conhecida: nunca pode aparecer no arquivo em disco.
    const FRASE: &str = "Frase sintetica de teste: prefere reunioes as quintas-feiras";
    const PESSOA: &str = "Pessoa Sintetica Ana";
    const CHAVE_A: [u8; 32] = [7; 32];
    const CHAVE_B: [u8; 32] = [9; 32];

    /// Chave em memória: nunca toca o Credential Manager. `trancado` simula o cofre indisponível.
    struct ChaveEmMemoria {
        valor: Mutex<Option<[u8; 32]>>,
        trancado: bool,
    }

    impl ChaveEmMemoria {
        fn com(valor: Option<[u8; 32]>) -> Self {
            Self {
                valor: Mutex::new(valor),
                trancado: false,
            }
        }

        fn trancada() -> Self {
            Self {
                valor: Mutex::new(None),
                trancado: true,
            }
        }

        fn atual(&self) -> Option<[u8; 32]> {
            *self.valor.lock().unwrap()
        }
    }

    impl FonteDeChave for ChaveEmMemoria {
        fn ler(&self) -> Result<Option<[u8; 32]>, String> {
            if self.trancado {
                return Err("cofre trancado".to_string());
            }
            Ok(*self.valor.lock().unwrap())
        }

        fn guardar(&self, chave: &[u8; 32]) -> Result<(), String> {
            *self.valor.lock().unwrap() = Some(*chave);
            Ok(())
        }
    }

    fn pasta(nome: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lumen-memoria-{nome}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Abre sem gravar no log do app: o registro de bloqueio vai para o nada.
    fn abre(dir: &Path, fonte: &dyn FonteDeChave) -> Cofre {
        Cofre::abrir_com(dir, fonte, &|_: &str| {})
    }

    fn arquivo(dir: &Path) -> PathBuf {
        dir.join(ARQUIVO)
    }

    /// Um estado com uma memória de pedido explícito, de uma pessoa sintética.
    fn estado_com_pedido() -> Estado {
        let mut e = Estado::default();
        let ev = Evento {
            id_evento: "p1".to_string(),
            fonte: "fonte-sintetica".to_string(),
            categoria: "preferencia".to_string(),
            sujeito: PESSOA.to_string(),
            valor: FRASE.to_string(),
            em_ms: T0,
            pedido_explicito: true,
            sensivel: false,
            ambigua: false,
            relevante: false,
        };
        assert_eq!(
            registrar_evento(&mut e, &ev, &APRENDE, false, T0),
            Resultado::Aprendeu
        );
        e
    }

    /// Abre com uma chave, grava o estado e devolve o caminho do arquivo.
    fn gravar_com(dir: &Path, fonte: &dyn FonteDeChave, estado: Estado) -> PathBuf {
        let mut cofre = abre(dir, fonte);
        *cofre.estado_mut().unwrap() = estado;
        cofre.gravar().unwrap();
        arquivo(dir)
    }

    #[test]
    fn ida_e_volta_e_o_arquivo_nao_tem_o_texto_em_claro() {
        let dir = pasta("ida-volta");
        let fonte = ChaveEmMemoria::com(Some(CHAVE_A));
        let original = estado_com_pedido();
        let caminho = gravar_com(&dir, &fonte, original.clone());

        let bytes = std::fs::read(&caminho).unwrap();
        let texto = String::from_utf8_lossy(&bytes);
        for trecho in [FRASE, "reunioes", PESSOA, "fonte-sintetica", "Sintetica"] {
            assert!(!texto.contains(trecho), "o arquivo contém {trecho:?}");
        }
        assert!(
            !texto.contains(&crate::sealed_store::encode_key(&CHAVE_A)),
            "a chave foi para o arquivo"
        );

        let cofre = abre(&dir, &fonte);
        assert!(!cofre.bloqueado());
        assert_eq!(cofre.estado(), Some(&original));
        assert_eq!(cofre.estado().unwrap().memorias[0].valor, FRASE);
    }

    #[test]
    fn o_nonce_muda_a_cada_gravacao() {
        let dir = pasta("nonce");
        let fonte = ChaveEmMemoria::com(Some(CHAVE_A));
        let cofre = {
            let mut c = abre(&dir, &fonte);
            *c.estado_mut().unwrap() = estado_com_pedido();
            c
        };
        cofre.gravar().unwrap();
        let a = std::fs::read(arquivo(&dir)).unwrap();
        cofre.gravar().unwrap();
        let b = std::fs::read(arquivo(&dir)).unwrap();
        let nonce = MAGIC.len()..MAGIC.len() + crate::sealed_store::NONCE_LEN;
        assert_eq!(&a[..MAGIC.len()], MAGIC.as_slice());
        assert_ne!(a[nonce.clone()], b[nonce]);
        // O texto cifrado também muda, não só o nonce.
        assert_ne!(a, b);
    }

    #[test]
    fn arquivo_ausente_vira_memoria_vazia_e_cria_a_chave_sem_criar_arquivo() {
        let dir = pasta("ausente");
        let fonte = ChaveEmMemoria::com(None);
        let cofre = abre(&dir, &fonte);
        assert!(!cofre.bloqueado());
        assert_eq!(cofre.estado(), Some(&Estado::default()));
        let criada = fonte.atual().expect("a chave é criada na primeira vez");
        assert_eq!(crate::sealed_store::encode_key(&criada).len(), 64);
        assert!(!arquivo(&dir).exists(), "abrir não grava arquivo");
    }

    #[test]
    fn arquivo_ausente_com_chave_guardada_usa_a_mesma_chave() {
        let dir = pasta("ausente-com-chave");
        let fonte = ChaveEmMemoria::com(Some(CHAVE_A));
        let cofre = abre(&dir, &fonte);
        assert_eq!(cofre.estado(), Some(&Estado::default()));
        assert_eq!(fonte.atual(), Some(CHAVE_A));
    }

    #[test]
    fn chave_errada_bloqueia_e_nao_sobrescreve_o_arquivo() {
        let dir = pasta("chave-errada");
        gravar_com(
            &dir,
            &ChaveEmMemoria::com(Some(CHAVE_A)),
            estado_com_pedido(),
        );
        let antes = std::fs::read(arquivo(&dir)).unwrap();

        let outra = ChaveEmMemoria::com(Some(CHAVE_B));
        let mut cofre = abre(&dir, &outra);
        assert!(cofre.bloqueado());
        assert!(cofre.estado().is_none());
        assert!(cofre.estado_mut().is_none());
        assert!(cofre.gravar().is_err());
        assert_eq!(std::fs::read(arquivo(&dir)).unwrap(), antes);
        assert_eq!(
            outra.atual(),
            Some(CHAVE_B),
            "não troca a chave por cima do arquivo"
        );
    }

    #[test]
    fn chave_ausente_com_arquivo_nao_descarta_e_nao_cria_chave_nova() {
        let dir = pasta("chave-ausente");
        gravar_com(
            &dir,
            &ChaveEmMemoria::com(Some(CHAVE_A)),
            estado_com_pedido(),
        );
        let antes = std::fs::read(arquivo(&dir)).unwrap();

        let sem_chave = ChaveEmMemoria::com(None);
        let cofre = abre(&dir, &sem_chave);
        assert!(cofre.bloqueado());
        assert!(cofre.gravar().is_err());
        assert_eq!(
            sem_chave.atual(),
            None,
            "não cria chave com arquivo existente"
        );
        assert_eq!(std::fs::read(arquivo(&dir)).unwrap(), antes);
        // A chave certa continua abrindo o arquivo inteiro.
        let de_volta = abre(&dir, &ChaveEmMemoria::com(Some(CHAVE_A)));
        assert_eq!(de_volta.estado(), Some(&estado_com_pedido()));
    }

    #[test]
    fn cofre_trancado_bloqueia_com_ou_sem_arquivo() {
        let dir = pasta("trancado");
        let cofre = abre(&dir, &ChaveEmMemoria::trancada());
        assert!(
            cofre.bloqueado(),
            "sem arquivo, cofre trancado não cria chave"
        );
        assert!(!arquivo(&dir).exists());

        gravar_com(
            &dir,
            &ChaveEmMemoria::com(Some(CHAVE_A)),
            estado_com_pedido(),
        );
        let antes = std::fs::read(arquivo(&dir)).unwrap();
        assert!(abre(&dir, &ChaveEmMemoria::trancada()).bloqueado());
        assert_eq!(std::fs::read(arquivo(&dir)).unwrap(), antes);
    }

    #[test]
    fn arquivo_corrompido_bloqueia_sem_panico_e_sem_sobrescrever() {
        let dir = pasta("corrompido");
        let fonte = ChaveEmMemoria::com(Some(CHAVE_A));
        gravar_com(&dir, &fonte, estado_com_pedido());

        // Um byte do texto cifrado alterado: a tag não confere.
        let mut bytes = std::fs::read(arquivo(&dir)).unwrap();
        let ultimo = bytes.len() - 1;
        bytes[ultimo] ^= 0xFF;
        std::fs::write(arquivo(&dir), &bytes).unwrap();
        let cofre = abre(&dir, &fonte);
        assert!(cofre.bloqueado());
        assert!(cofre.gravar().is_err());
        assert_eq!(std::fs::read(arquivo(&dir)).unwrap(), bytes);

        // Texto qualquer, cabeçalho certo e corte no meio, e lixo sem cabeçalho: todos bloqueiam.
        for lixo in [
            b"texto solto".to_vec(),
            [MAGIC.as_slice(), &[0u8; 4]].concat(),
            Vec::new(),
        ] {
            std::fs::write(arquivo(&dir), &lixo).unwrap();
            assert!(abre(&dir, &fonte).bloqueado());
            assert_eq!(std::fs::read(arquivo(&dir)).unwrap(), lixo);
        }
    }

    #[test]
    fn o_log_so_recebe_a_linha_fixa_de_bloqueio() {
        let dir = pasta("log");
        let fonte = ChaveEmMemoria::com(Some(CHAVE_A));
        gravar_com(&dir, &fonte, estado_com_pedido());
        let registros: Mutex<Vec<String>> = Mutex::new(Vec::new());
        let registro = |m: &str| registros.lock().unwrap().push(m.to_string());

        Cofre::abrir_com(&dir, &ChaveEmMemoria::com(Some(CHAVE_B)), &registro);
        Cofre::abrir_com(&dir, &fonte, &registro);
        let linhas = registros.lock().unwrap().clone();
        assert_eq!(linhas, vec![LOG_BLOQUEADO.to_string()]);
        assert_eq!(LOG_BLOQUEADO, "proativo: memória bloqueada");
    }

    #[test]
    fn esquecido_nao_volta_depois_de_recarregar() {
        let dir = pasta("esquecido");
        let fonte = ChaveEmMemoria::com(Some(CHAVE_A));
        let mut estado = estado_com_pedido();
        let backup = estado.memorias.clone();
        esquecer(
            &mut estado,
            Esquecido {
                sujeito: Some(PESSOA.to_string()),
                ..Esquecido::default()
            },
        )
        .unwrap();
        gravar_com(&dir, &fonte, estado);

        // Reinício: abre de novo, tenta restaurar o resumo antigo e refaz o índice.
        let mut cofre = abre(&dir, &fonte);
        let estado = cofre.estado_mut().unwrap();
        assert!(estado.memorias.is_empty());
        assert_eq!(
            estado.esquecidos.len(),
            1,
            "o critério de esquecimento fica guardado"
        );
        assert_eq!(restaurar(estado, &backup, false), 0);
        assert!(reconstruir_indice(estado, &backup).is_empty());
        assert!(painel(estado).is_empty());
    }

    #[test]
    fn periodo_privado_sobrevive_a_reabrir_e_recusa_depois() {
        let dir = pasta("periodo-privado");
        let fonte = ChaveEmMemoria::com(Some(CHAVE_A));
        let t0: i64 = 1_800_000_000_000;
        let hora: i64 = 3_600_000;
        let mut estado = Estado::default();
        assert!(marcar_privado(&mut estado, true, t0));
        assert!(marcar_privado(&mut estado, false, t0 + hora));
        assert!(marcar_privado(&mut estado, true, t0 + 2 * hora));
        gravar_com(&dir, &fonte, estado);

        // Reinício: o período fechado e o que está em curso voltam como foram gravados.
        let mut cofre = abre(&dir, &fonte);
        let estado = cofre.estado_mut().unwrap();
        assert_eq!(estado.periodos_privados.len(), 2);
        assert_eq!(estado.periodos_privados[0].fim_ms, Some(t0 + hora));
        assert_eq!(estado.periodos_privados[1].fim_ms, None);
        assert!(privado_em_curso(estado));
        assert!(em_periodo_privado(estado, t0 + hora / 2));
        assert!(em_periodo_privado(estado, t0 + 5 * hora));
        assert!(!em_periodo_privado(estado, t0 - 1));
        // Entre os dois períodos, o instante fica fora.
        assert!(!em_periodo_privado(estado, t0 + hora + 1));
    }

    #[test]
    fn a_chave_fica_so_no_cofre_do_app_e_fora_da_webview() {
        assert!(crate::secrets::PROATIVO_INTERNAL_KEYS.contains(&CHAVE_NOME));
        assert!(crate::secrets::is_internal(CHAVE_NOME));
        assert!(!crate::secrets::KNOWN_KEYS.contains(&CHAVE_NOME));
    }

    #[test]
    fn a_chave_em_hexadecimal_ida_e_volta_e_recusa_o_que_nao_e_chave() {
        assert_eq!(
            crate::sealed_store::decode_key(&crate::sealed_store::encode_key(&CHAVE_A)),
            Some(CHAVE_A)
        );
        assert_eq!(crate::sealed_store::decode_key("abc"), None);
        assert_eq!(crate::sealed_store::decode_key(&"zz".repeat(32)), None);
        assert_eq!(
            crate::sealed_store::decode_key(&format!("+{}", "a".repeat(63))),
            None
        );
    }

    #[test]
    fn inferencia_recorrente_nao_confirmada_sobrevive_14_dias_mas_nao_expira_em_24h() {
        let mut estado = Estado::default();
        let consent = Consentimento {
            consulta: true,
            aprendizado: true,
        };
        let t0: i64 = 1_800_000_000_000;
        for d in 0..3_i64 {
            let ev = Evento {
                id_evento: format!("sig:rec:{d}"),
                fonte: "sinal-silencio".to_string(),
                categoria: "rotina".to_string(),
                sujeito: "Horário de silêncio".to_string(),
                valor: "prefere silêncio das 22:00 às 07:00".to_string(),
                em_ms: t0 + d * DIA_MS,
                pedido_explicito: false,
                sensivel: false,
                ambigua: true,
                relevante: false,
            };
            assert_eq!(
                registrar_evento(&mut estado, &ev, &consent, false, t0 + d * DIA_MS),
                Resultado::Aprendeu
            );
        }
        let t_rec = t0 + 2 * DIA_MS;
        let m = estado.memorias.first().unwrap();
        assert_eq!(m.duracao, Duracao::Diaria);
        assert_eq!(m.valida_ate_ms, Some(t_rec + VALIDEZ_CONFIRMACAO_MS));

        // 2 dias depois + consolidação diária: continua ativa aguardando confirmação
        consolidar_dia(&mut estado, t_rec + 2 * DIA_MS);
        assert_eq!(ativas(&estado, t_rec + 2 * DIA_MS).len(), 1);

        // 13 dias depois: ainda ativa
        consolidar_dia(&mut estado, t_rec + 13 * DIA_MS);
        assert_eq!(ativas(&estado, t_rec + 13 * DIA_MS).len(), 1);

        // 14 dias depois: expira
        consolidar_dia(&mut estado, t_rec + 14 * DIA_MS);
        assert!(ativas(&estado, t_rec + 14 * DIA_MS).is_empty());
    }

    #[test]
    fn rival_supera_inferencia_confirmada_mantendo_antiga_ate_confirmacao() {
        let mut estado = Estado::default();
        let consent = Consentimento {
            consulta: true,
            aprendizado: true,
        };
        let t0: i64 = 1_800_000_000_000;
        for d in 0..3_i64 {
            let ev = Evento {
                id_evento: format!("sig:a:{d}"),
                fonte: "sinal-silencio".to_string(),
                categoria: "rotina".to_string(),
                sujeito: "Horário de silêncio".to_string(),
                valor: "valor A".to_string(),
                em_ms: t0 + d * DIA_MS,
                pedido_explicito: false,
                sensivel: false,
                ambigua: true,
                relevante: false,
            };
            assert_eq!(
                registrar_evento(&mut estado, &ev, &consent, false, t0 + d * DIA_MS),
                Resultado::Aprendeu
            );
        }
        let id_a = estado.memorias[0].id.clone();
        assert!(confirmar(&mut estado, &id_a));
        assert_eq!(estado.memorias[0].duracao, Duracao::Permanente);

        // Valor B aparece em 3 dias (bloqueado por rival com 3 dias) e depois no 4º dia supera
        for d in 3..6_i64 {
            let ev = Evento {
                id_evento: format!("sig:b:{d}"),
                fonte: "sinal-silencio".to_string(),
                categoria: "rotina".to_string(),
                sujeito: "Horário de silêncio".to_string(),
                valor: "valor B".to_string(),
                em_ms: t0 + d * DIA_MS,
                pedido_explicito: false,
                sensivel: false,
                ambigua: true,
                relevante: false,
            };
            assert_eq!(
                registrar_evento(&mut estado, &ev, &consent, false, t0 + d * DIA_MS),
                Resultado::Bloqueado(MOTIVO_CONFLITO_RIVAL.to_string())
            );
        }
        let ev_b4 = Evento {
            id_evento: "sig:b:6".to_string(),
            fonte: "sinal-silencio".to_string(),
            categoria: "rotina".to_string(),
            sujeito: "Horário de silêncio".to_string(),
            valor: "valor B".to_string(),
            em_ms: t0 + 6 * DIA_MS,
            pedido_explicito: false,
            sensivel: false,
            ambigua: true,
            relevante: false,
        };
        assert_eq!(
            registrar_evento(&mut estado, &ev_b4, &consent, false, t0 + 6 * DIA_MS),
            Resultado::Aprendeu
        );

        // A confirmada permanece ativa enquanto B aguarda confirmação
        assert_eq!(estado.memorias.len(), 2);
        let id_b = estado
            .memorias
            .iter()
            .find(|m| m.valor == "valor B")
            .unwrap()
            .id
            .clone();
        assert!(estado.memorias.iter().any(|m| m.id == id_a && m.confirmada));
        assert!(estado
            .memorias
            .iter()
            .any(|m| m.id == id_b && !m.confirmada));

        // Confirmar B substitui A
        assert!(confirmar(&mut estado, &id_b));
        assert_eq!(estado.memorias.len(), 1);
        assert_eq!(estado.memorias[0].id, id_b);
        assert_eq!(estado.memorias[0].duracao, Duracao::Permanente);
    }

    #[test]
    fn arquivo_cifrado_antigo_sem_fontes_abre_sem_perda_e_permite_aprender() {
        let dir = pasta("estado-antigo-sem-fontes");
        let fonte = ChaveEmMemoria::com(Some(CHAVE_A));
        let antigo_json = serde_json::json!({
            "memorias": [{
                "id": "pedido:p1",
                "fonte": "hub",
                "categoria": "preferencia",
                "sujeito": "Pessoa Sintetica Ana",
                "valor": "prefere manhã",
                "origem": "Declarado",
                "duracao": "Permanente",
                "criada_ms": T0,
                "valida_ate_ms": null,
                "certeza": 100,
                "sensivel": false,
                "ambigua": false,
                "confirmada": true,
                "correcao_explicita": false,
                "dias_distintos": 1
            }],
            "esquecidos": [],
            "ids_vistos": ["p1"],
            "contagem_dias": [],
            "consolidado_dia": null
        });
        let plain = serde_json::to_vec(&antigo_json).unwrap();
        let cifrado = crate::sealed_store::seal(MAGIC, &CHAVE_A, &plain).unwrap();
        std::fs::write(arquivo(&dir), cifrado).unwrap();

        let cofre = abre(&dir, &fonte);
        assert!(!cofre.bloqueado());
        let estado = cofre.estado().unwrap();
        assert_eq!(estado.memorias.len(), 1);
        assert_eq!(estado.memorias[0].sujeito, "Pessoa Sintetica Ana");
        assert!(estado.fontes_sem_aprendizado.is_empty());
        assert!(estado.periodos_privados.is_empty());
        assert!(pode_aprender(&consentimento_da_fonte(
            estado,
            "sinal-silencio"
        )));
    }

    #[test]
    fn esquecer_casa_pessoa_sem_maiusculas_nem_acento_e_impede_voltar() {
        let mut e = Estado::default();
        let ev1 = Evento {
            id_evento: "i1".to_string(),
            fonte: "sinal-sintetico".to_string(),
            categoria: "Saúde".to_string(),
            sujeito: "João".to_string(),
            valor: "prefere manhã".to_string(),
            em_ms: T0,
            pedido_explicito: false,
            sensivel: false,
            ambigua: false,
            relevante: false,
        };
        assert_eq!(
            registrar_evento(&mut e, &ev1, &APRENDE, false, T0),
            Resultado::Aprendeu
        );
        let antes = e.memorias.clone();

        // Apaga usando minúsculas e sem acento (inclusive em NFD).
        let criterio = Esquecido {
            sujeito: Some("  joao ".to_string()),
            assunto: Some("saude".to_string()),
            ..Default::default()
        };
        assert_eq!(esquecer(&mut e, criterio), Ok(1));
        assert!(e.memorias.is_empty());
        assert!(e.contagem_dias.is_empty());

        // Guarda impede voltar com maiúsculas, acento NFC ou NFD, inclusive após reinício/consolidação/restauração.
        let salvo = serde_json::to_string(&e).unwrap();
        let mut reiniciado: Estado = serde_json::from_str(&salvo).unwrap();
        consolidar_dia(&mut reiniciado, T0 + DIA_MS);
        assert_eq!(restaurar(&mut reiniciado, &antes, false), 0);
        assert!(reconstruir_indice(&reiniciado, &antes).is_empty());

        for variacao in ["JOÃO", "Joa\u{0303}o", "joão"] {
            let volta = Evento {
                id_evento: format!("i-{variacao}"),
                sujeito: variacao.to_string(),
                categoria: "SAUDE".to_string(),
                em_ms: T0 + DIA_MS,
                ..ev1.clone()
            };
            assert!(matches!(
                registrar_evento(&mut reiniciado, &volta, &APRENDE, false, T0 + DIA_MS),
                Resultado::Bloqueado(_)
            ));
        }

        // Critério vazio ou período invertido é recusado.
        assert!(esquecer(
            &mut reiniciado,
            Esquecido {
                sujeito: Some("   ".to_string()),
                ..Default::default()
            }
        )
        .is_err());
        assert!(esquecer(
            &mut reiniciado,
            Esquecido {
                periodo: Some((T0 + 10, T0)),
                ..Default::default()
            }
        )
        .is_err());
    }

    #[test]
    fn evento_unico_relevante_fica_diaria_por_7_dias_e_so_vira_permanente_no_clique() {
        let mut e = Estado::default();
        let ev = Evento {
            id_evento: "rel-1".to_string(),
            fonte: "sinal-silencio".to_string(),
            categoria: "rotina".to_string(),
            sujeito: "Horário de silêncio".to_string(),
            valor: "prefere silêncio das 22:00 às 07:00".to_string(),
            em_ms: T0,
            pedido_explicito: false,
            sensivel: false,
            ambigua: false,
            relevante: true,
        };
        assert_eq!(
            registrar_evento(&mut e, &ev, &APRENDE, false, T0),
            Resultado::Aprendeu
        );
        let m = e.memorias.first().unwrap().clone();
        assert_eq!(m.origem, Origem::Inferido);
        assert_eq!(m.duracao, Duracao::Diaria);
        assert_eq!(m.valida_ate_ms, Some(T0 + 7 * DIA_MS));
        assert!(!pode_ser_permanente(&m), "sem clique não vira permanente");

        // Dia 6: ainda vivo como Diaria; dia 7: expira se não confirmar.
        let mut expira = e.clone();
        consolidar_dia(&mut expira, T0 + 6 * DIA_MS);
        assert_eq!(expira.memorias.len(), 1);
        assert_eq!(expira.memorias[0].duracao, Duracao::Diaria);
        consolidar_dia(&mut expira, T0 + 7 * DIA_MS);
        assert!(expira.memorias.is_empty());

        // Com o clique (`confirmar`), vira Permanente e sobrevive depois do dia 7.
        assert!(confirmar(&mut e, &m.id));
        let confirmada = &e.memorias[0];
        assert!(confirmada.confirmada);
        assert_eq!(confirmada.duracao, Duracao::Permanente);
        assert_eq!(confirmada.valida_ate_ms, None);
        consolidar_dia(&mut e, T0 + 30 * DIA_MS);
        assert_eq!(e.memorias.len(), 1);
        assert_eq!(e.memorias[0].duracao, Duracao::Permanente);
    }

    #[test]
    fn fonte_desligada_bloqueia_restauracao_de_inferencia_mas_aceita_pedido_explicito() {
        let mut e = Estado::default();
        assert!(definir_aprendizado_fonte(&mut e, "sinal-silencio", false));
        assert!(!pode_aprender(&consentimento_da_fonte(
            &e,
            "sinal-silencio"
        )));

        let inf = Memoria {
            id: "inf:1".to_string(),
            fonte: "sinal-silencio".to_string(),
            categoria: "rotina".to_string(),
            sujeito: "Foco".to_string(),
            valor: "manhã".to_string(),
            origem: Origem::Inferido,
            duracao: Duracao::Permanente,
            criada_ms: T0,
            valida_ate_ms: None,
            certeza: 90,
            sensivel: false,
            ambigua: false,
            confirmada: true,
            correcao_explicita: false,
            dias_distintos: 3,
        };
        let decl = Memoria {
            id: "pedido:1".to_string(),
            fonte: "hub".to_string(),
            origem: Origem::Declarado,
            ..inf.clone()
        };
        // Inferência de fonte desligada não entra na restauração; declarado do dono entra.
        assert_eq!(restaurar(&mut e, &[inf, decl], false), 1);
        assert_eq!(e.memorias.len(), 1);
        assert_eq!(e.memorias[0].id, "pedido:1");
    }
}
