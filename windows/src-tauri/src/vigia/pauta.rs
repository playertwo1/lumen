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
    pub resolvido: bool,
    pub ambigua: bool,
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
    pub ambigua: bool,
    pub alvo: String,
}

/// A pauta inteira como o painel a recebe. `indisponiveis` traz os códigos das fontes que não responderam.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PautaView {
    pub itens: Vec<ItemView>,
    pub indisponiveis: Vec<&'static str>,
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
                ambigua: i.ambigua,
                alvo: i
                    .id
                    .split_once(':')
                    .map_or_else(String::new, |(_, alvo)| alvo.to_string()),
            })
            .collect(),
        indisponiveis: p.indisponiveis.iter().map(|f| f.codigo()).collect(),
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
}

/// Monta a pauta: tira o resolvido e o vencido há muito, junta o que se repete (fica o de prazo
/// mais cedo), ordena por prazo, corta em 8 e anota as fontes que não responderam.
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
    itens.truncate(LIMITE);
    let indisponiveis = estados
        .iter()
        .filter(|e| !e.disponivel)
        .map(|e| e.fonte)
        .collect();
    Pauta {
        itens,
        indisponiveis,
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
    }
}

/// O texto da pauta, em pt-BR e com frases fixas. Vazia com as fontes lidas: "Nada pendente hoje.".
pub fn pauta_texto(p: &Pauta) -> String {
    let mut linhas: Vec<String> = p.itens.iter().map(linha).collect();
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
}
