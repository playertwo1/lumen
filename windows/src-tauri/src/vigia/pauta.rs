// A pauta do dia (AP01): o que o dono precisa tratar hoje, já sem o que foi resolvido e sem o que
// se repete. Funções puras, sem modelo e sem E/S: quem chama lê as fontes e passa só ids opacos,
// títulos curtos e prazos. Nunca guarda corpo de mensagem.
//
// Fonte indisponível não vira "vazia": aparece como "Sem leitura".

use std::cmp::Ordering;
use std::collections::HashSet;

use serde::Serialize;

use crate::proativo::estado::hash_id;
use crate::tasks::model::{local_parts_at, TODO_TIME_ZONE};

/// Quantos itens a pauta mostra. O resto some sem erro.
const LIMITE: usize = 8;
/// Quantas vagas da pauta ficam reservadas para seguimentos sem horário (conversas, e-mails, promessas e notas).
const RESERVA_SEGUIMENTO: usize = 2;
/// Folga abaixo disso entre dois compromissos conta como bloco seguido sem pausa (5 minutos).
pub const FOLGA_COLADA_MS: i64 = 5 * 60_000;
/// Total de minutos em reuniões que já caracteriza um dia pesado sozinho (5 h).
pub const SOBRECARGA_REUNIAO_MIN: u32 = 300;
/// Total de tarefas ativas (atrasadas + hoje) que já caracteriza um dia pesado sozinho.
pub const SOBRECARGA_TAREFAS: usize = 8;
/// Limite combinado de carga: 3 h de reuniões com 4 ou mais tarefas no dia.
pub const SOBRECARGA_COMBINADA_REUNIAO_MIN: u32 = 180;
pub const SOBRECARGA_COMBINADA_TAREFAS: usize = 4;
/// Um item vencido há mais que isso não entra mais na pauta.
const VENCIDO_MS: i64 = 24 * 3_600_000;
/// Quanto de um título sai no texto.
const TITULO_CHARS: usize = 80;

/// De onde veio o item. Orbit ainda não tem produtor.
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fonte {
    Conversa,
    Tarefa,
    Agenda,
    Email,
    Nota,
    Orbit,
    Promessa,
}

impl Fonte {
    fn rotulo(self) -> &'static str {
        match self {
            Fonte::Conversa => "conversas",
            Fonte::Tarefa => "tarefas",
            Fonte::Agenda => "agenda",
            Fonte::Email => "e-mail",
            Fonte::Nota => "notas",
            Fonte::Orbit => "Orbit",
            Fonte::Promessa => "promessas",
        }
    }

    /// O código que a tela recebe (o painel escolhe o rótulo e a ação por ele).
    fn codigo(self) -> &'static str {
        match self {
            Fonte::Conversa => "conversa",
            Fonte::Tarefa => "tarefa",
            Fonte::Agenda => "agenda",
            Fonte::Email => "email",
            Fonte::Nota => "nota",
            Fonte::Orbit => "orbit",
            Fonte::Promessa => "promessa",
        }
    }
}

/// O que o dono faz com o item.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Papel {
    DevoResponder,
    AguardoResposta,
    Compromisso,
    Prazo,
    Promessa,
}

impl Papel {
    fn rotulo(self) -> &'static str {
        match self {
            Papel::DevoResponder => "Devo responder",
            Papel::AguardoResposta => "Aguardo resposta",
            Papel::Compromisso => "Compromisso",
            Papel::Prazo => "Prazo",
            Papel::Promessa => "Promessa",
        }
    }

    fn codigo(self) -> &'static str {
        match self {
            Papel::DevoResponder => "devo_responder",
            Papel::AguardoResposta => "aguardo_resposta",
            Papel::Compromisso => "compromisso",
            Papel::Prazo => "prazo",
            Papel::Promessa => "promessa",
        }
    }
}

/// Uma pendência. `id` é opaco (p.ex. "tarefa:abc"): dois itens com o mesmo id são o mesmo fato.
/// `ambigua` vale quando a origem da conversa ainda não está clara: a ação abre a conversa e só.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ItemPauta {
    pub id: String,
    pub fonte: Fonte,
    pub papel: Papel,
    pub titulo: String,
    pub vence_ms: Option<i64>,
    pub fim_ms: Option<i64>,
    pub resolvido: bool,
    pub ambigua: bool,
}

/// Um intervalo de compromisso com hora (nunca dia inteiro) para detectar conflitos e carga.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IntervaloAgenda {
    pub inicio_ms: i64,
    pub fim_ms: i64,
    pub titulo: String,
}

/// Par de compromissos com horários sobrepostos.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConflitoHorario {
    pub inicio_ms: i64,
    pub fim_ms: i64,
    pub primeiro: String,
    pub segundo: String,
}

/// Bloco de compromissos seguidos com intervalo menor que 5 minutos entre eles.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BlocoColado {
    pub inicio_ms: i64,
    pub fim_ms: i64,
    #[allow(dead_code)]
    pub quantidade: usize,
    #[allow(dead_code)]
    pub menor_folga_min: i64,
}

/// Resultado determinístico da análise de conflitos, blocos colados e sobrecarga do dia.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AnaliseAgenda {
    pub conflitos: Vec<ConflitoHorario>,
    pub blocos_colados: Vec<BlocoColado>,
    pub minutos_reuniao: u32,
    #[allow(dead_code)]
    pub tarefas_dia: usize,
    pub sobrecarregado: bool,
    pub avisos: Vec<String>,
}

/// Analisa intervalos de compromissos com hora (ignorando intervalos inválidos) e contagem de tarefas
/// ativas (atrasadas + hoje). Função pura, determinística e sem modelo.
pub fn analisar_carga_agenda(intervalos: &[IntervaloAgenda], tarefas_dia: usize) -> AnaliseAgenda {
    let mut validos: Vec<&IntervaloAgenda> = intervalos
        .iter()
        .filter(|i| i.fim_ms > i.inicio_ms)
        .collect();
    validos.sort_by(|a, b| {
        a.inicio_ms
            .cmp(&b.inicio_ms)
            .then_with(|| a.fim_ms.cmp(&b.fim_ms))
            .then_with(|| a.titulo.cmp(&b.titulo))
    });

    // 1. Todos os pares com sobreposição estrita (b.inicio < a.fim).
    let mut conflitos = Vec::new();
    for (idx, a) in validos.iter().enumerate() {
        for b in &validos[idx + 1..] {
            if b.inicio_ms >= a.fim_ms {
                break;
            }
            let inicio_ms = a.inicio_ms.max(b.inicio_ms);
            let fim_ms = a.fim_ms.min(b.fim_ms);
            conflitos.push(ConflitoHorario {
                inicio_ms,
                fim_ms,
                primeiro: curto(&a.titulo),
                segundo: curto(&b.titulo),
            });
        }
    }

    // 2. Blocos colados (folga entre 0 e < 5 min) e minutos totais mesclados (sem contar sobreposição duas vezes).
    let mut blocos_colados = Vec::new();
    let mut minutos_ms: i64 = 0;
    if let Some(primeiro) = validos.first() {
        let mut merge_ini = primeiro.inicio_ms;
        let mut merge_fim = primeiro.fim_ms;

        let mut bloco_ini = primeiro.inicio_ms;
        let mut bloco_fim = primeiro.fim_ms;
        let mut bloco_qtd: usize = 1;
        let mut bloco_tem_colado = false;
        let mut bloco_menor_folga = i64::MAX;

        for ev in &validos[1..] {
            if ev.inicio_ms <= merge_fim {
                merge_fim = merge_fim.max(ev.fim_ms);
            } else {
                minutos_ms += merge_fim - merge_ini;
                merge_ini = ev.inicio_ms;
                merge_fim = ev.fim_ms;
            }

            let folga = ev.inicio_ms - bloco_fim;
            if folga < 0 {
                // Sobreposição: estende o bloco atual sem marcar como colado sozinho.
                bloco_fim = bloco_fim.max(ev.fim_ms);
                bloco_qtd += 1;
            } else if folga < FOLGA_COLADA_MS {
                bloco_fim = bloco_fim.max(ev.fim_ms);
                bloco_qtd += 1;
                bloco_tem_colado = true;
                bloco_menor_folga = bloco_menor_folga.min(folga / 60_000);
            } else {
                if bloco_tem_colado && bloco_qtd >= 2 {
                    blocos_colados.push(BlocoColado {
                        inicio_ms: bloco_ini,
                        fim_ms: bloco_fim,
                        quantidade: bloco_qtd,
                        menor_folga_min: bloco_menor_folga,
                    });
                }
                bloco_ini = ev.inicio_ms;
                bloco_fim = ev.fim_ms;
                bloco_qtd = 1;
                bloco_tem_colado = false;
                bloco_menor_folga = i64::MAX;
            }
        }
        minutos_ms += merge_fim - merge_ini;
        if bloco_tem_colado && bloco_qtd >= 2 {
            blocos_colados.push(BlocoColado {
                inicio_ms: bloco_ini,
                fim_ms: bloco_fim,
                quantidade: bloco_qtd,
                menor_folga_min: bloco_menor_folga,
            });
        }
    }

    let minutos_reuniao =
        u32::try_from(((minutos_ms + 30_000) / 60_000).max(0)).unwrap_or(u32::MAX);
    let sobrecarregado = minutos_reuniao >= SOBRECARGA_REUNIAO_MIN
        || tarefas_dia >= SOBRECARGA_TAREFAS
        || (minutos_reuniao >= SOBRECARGA_COMBINADA_REUNIAO_MIN
            && tarefas_dia >= SOBRECARGA_COMBINADA_TAREFAS);

    let mut avisos = Vec::new();
    if conflitos.len() == 1 {
        let c = &conflitos[0];
        avisos.push(format!(
            "Conflito de horário às {}–{}: {} e {}.",
            hora(c.inicio_ms),
            hora(c.fim_ms),
            c.primeiro,
            c.segundo
        ));
    } else if conflitos.len() > 1 {
        let c = &conflitos[0];
        avisos.push(format!(
            "{} conflitos de horário hoje (primeiro às {}–{}).",
            conflitos.len(),
            hora(c.inicio_ms),
            hora(c.fim_ms)
        ));
    }
    if blocos_colados.len() == 1 {
        let b = &blocos_colados[0];
        avisos.push(format!(
            "1 bloco seguido sem pausa ({}–{}).",
            hora(b.inicio_ms),
            hora(b.fim_ms)
        ));
    } else if blocos_colados.len() > 1 {
        avisos.push(format!(
            "{} blocos seguidos sem pausa hoje.",
            blocos_colados.len()
        ));
    }
    if sobrecarregado {
        avisos.push(formatar_sobrecarga(minutos_reuniao, tarefas_dia));
    }

    AnaliseAgenda {
        conflitos,
        blocos_colados,
        minutos_reuniao,
        tarefas_dia,
        sobrecarregado,
        avisos,
    }
}

pub fn formatar_duracao_min(minutos: u32) -> String {
    let horas = minutos / 60;
    let resto = minutos % 60;
    match (horas, resto) {
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h}h"),
        (h, m) => format!("{h}h{m:02}"),
    }
}

fn formatar_sobrecarga(minutos_reuniao: u32, tarefas_dia: usize) -> String {
    let tarefas = if tarefas_dia == 1 {
        "1 tarefa".to_string()
    } else {
        format!("{tarefas_dia} tarefas")
    };
    if minutos_reuniao > 0 && tarefas_dia > 0 {
        format!(
            "Dia pesado: {} em reuniões e {} hoje.",
            formatar_duracao_min(minutos_reuniao),
            tarefas
        )
    } else if minutos_reuniao > 0 {
        format!(
            "Dia pesado: {} em reuniões hoje.",
            formatar_duracao_min(minutos_reuniao)
        )
    } else {
        format!("Dia pesado: {tarefas} acumuladas para hoje.")
    }
}

/// O que uma conversa pede do dono, já lido pelo chamador (`proativo::conversas_da_pauta`). Esta
/// função não lê o WhatsApp: só recebe o sinal pronto.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sinal {
    /// A última palavra é do outro e pede resposta.
    DevoResponder,
    /// Pode pedir resposta, mas a origem não está clara (o modelo ainda não classificou). Abre a
    /// conversa; não tem prazo e não vira compromisso nem entra na contagem de "esperando você".
    OrigemAmbigua,
    /// O dono falou por último e o outro passou do prazo sem responder.
    AguardoResposta,
}

/// O item de uma conversa. `cartao` é o id do cartão (hash do id da conversa, em hexadecimal):
/// nunca o número, o nome ou o texto. Conversa não tem prazo; a pauta não inventa um.
pub fn item_conversa(cartao: &str, sinal: Sinal) -> ItemPauta {
    let (papel, titulo) = match sinal {
        Sinal::DevoResponder => (Papel::DevoResponder, "Conversa"),
        Sinal::OrigemAmbigua => (Papel::DevoResponder, "Conversa, origem a confirmar"),
        Sinal::AguardoResposta => (Papel::AguardoResposta, "Conversa"),
    };
    ItemPauta {
        id: format!("conversa:{cartao}"),
        fonte: Fonte::Conversa,
        papel,
        titulo: titulo.to_string(),
        vence_ms: None,
        fim_ms: None,
        resolvido: false,
        ambigua: sinal == Sinal::OrigemAmbigua,
    }
}

/// O item de um e-mail pessoal aguardando resposta. `id_opaco` é um hash da conta e da conversa:
/// nunca endereço pessoal nem id cru do provedor. Sem prazo de agenda.
pub fn item_email_aguardo(id_opaco: &str, contato: &str, assunto: &str, dias: i64) -> ItemPauta {
    let contato = contato.split_whitespace().collect::<Vec<_>>().join(" ");
    let assunto = assunto.split_whitespace().collect::<Vec<_>>().join(" ");
    let elapsed = if dias <= 1 {
        "há 1 dia".to_string()
    } else {
        format!("há {dias} dias")
    };
    let titulo = match (contato.is_empty(), assunto.is_empty()) {
        (false, false) => format!("{contato} · {assunto} ({elapsed})"),
        (false, true) => format!("{contato} ({elapsed})"),
        (true, false) => format!("{assunto} ({elapsed})"),
        (true, true) => format!("E-mail ({elapsed})"),
    };
    ItemPauta {
        id: format!("email:{id_opaco}"),
        fonte: Fonte::Email,
        papel: Papel::AguardoResposta,
        titulo,
        vence_ms: None,
        fim_ms: None,
        resolvido: false,
        ambigua: false,
    }
}

/// O item de uma nota pendente ou pendência aberta do Anotador. `id_opaco` é um hash:
/// nunca o id cru da nota nem corpo de transcrição.
pub fn item_nota(id_opaco: &str, titulo: &str) -> ItemPauta {
    ItemPauta {
        id: format!("nota:{id_opaco}"),
        fonte: Fonte::Nota,
        papel: Papel::Prazo,
        titulo: curto(titulo),
        vence_ms: None,
        fim_ms: None,
        resolvido: false,
        ambigua: false,
    }
}

/// O item de uma promessa em aberto na pauta do dia. `id` é o id opaco da promessa; nunca inclui
/// corpo de mensagem no id.
pub fn item_promessa(id: &str, contato: &str, data: Option<&str>) -> ItemPauta {
    let contato = contato.split_whitespace().collect::<Vec<_>>().join(" ");
    let data = data.map(str::trim).filter(|s| !s.is_empty());
    let titulo = match (contato.is_empty(), data) {
        (false, Some(d)) => format!("{contato} · prazo {d}"),
        (false, None) => format!("Promessa com {contato}"),
        (true, Some(d)) => format!("Promessa em aberto · prazo {d}"),
        (true, None) => "Promessa em aberto".to_string(),
    };
    ItemPauta {
        id: format!("promessa:{id}"),
        fonte: Fonte::Promessa,
        papel: Papel::Promessa,
        titulo,
        vence_ms: None,
        fim_ms: None,
        resolvido: false,
        ambigua: false,
    }
}

/// Um item como o painel o recebe: textos e ids, sem corpo de mensagem. `alvo` é o id sem o prefixo
/// da fonte (id da tarefa, do compromisso ou o cartão da conversa).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemView {
    pub id: String,
    pub fonte: &'static str,
    pub papel: &'static str,
    pub titulo: String,
    pub vence_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fim_ms: Option<i64>,
    pub ambigua: bool,
    pub alvo: String,
}

/// A pauta inteira como o painel a recebe. `indisponiveis` traz os códigos das fontes que não responderam.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PautaView {
    pub itens: Vec<ItemView>,
    pub indisponiveis: Vec<&'static str>,
    pub omitidos_com_prazo: usize,
    pub avisos: Vec<String>,
    pub conflitos: usize,
    pub blocos_colados: usize,
    pub minutos_reuniao: u32,
    pub sobrecarregado: bool,
}

/// A visão da pauta para o painel (AP01.2, Meu dia). Não muda a pauta: só a traduz para a tela.
pub fn view(p: &Pauta) -> PautaView {
    PautaView {
        itens: p
            .itens
            .iter()
            .map(|i| ItemView {
                id: i.id.clone(),
                fonte: i.fonte.codigo(),
                papel: i.papel.codigo(),
                titulo: i.titulo.clone(),
                vence_ms: i.vence_ms,
                fim_ms: i.fim_ms,
                ambigua: i.ambigua,
                alvo: i
                    .id
                    .split_once(':')
                    .map_or_else(String::new, |(_, alvo)| alvo.to_string()),
            })
            .collect(),
        indisponiveis: p.indisponiveis.iter().map(|f| f.codigo()).collect(),
        omitidos_com_prazo: p.omitidos_com_prazo,
        avisos: p.avisos.clone(),
        conflitos: p.conflitos,
        blocos_colados: p.blocos_colados,
        minutos_reuniao: p.minutos_reuniao,
        sobrecarregado: p.sobrecarregado,
    }
}

/// Se a fonte respondeu nesta leitura. `false` quer dizer "não sei", nunca "nada".
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EstadoFonte {
    pub fonte: Fonte,
    pub disponivel: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Pauta {
    pub itens: Vec<ItemPauta>,
    pub indisponiveis: Vec<Fonte>,
    pub omitidos_com_prazo: usize,
    pub avisos: Vec<String>,
    pub conflitos: usize,
    pub blocos_colados: usize,
    pub minutos_reuniao: u32,
    pub sobrecarregado: bool,
}

fn e_seguimento_sem_prazo(item: &ItemPauta) -> bool {
    item.vence_ms.is_none()
        && matches!(
            item.fonte,
            Fonte::Conversa | Fonte::Email | Fonte::Promessa | Fonte::Nota
        )
}

/// Monta a pauta: tira o resolvido e o vencido há muito, junta o que se repete (fica o de prazo
/// mais cedo), analisa conflitos e carga (quando agenda e tarefas estão disponíveis), ordena por
/// prazo, reserva até 2 vagas para seguimentos sem horário (conversas, e-mails, promessas e notas),
/// corta em 8 e anota as fontes que não responderam.
pub fn montar(entradas: Vec<ItemPauta>, estados: &[EstadoFonte], agora_ms: i64) -> Pauta {
    let corte = agora_ms - VENCIDO_MS;
    let mut itens: Vec<ItemPauta> = entradas
        .into_iter()
        .filter(|i| !i.resolvido)
        .filter(|i| i.vence_ms.is_none_or(|v| v >= corte))
        .map(|mut i| {
            i.titulo = curto(&i.titulo);
            i
        })
        .collect();
    // Ordenado antes de deduplicar: o primeiro de cada id é o de prazo mais cedo.
    itens.sort_by(ordem);
    let mut vistos = HashSet::new();
    itens.retain(|i| vistos.insert(i.id.clone()));

    let indisponiveis: Vec<Fonte> = estados
        .iter()
        .filter(|e| !e.disponivel)
        .map(|e| e.fonte)
        .collect();

    // Honestidade de falha: se agenda ou tarefas falharam, suprime conflitos e sobrecarga.
    let agenda_disponivel = !indisponiveis.contains(&Fonte::Agenda);
    let tarefas_disponiveis = !indisponiveis.contains(&Fonte::Tarefa);
    let analise = if agenda_disponivel && tarefas_disponiveis {
        let intervalos: Vec<IntervaloAgenda> = itens
            .iter()
            .filter(|i| i.fonte == Fonte::Agenda)
            .filter_map(|i| match (i.vence_ms, i.fim_ms) {
                (Some(inicio_ms), Some(fim_ms)) if fim_ms > inicio_ms => Some(IntervaloAgenda {
                    inicio_ms,
                    fim_ms,
                    titulo: i.titulo.clone(),
                }),
                _ => None,
            })
            .collect();
        let tarefas_dia = itens.iter().filter(|i| i.fonte == Fonte::Tarefa).count();
        analisar_carga_agenda(&intervalos, tarefas_dia)
    } else {
        AnaliseAgenda::default()
    };

    // Reserva ao menos 2 vagas de LIMITE para conversas, e-mails, promessas e notas sem horário quando existirem.
    let mut com_prazo = Vec::new();
    let mut seguimentos = Vec::new();
    let mut outros_sem_prazo = Vec::new();
    for item in itens {
        if item.vence_ms.is_some() {
            com_prazo.push(item);
        } else if e_seguimento_sem_prazo(&item) {
            seguimentos.push(item);
        } else {
            outros_sem_prazo.push(item);
        }
    }

    let reservados = seguimentos.len().min(RESERVA_SEGUIMENTO);
    let vagas_prazo = LIMITE.saturating_sub(reservados);
    let total_com_prazo = com_prazo.len();
    let mut selecionados: Vec<ItemPauta> = com_prazo.into_iter().take(vagas_prazo).collect();
    let omitidos_com_prazo = total_com_prazo.saturating_sub(selecionados.len());

    let mut seg_iter = seguimentos.into_iter();
    selecionados.extend(seg_iter.by_ref().take(reservados));
    if selecionados.len() < LIMITE {
        let falta = LIMITE - selecionados.len();
        selecionados.extend(seg_iter.take(falta));
    }
    if selecionados.len() < LIMITE {
        let falta = LIMITE - selecionados.len();
        selecionados.extend(outros_sem_prazo.into_iter().take(falta));
    }

    Pauta {
        itens: selecionados,
        indisponiveis,
        omitidos_com_prazo,
        avisos: analise.avisos,
        conflitos: analise.conflitos.len(),
        blocos_colados: analise.blocos_colados.len(),
        minutos_reuniao: analise.minutos_reuniao,
        sobrecarregado: analise.sobrecarregado,
    }
}

/// Tira da pauta o que foi resolvido depois da montagem (a resposta chegou antes da entrega).
pub fn invalidar(pauta: &Pauta, resolvidos: &[String]) -> Pauta {
    Pauta {
        itens: pauta
            .itens
            .iter()
            .filter(|i| !resolvidos.contains(&i.id))
            .cloned()
            .collect(),
        indisponiveis: pauta.indisponiveis.clone(),
        omitidos_com_prazo: pauta.omitidos_com_prazo,
        avisos: pauta.avisos.clone(),
        conflitos: pauta.conflitos,
        blocos_colados: pauta.blocos_colados,
        minutos_reuniao: pauta.minutos_reuniao,
        sobrecarregado: pauta.sobrecarregado,
    }
}

/// O texto da pauta, em pt-BR e com frases fixas. Vazia com as fontes lidas: "Nada pendente hoje.".
pub fn pauta_texto(p: &Pauta) -> String {
    let mut linhas: Vec<String> = p.itens.iter().map(linha).collect();
    if p.omitidos_com_prazo == 1 {
        linhas.push("- Mais 1 item com horário hoje.".to_string());
    } else if p.omitidos_com_prazo > 1 {
        linhas.push(format!(
            "- Mais {} itens com horário hoje.",
            p.omitidos_com_prazo
        ));
    }
    linhas.extend(p.avisos.iter().map(|a| format!("- {a}")));
    linhas.extend(
        p.indisponiveis
            .iter()
            .map(|f| format!("- Sem leitura: {}", f.rotulo())),
    );
    if linhas.is_empty() {
        return "Nada pendente hoje.".to_string();
    }
    linhas.join("\n")
}

/// A chave de uma pendência num dia: o mesmo id no mesmo dia dá a mesma chave, em qualquer execução;
/// no dia seguinte, outra. Só o hash vai ao disco, nunca o id.
pub fn chave_do_dia(id: &str, dia: i64) -> String {
    hash_id("pa", &format!("{dia}|{id}"))
}

/// A pendência já saiu num aviso deste dia? `avisados` são chaves de `chave_do_dia`.
pub fn ja_avisado(avisados: &[String], id: &str, dia: i64) -> bool {
    avisados.contains(&chave_do_dia(id, dia))
}

/// Tira da pauta o que o dia já avisou. Um item novo não some por causa de outro que já saiu.
pub fn nao_avisados(p: &Pauta, avisados: &[String], dia: i64) -> Pauta {
    Pauta {
        itens: p
            .itens
            .iter()
            .filter(|i| !ja_avisado(avisados, &i.id, dia))
            .cloned()
            .collect(),
        indisponiveis: p.indisponiveis.clone(),
        omitidos_com_prazo: p.omitidos_com_prazo,
        avisos: p.avisos.clone(),
        conflitos: p.conflitos,
        blocos_colados: p.blocos_colados,
        minutos_reuniao: p.minutos_reuniao,
        sobrecarregado: p.sobrecarregado,
    }
}

/// O que sai no aviso desta entrega. `coletada` é a pauta lida antes; `relida` é a mesma pauta lida
/// logo antes de avisar. Sai o que sumiu entre as duas (`invalidar`) e o que o dia já avisou
/// (`nao_avisados`); as fontes indisponíveis vêm da releitura. Devolve `None` quando havia
/// pendências e nenhuma sobrou: então o aviso não repete a seção. `chaves` são as pendências que
/// este aviso passa a contar como avisadas.
pub fn aviso_do_dia(
    coletada: &Pauta,
    relida: &Pauta,
    avisados: &[String],
    dia: i64,
) -> Option<(Pauta, Vec<String>)> {
    let vivos: HashSet<&str> = relida.itens.iter().map(|i| i.id.as_str()).collect();
    let resolvidos: Vec<String> = coletada
        .itens
        .iter()
        .filter(|i| !vivos.contains(i.id.as_str()))
        .map(|i| i.id.clone())
        .collect();
    let mut p = nao_avisados(&invalidar(coletada, &resolvidos), avisados, dia);
    p.indisponiveis = relida.indisponiveis.clone();
    if p.itens.is_empty() && p.indisponiveis.is_empty() && !coletada.itens.is_empty() {
        return None;
    }
    let chaves = p.itens.iter().map(|i| chave_do_dia(&i.id, dia)).collect();
    Some((p, chaves))
}

/// O resumo da J9 com a pauta no fim. O texto da J9 vem inteiro e primeiro.
pub fn resumo_com_pauta(counts_text: String, pauta: &Pauta) -> String {
    format!("{counts_text}\n\nPauta de hoje\n{}", pauta_texto(pauta))
}

fn ordem(a: &ItemPauta, b: &ItemPauta) -> Ordering {
    match (a.vence_ms, b.vence_ms) {
        (Some(x), Some(y)) => x.cmp(&y),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
    .then_with(|| a.id.cmp(&b.id))
}

fn linha(i: &ItemPauta) -> String {
    match i.vence_ms {
        Some(ms) => format!("- {}: {} · {}", i.papel.rotulo(), hora(ms), i.titulo),
        None => format!("- {}: {}", i.papel.rotulo(), i.titulo),
    }
}

fn hora(ms: i64) -> String {
    let (_, _, _, h, m) = local_parts_at(ms, TODO_TIME_ZONE);
    format!("{h:02}:{m:02}")
}

/// Espaços normalizados e no máximo 80 caracteres.
fn curto(texto: &str) -> String {
    texto
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(TITULO_CHARS)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::model::utc_ms_from_local;
    use crate::vigia::resumo::{summary_text, Counts};

    const HORA: i64 = 3_600_000;
    const DIA: i64 = 20_439;

    /// 15/12/2026 às 09:00 no horário de São Paulo.
    fn agora() -> i64 {
        utc_ms_from_local(2026, 12, 15, 9, 0, TODO_TIME_ZONE)
    }

    fn item(id: &str, fonte: Fonte, papel: Papel, titulo: &str, vence: Option<i64>) -> ItemPauta {
        ItemPauta {
            id: id.to_string(),
            fonte,
            papel,
            titulo: titulo.to_string(),
            vence_ms: vence,
            fim_ms: None,
            resolvido: false,
            ambigua: false,
        }
    }

    fn tudo_ok() -> Vec<EstadoFonte> {
        [Fonte::Conversa, Fonte::Tarefa, Fonte::Agenda]
            .into_iter()
            .map(|fonte| EstadoFonte {
                fonte,
                disponivel: true,
            })
            .collect()
    }

    fn ids(p: &Pauta) -> Vec<&str> {
        p.itens.iter().map(|i| i.id.as_str()).collect()
    }

    #[test]
    fn quatro_itens_resolve_um_e_duplica_outro_restam_tres_distintos() {
        let v = agora() + 2 * HORA;
        let mut resolvido = item(
            "conversa:a",
            Fonte::Conversa,
            Papel::DevoResponder,
            "Ana",
            Some(v),
        );
        resolvido.resolvido = true;
        let entradas = vec![
            resolvido,
            item(
                "conversa:b",
                Fonte::Conversa,
                Papel::AguardoResposta,
                "Bruno",
                Some(v + HORA),
            ),
            item(
                "agenda:c",
                Fonte::Agenda,
                Papel::Compromisso,
                "Reunião",
                Some(v + 2 * HORA),
            ),
            item(
                "tarefa:d",
                Fonte::Tarefa,
                Papel::Prazo,
                "Enviar contrato",
                Some(v),
            ),
            // O mesmo fato de d, vindo de outra fonte.
            item(
                "tarefa:d",
                Fonte::Agenda,
                Papel::Compromisso,
                "Enviar contrato",
                Some(v),
            ),
        ];
        let p = montar(entradas, &tudo_ok(), agora());
        assert_eq!(p.itens.len(), 3, "um resolvido e um duplicado somem");
        let mut distintos = ids(&p);
        distintos.sort_unstable();
        distintos.dedup();
        assert_eq!(distintos.len(), 3);
        assert!(!ids(&p).contains(&"conversa:a"));
    }

    fn duas_pendencias(v: i64) -> Vec<ItemPauta> {
        vec![
            item(
                "conversa:a",
                Fonte::Conversa,
                Papel::DevoResponder,
                "Ana",
                Some(v),
            ),
            item(
                "tarefa:b",
                Fonte::Tarefa,
                Papel::Prazo,
                "Contrato",
                Some(v + HORA),
            ),
        ]
    }

    #[test]
    fn mesmo_item_nao_avisa_duas_vezes_no_dia() {
        let v = agora() + 2 * HORA;
        let primeira = montar(duas_pendencias(v), &tudo_ok(), agora());
        let (p1, avisados) =
            aviso_do_dia(&primeira, &primeira, &[], DIA).expect("a primeira abertura avisa");
        assert_eq!(p1.itens.len(), 2);
        assert_eq!(avisados.len(), 2);

        // Reabre duas horas depois, com a mesma pauta e o que já saiu registrado.
        let segunda = montar(duas_pendencias(v), &tudo_ok(), agora() + 2 * HORA);
        assert!(
            aviso_do_dia(&segunda, &segunda, &avisados, DIA).is_none(),
            "nada novo: a seção não repete"
        );

        // Chegou um item novo: sai só ele, sem repetir os outros dois.
        let mut mais = duas_pendencias(v);
        mais.push(item(
            "agenda:c",
            Fonte::Agenda,
            Papel::Compromisso,
            "Reunião",
            Some(v + 2 * HORA),
        ));
        let nova = montar(mais, &tudo_ok(), agora() + 2 * HORA);
        let (p3, _) = aviso_do_dia(&nova, &nova, &avisados, DIA).expect("item novo avisa");
        assert_eq!(ids(&p3), vec!["agenda:c"]);
    }

    #[test]
    fn dia_seguinte_avisa_de_novo_se_continua_aberto() {
        let p = montar(duas_pendencias(agora() + HORA), &tudo_ok(), agora());
        let (_, avisados) = aviso_do_dia(&p, &p, &[], DIA).expect("avisa hoje");
        let amanha = DIA + 1;
        let (p2, _) = aviso_do_dia(&p, &p, &avisados, amanha).expect("amanhã avisa de novo");
        assert_eq!(p2.itens.len(), 2);
    }

    #[test]
    fn resolvida_entre_coleta_e_entrega_nao_avisa() {
        let v = agora() + HORA;
        let coletada = montar(duas_pendencias(v), &tudo_ok(), agora());
        // A conversa foi respondida depois da coleta e antes da releitura da entrega.
        let relida = montar(vec![duas_pendencias(v).remove(1)], &tudo_ok(), agora());
        let (p, chaves) = aviso_do_dia(&coletada, &relida, &[], DIA).expect("sobra a tarefa");
        assert_eq!(ids(&p), vec!["tarefa:b"]);
        assert_eq!(chaves, vec![chave_do_dia("tarefa:b", DIA)]);

        // Se tudo o que foi coletado sumiu, a seção some em vez de dizer "nada" com pendência.
        let vazia = montar(vec![], &tudo_ok(), agora());
        assert!(aviso_do_dia(&coletada, &vazia, &[], DIA).is_none());
    }

    #[test]
    fn chave_do_dia_e_opaca_e_muda_no_dia_seguinte() {
        let k = chave_do_dia("tarefa:b", DIA);
        assert!(k.starts_with("pa-"));
        assert!(!k.contains("tarefa"));
        assert_ne!(k, chave_do_dia("tarefa:b", DIA + 1));
        assert!(ja_avisado(std::slice::from_ref(&k), "tarefa:b", DIA));
        assert!(!ja_avisado(std::slice::from_ref(&k), "tarefa:b", DIA + 1));
    }

    #[test]
    fn resposta_antes_da_entrega_retira_a_pendencia() {
        let v = agora() + HORA;
        let p = montar(
            vec![
                item(
                    "conversa:ana",
                    Fonte::Conversa,
                    Papel::DevoResponder,
                    "Ana",
                    Some(v),
                ),
                item(
                    "tarefa:x",
                    Fonte::Tarefa,
                    Papel::Prazo,
                    "Pagar taxa",
                    Some(v + HORA),
                ),
            ],
            &tudo_ok(),
            agora(),
        );
        assert_eq!(p.itens.len(), 2);
        let depois = invalidar(&p, &["conversa:ana".to_string()]);
        assert_eq!(ids(&depois), vec!["tarefa:x"]);
    }

    #[test]
    fn duas_fontes_do_mesmo_fato_nao_geram_dois_itens() {
        let v = agora() + HORA;
        let p = montar(
            vec![
                item(
                    "agenda:ev1",
                    Fonte::Agenda,
                    Papel::Compromisso,
                    "Reunião",
                    Some(v + HORA),
                ),
                item(
                    "agenda:ev1",
                    Fonte::Tarefa,
                    Papel::Prazo,
                    "Reunião",
                    Some(v),
                ),
            ],
            &tudo_ok(),
            agora(),
        );
        assert_eq!(p.itens.len(), 1);
        assert_eq!(p.itens[0].vence_ms, Some(v), "fica o de prazo mais cedo");
    }

    #[test]
    fn fonte_indisponivel_aparece_como_tal_e_nao_como_vazia() {
        let estados = [
            EstadoFonte {
                fonte: Fonte::Tarefa,
                disponivel: false,
            },
            EstadoFonte {
                fonte: Fonte::Agenda,
                disponivel: true,
            },
        ];
        let p = montar(vec![], &estados, agora());
        assert_eq!(p.indisponiveis, vec![Fonte::Tarefa]);
        let texto = pauta_texto(&p);
        assert_eq!(texto, "- Sem leitura: tarefas");
        assert!(!texto.contains("Nada pendente hoje."));
    }

    #[test]
    fn pauta_vazia_com_fontes_ok_diz_nada_pendente() {
        let p = montar(vec![], &tudo_ok(), agora());
        assert_eq!(pauta_texto(&p), "Nada pendente hoje.");
    }

    #[test]
    fn conversa_devo_responder_sai_sem_prazo_e_com_rotulo_proprio() {
        let p = montar(
            vec![item_conversa("0a1b2c3d4e5f6071", Sinal::DevoResponder)],
            &tudo_ok(),
            agora(),
        );
        assert_eq!(pauta_texto(&p), "- Devo responder: Conversa");
        assert_eq!(p.itens[0].vence_ms, None, "conversa não tem prazo");
    }

    #[test]
    fn conversa_aguardo_resposta_sai_com_o_rotulo_de_aguardo() {
        let p = montar(
            vec![item_conversa("0a1b2c3d4e5f6071", Sinal::AguardoResposta)],
            &tudo_ok(),
            agora(),
        );
        assert_eq!(pauta_texto(&p), "- Aguardo resposta: Conversa");
    }

    #[test]
    fn email_aguardo_resposta_usa_id_opaco_e_rotulo_em_pt_br() {
        let it = item_email_aguardo(
            "em-0123456789abcdef",
            "Ana Sintética",
            "Proposta revisada",
            4,
        );
        assert_eq!(it.id, "email:em-0123456789abcdef");
        assert_eq!(it.fonte, Fonte::Email);
        assert_eq!(it.papel, Papel::AguardoResposta);
        assert_eq!(it.vence_ms, None);
        assert!(!it.ambigua);
        let p = montar(vec![it], &tudo_ok(), agora());
        assert_eq!(
            pauta_texto(&p),
            "- Aguardo resposta: Ana Sintética · Proposta revisada (há 4 dias)"
        );
        let v = view(&p);
        assert_eq!(v.itens[0].fonte, "email");
        assert_eq!(v.itens[0].papel, "aguardo_resposta");
        assert_eq!(v.itens[0].alvo, "em-0123456789abcdef");
    }

    #[test]
    fn nota_pendente_usa_id_opaco_e_rotulo_em_pt_br() {
        let longo = "Revisar nota: ".to_string() + &"a".repeat(120);
        let it = item_nota("nt-0123456789abcdef", &longo);
        assert_eq!(it.id, "nota:nt-0123456789abcdef");
        assert_eq!(it.fonte, Fonte::Nota);
        assert_eq!(it.papel, Papel::Prazo);
        assert_eq!(it.vence_ms, None);
        assert_eq!(it.titulo.chars().count(), TITULO_CHARS);

        let p = montar(vec![it], &tudo_ok(), agora());
        let v = view(&p);
        assert_eq!(v.itens[0].fonte, "nota");
        assert_eq!(v.itens[0].alvo, "nt-0123456789abcdef");

        let ind = montar(
            vec![],
            &[EstadoFonte {
                fonte: Fonte::Nota,
                disponivel: false,
            }],
            agora(),
        );
        assert_eq!(pauta_texto(&ind), "- Sem leitura: notas");
    }

    #[test]
    fn origem_ambigua_abre_a_conversa_sem_criar_compromisso() {
        let it = item_conversa("0a1b2c3d4e5f6071", Sinal::OrigemAmbigua);
        assert_eq!(it.vence_ms, None, "sem prazo inventado");
        assert_ne!(it.papel, Papel::Prazo);
        assert_ne!(it.papel, Papel::Compromisso);
        let p = montar(vec![it], &tudo_ok(), agora());
        // O texto diz que a origem está em dúvida e não traz horário: nada foi agendado.
        assert_eq!(
            pauta_texto(&p),
            "- Devo responder: Conversa, origem a confirmar"
        );
    }

    #[test]
    fn a_visao_do_painel_leva_o_alvo_de_cada_fonte_e_marca_a_ambigua() {
        let p = montar(
            vec![
                item(
                    "tarefa:t-1",
                    Fonte::Tarefa,
                    Papel::Prazo,
                    "Enviar orçamento",
                    Some(agora() + HORA),
                ),
                item(
                    "agenda:ev-9",
                    Fonte::Agenda,
                    Papel::Compromisso,
                    "Reunião",
                    Some(agora() + 2 * HORA),
                ),
                item_conversa("cartao01", Sinal::OrigemAmbigua),
                item_conversa("cartao02", Sinal::AguardoResposta),
            ],
            &[EstadoFonte {
                fonte: Fonte::Email,
                disponivel: false,
            }],
            agora(),
        );
        let v = view(&p);
        let por_id = |id: &str| v.itens.iter().find(|i| i.id == id).unwrap();
        assert_eq!(por_id("tarefa:t-1").alvo, "t-1");
        assert_eq!(por_id("tarefa:t-1").fonte, "tarefa");
        assert_eq!(por_id("tarefa:t-1").papel, "prazo");
        assert!(!por_id("tarefa:t-1").ambigua);
        assert_eq!(por_id("agenda:ev-9").alvo, "ev-9");
        assert_eq!(por_id("agenda:ev-9").fonte, "agenda");
        assert_eq!(por_id("conversa:cartao01").alvo, "cartao01");
        assert_eq!(por_id("conversa:cartao01").papel, "devo_responder");
        assert!(por_id("conversa:cartao01").ambigua, "origem a confirmar");
        assert!(!por_id("conversa:cartao02").ambigua);
        assert_eq!(por_id("conversa:cartao02").papel, "aguardo_resposta");
        assert_eq!(v.indisponiveis, vec!["email"]);
        let json = serde_json::to_value(&v).unwrap();
        assert_eq!(
            json["itens"][0]["venceMs"],
            serde_json::json!(agora() + HORA)
        );
        assert_eq!(json["indisponiveis"], serde_json::json!(["email"]));
    }

    #[test]
    fn id_da_conversa_e_opaco_e_estavel() {
        let jid = "5511900000001@s.whatsapp.net";
        let cartao = crate::whatsapp::kanban::card_id(jid);
        let it = item_conversa(&cartao, Sinal::DevoResponder);
        assert_eq!(it.id, format!("conversa:{cartao}"));
        assert_eq!(cartao.len(), 16, "oito bytes em hexadecimal");
        assert!(cartao.chars().all(|c| c.is_ascii_hexdigit()));
        assert!(!it.id.contains("5511900000001"), "o id não leva o número");
        assert!(
            !it.titulo.contains('@'),
            "o título não leva o id da conversa"
        );
        // Mesma conversa, mesmo id, em outra leitura.
        assert_eq!(
            item_conversa(
                &crate::whatsapp::kanban::card_id(jid),
                Sinal::AguardoResposta
            )
            .id,
            it.id
        );
    }

    #[test]
    fn conversa_respondida_sai_da_pauta_mesmo_depois_de_montada() {
        // A resposta chega antes da entrega: a conversa sai e a tarefa fica.
        let p = montar(
            vec![
                item_conversa("aaaaaaaaaaaaaaaa", Sinal::DevoResponder),
                item(
                    "tarefa:x",
                    Fonte::Tarefa,
                    Papel::Prazo,
                    "Pagar taxa",
                    Some(agora() + HORA),
                ),
            ],
            &tudo_ok(),
            agora(),
        );
        assert_eq!(p.itens.len(), 2);
        let depois = invalidar(&p, &["conversa:aaaaaaaaaaaaaaaa".to_string()]);
        assert_eq!(ids(&depois), vec!["tarefa:x"]);
    }

    #[test]
    fn conversa_com_fonte_ok_nao_mostra_sem_leitura() {
        let p = montar(
            vec![item_conversa("aaaaaaaaaaaaaaaa", Sinal::DevoResponder)],
            &tudo_ok(),
            agora(),
        );
        assert!(p.indisponiveis.is_empty());
        let texto = pauta_texto(&p);
        assert!(!texto.contains("Sem leitura"), "texto: {texto}");
    }

    #[test]
    fn conversas_indisponiveis_aparecem_como_sem_leitura() {
        let estados = [EstadoFonte {
            fonte: Fonte::Conversa,
            disponivel: false,
        }];
        let p = montar(vec![], &estados, agora());
        assert_eq!(pauta_texto(&p), "- Sem leitura: conversas");
    }

    #[test]
    fn ordem_por_prazo_e_limite_de_oito() {
        let mut entradas: Vec<ItemPauta> = (0..9)
            .map(|i| {
                item(
                    &format!("tarefa:{i}"),
                    Fonte::Tarefa,
                    Papel::Prazo,
                    "Tarefa",
                    Some(agora() + (9 - i) * HORA),
                )
            })
            .collect();
        entradas.push(item(
            "tarefa:sem",
            Fonte::Tarefa,
            Papel::Prazo,
            "Sem prazo",
            None,
        ));
        let p = montar(entradas, &tudo_ok(), agora());
        // Mais cedo primeiro: i=8 (1 h), ..., i=1 (8 h). Fica de fora i=0 (9 h) e o sem prazo.
        let esperado: Vec<String> = (1..=8).rev().map(|i| format!("tarefa:{i}")).collect();
        assert_eq!(
            ids(&p),
            esperado.iter().map(String::as_str).collect::<Vec<_>>()
        );
    }

    #[test]
    fn item_vencido_ha_mais_de_um_dia_some() {
        let p = montar(
            vec![
                item(
                    "tarefa:velho",
                    Fonte::Tarefa,
                    Papel::Prazo,
                    "Velho",
                    Some(agora() - 25 * HORA),
                ),
                item(
                    "tarefa:ontem",
                    Fonte::Tarefa,
                    Papel::Prazo,
                    "Ontem",
                    Some(agora() - 23 * HORA),
                ),
            ],
            &tudo_ok(),
            agora(),
        );
        assert_eq!(ids(&p), vec!["tarefa:ontem"]);
    }

    #[test]
    fn titulo_e_cortado_em_oitenta_caracteres() {
        let longo = format!("  {}  ", "palavra ".repeat(30));
        let p = montar(
            vec![item("tarefa:l", Fonte::Tarefa, Papel::Prazo, &longo, None)],
            &tudo_ok(),
            agora(),
        );
        let titulo = &p.itens[0].titulo;
        assert_eq!(titulo.chars().count(), 80);
        assert!(!titulo.starts_with(' '));
    }

    #[test]
    fn o_horario_sai_em_hora_local() {
        let p = montar(
            vec![item(
                "agenda:r",
                Fonte::Agenda,
                Papel::Compromisso,
                "Reunião",
                Some(agora() + HORA),
            )],
            &tudo_ok(),
            agora(),
        );
        assert_eq!(pauta_texto(&p), "- Compromisso: 10:00 · Reunião");
    }

    #[test]
    fn resumo_com_pauta_mantem_o_texto_da_j9_intacto_no_inicio() {
        let base = summary_text(&Counts::default());
        let p = montar(
            vec![item(
                "tarefa:p",
                Fonte::Tarefa,
                Papel::Prazo,
                "Pagar taxa",
                Some(agora() + HORA),
            )],
            &tudo_ok(),
            agora(),
        );
        let texto = resumo_com_pauta(base.clone(), &p);
        assert!(texto.starts_with(&base));
        assert!(texto.contains("Pauta de hoje\n- Prazo: 10:00 · Pagar taxa"));
    }

    #[test]
    fn item_promessa_gera_codigo_e_texto_sem_corpo_de_mensagem() {
        let it = item_promessa("prom-1", "Ana Sintética", Some("2026-12-15"));
        assert_eq!(it.id, "promessa:prom-1");
        assert_eq!(it.fonte, Fonte::Promessa);
        assert_eq!(it.papel, Papel::Promessa);
        assert_eq!(it.titulo, "Ana Sintética · prazo 2026-12-15");

        let p = montar(vec![it], &tudo_ok(), agora());
        let v = view(&p);
        assert_eq!(v.itens.len(), 1);
        assert_eq!(v.itens[0].fonte, "promessa");
        assert_eq!(v.itens[0].papel, "promessa");
        assert_eq!(v.itens[0].alvo, "prom-1");
        assert_eq!(
            pauta_texto(&p),
            "- Promessa: Ana Sintética · prazo 2026-12-15"
        );
    }

    fn compromisso(id: &str, titulo: &str, inicio_ms: i64, fim_ms: i64) -> ItemPauta {
        ItemPauta {
            id: id.to_string(),
            fonte: Fonte::Agenda,
            papel: Papel::Compromisso,
            titulo: titulo.to_string(),
            vence_ms: Some(inicio_ms),
            fim_ms: Some(fim_ms),
            resolvido: false,
            ambigua: false,
        }
    }

    #[test]
    fn dez_itens_com_horario_mais_duas_conversas_ou_emails_mantem_ambos_sem_horario() {
        let mut entradas: Vec<ItemPauta> = (0..10)
            .map(|i| {
                item(
                    &format!("tarefa:{i:02}"),
                    Fonte::Tarefa,
                    Papel::Prazo,
                    &format!("Tarefa {i}"),
                    Some(agora() + (10 - i) * HORA),
                )
            })
            .collect();
        entradas.push(item_conversa("aaaa1111bbbb2222", Sinal::DevoResponder));
        entradas.push(item_email_aguardo(
            "em-0011223344556677",
            "Ana Sintética",
            "Orçamento",
            2,
        ));

        let p = montar(entradas, &tudo_ok(), agora());
        assert_eq!(p.itens.len(), LIMITE);
        assert_eq!(p.omitidos_com_prazo, 4, "10 com horário menos 6 vagas");
        let lista = ids(&p);
        assert!(lista.contains(&"conversa:aaaa1111bbbb2222"));
        assert!(lista.contains(&"email:em-0011223344556677"));
        // Os 6 itens com horário mantêm ordem cronológica (i=9 até i=4).
        let esperados_com_prazo: Vec<String> =
            (4..=9).rev().map(|i| format!("tarefa:{i:02}")).collect();
        assert_eq!(
            &lista[..6],
            esperados_com_prazo
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>()
                .as_slice()
        );
        let texto = pauta_texto(&p);
        assert!(texto.contains("- Mais 4 itens com horário hoje."));
    }

    #[test]
    fn sete_itens_com_horario_mais_promessa_e_nota_mantem_ambos_no_limite() {
        let mut entradas: Vec<ItemPauta> = (0..7)
            .map(|i| {
                item(
                    &format!("tarefa:{i:02}"),
                    Fonte::Tarefa,
                    Papel::Prazo,
                    &format!("Tarefa {i}"),
                    Some(agora() + (7 - i) * HORA),
                )
            })
            .collect();
        entradas.push(item_promessa("prom-1", "Ana Sintética", Some("2026-12-15")));
        entradas.push(item_nota("nota-1", "Revisar ata do Projeto Orion"));

        let p = montar(entradas, &tudo_ok(), agora());
        assert_eq!(p.itens.len(), LIMITE);
        assert_eq!(p.omitidos_com_prazo, 1, "7 com horário menos 6 vagas");
        let lista = ids(&p);
        assert!(lista.contains(&"promessa:prom-1"));
        assert!(lista.contains(&"nota:nota-1"));
        // Os 6 itens com horário mantêm ordem cronológica (i=6 até i=1).
        let esperados_com_prazo: Vec<String> =
            (1..=6).rev().map(|i| format!("tarefa:{i:02}")).collect();
        assert_eq!(
            &lista[..6],
            esperados_com_prazo
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>()
                .as_slice()
        );
        // Ordem determinística dos seguimentos sem horário por id: nota antes de promessa.
        assert_eq!(&lista[6..], &["nota:nota-1", "promessa:prom-1"]);
        assert!(pauta_texto(&p).contains("- Mais 1 item com horário hoje."));
    }

    #[test]
    fn detecta_sobreposicao_blocos_colados_e_ignora_dia_inteiro() {
        let min = 60_000;
        let t0 = agora();
        let entradas = vec![
            // Sobreposição: 10:00–11:00 e 10:30–11:30.
            compromisso("agenda:1", "Alinhamento", t0 + HORA, t0 + 2 * HORA),
            compromisso("agenda:2", "Revisão", t0 + 90 * min, t0 + 150 * min),
            // Colado com 3 min de folga após 11:30 -> 11:33–12:00.
            compromisso("agenda:3", "Rápida", t0 + 153 * min, t0 + 180 * min),
            // 5 min de folga exata (12:05–12:30): NÃO é colado.
            compromisso("agenda:4", "Depois", t0 + 185 * min, t0 + 210 * min),
            // Dia inteiro (vence_ms: None): ignorado na checagem de conflitos.
            ItemPauta {
                id: "agenda:allday".to_string(),
                fonte: Fonte::Agenda,
                papel: Papel::Compromisso,
                titulo: "Feriado".to_string(),
                vence_ms: None,
                fim_ms: None,
                resolvido: false,
                ambigua: false,
            },
        ];

        let p = montar(entradas, &tudo_ok(), t0);
        assert_eq!(p.conflitos, 1);
        assert_eq!(p.blocos_colados, 1);
        assert!(!p.sobrecarregado);
        assert!(p
            .avisos
            .iter()
            .any(|a| a.contains("Conflito de horário às 10:30–11:00")));
        assert!(p
            .avisos
            .iter()
            .any(|a| a.contains("1 bloco seguido sem pausa")));

        let v = view(&p);
        assert_eq!(v.conflitos, 1);
        assert_eq!(v.blocos_colados, 1);
        assert_eq!(v.itens[0].fim_ms, Some(t0 + 2 * HORA));
    }

    #[test]
    fn detecta_dia_sobrecarregado_por_reunioes_e_tarefas() {
        let t0 = agora();
        let mut entradas = vec![
            // 3h30 de reuniões (210 min >= 180 min) + 4 tarefas (>= 4) => sobrecarregado.
            compromisso("agenda:1", "Bloco 1", t0 + HORA, t0 + 3 * HORA),
            compromisso(
                "agenda:2",
                "Bloco 2",
                t0 + 4 * HORA,
                t0 + 5 * HORA + 30 * 60_000,
            ),
        ];
        for i in 0..4 {
            entradas.push(item(
                &format!("tarefa:{i}"),
                Fonte::Tarefa,
                Papel::Prazo,
                "Tarefa",
                Some(t0 + (i + 1) * HORA),
            ));
        }

        let p = montar(entradas, &tudo_ok(), t0);
        assert_eq!(p.minutos_reuniao, 210);
        assert!(p.sobrecarregado);
        assert!(p
            .avisos
            .iter()
            .any(|a| a.contains("Dia pesado: 3h30 em reuniões e 4 tarefas hoje.")));
        assert!(pauta_texto(&p).contains("Dia pesado: 3h30 em reuniões e 4 tarefas hoje."));
    }

    #[test]
    fn fonte_de_agenda_ou_tarefa_indisponivel_suprime_conflito_e_sobrecarga() {
        let t0 = agora();
        let make_entradas = || {
            let mut v = vec![
                compromisso("agenda:1", "Reunião A", t0 + HORA, t0 + 4 * HORA),
                compromisso("agenda:2", "Reunião B", t0 + 2 * HORA, t0 + 5 * HORA),
            ];
            for i in 0..5 {
                v.push(item(
                    &format!("tarefa:{i}"),
                    Fonte::Tarefa,
                    Papel::Prazo,
                    "Tarefa",
                    Some(t0 + HORA),
                ));
            }
            v
        };

        let sem_agenda = [
            EstadoFonte {
                fonte: Fonte::Agenda,
                disponivel: false,
            },
            EstadoFonte {
                fonte: Fonte::Tarefa,
                disponivel: true,
            },
        ];
        let p_sem_agenda = montar(make_entradas(), &sem_agenda, t0);
        assert_eq!(p_sem_agenda.conflitos, 0);
        assert!(!p_sem_agenda.sobrecarregado);
        assert!(p_sem_agenda.avisos.is_empty());
        assert!(pauta_texto(&p_sem_agenda).contains("- Sem leitura: agenda"));

        let sem_tarefas = [
            EstadoFonte {
                fonte: Fonte::Agenda,
                disponivel: true,
            },
            EstadoFonte {
                fonte: Fonte::Tarefa,
                disponivel: false,
            },
        ];
        let p_sem_tarefas = montar(make_entradas(), &sem_tarefas, t0);
        assert_eq!(p_sem_tarefas.conflitos, 0);
        assert!(!p_sem_tarefas.sobrecarregado);
        assert!(p_sem_tarefas.avisos.is_empty());
        assert!(pauta_texto(&p_sem_tarefas).contains("- Sem leitura: tarefas"));
    }
}
