// A pauta do dia (AP01): o que o dono precisa tratar hoje, já sem o que foi resolvido e sem o que
// se repete. Funções puras, sem modelo e sem E/S: quem chama lê as fontes e passa só ids opacos,
// títulos curtos e prazos. Nunca guarda corpo de mensagem.
//
// Fonte indisponível não vira "vazia": aparece como "Sem leitura".

use std::cmp::Ordering;
use std::collections::HashSet;

use crate::proativo::estado::hash_id;
use crate::tasks::model::{local_parts_at, TODO_TIME_ZONE};

/// Quantos itens a pauta mostra. O resto some sem erro.
const LIMITE: usize = 8;
/// Um item vencido há mais que isso não entra mais na pauta.
const VENCIDO_MS: i64 = 24 * 3_600_000;
/// Quanto de um título sai no texto.
const TITULO_CHARS: usize = 80;

/// De onde veio o item. Email e Orbit ainda não têm produtor (AP01.2).
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fonte {
    Conversa,
    Tarefa,
    Agenda,
    Email,
    Orbit,
}

impl Fonte {
    fn rotulo(self) -> &'static str {
        match self {
            Fonte::Conversa => "conversas",
            Fonte::Tarefa => "tarefas",
            Fonte::Agenda => "agenda",
            Fonte::Email => "e-mail",
            Fonte::Orbit => "Orbit",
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
}

impl Papel {
    fn rotulo(self) -> &'static str {
        match self {
            Papel::DevoResponder => "Devo responder",
            Papel::AguardoResposta => "Aguardo resposta",
            Papel::Compromisso => "Compromisso",
            Papel::Prazo => "Prazo",
        }
    }
}

/// Uma pendência. `id` é opaco (p.ex. "tarefa:abc"): dois itens com o mesmo id são o mesmo fato.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ItemPauta {
    pub id: String,
    pub fonte: Fonte,
    pub papel: Papel,
    pub titulo: String,
    pub vence_ms: Option<i64>,
    pub resolvido: bool,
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
#[allow(dead_code)] // AP01.2: a entrega chama isto quando a resposta chega antes do envio.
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

/// A chave da pauta de um dia: a mesma pauta no mesmo dia dá a mesma chave, em qualquer execução.
#[allow(dead_code)] // AP01.2: a entrega guarda a chave do último aviso.
pub fn chave_do_dia(p: &Pauta, dia: i64) -> String {
    let mut ids: Vec<&str> = p.itens.iter().map(|i| i.id.as_str()).collect();
    ids.sort_unstable();
    hash_id("pauta", &format!("{dia}|{}", ids.join("|")))
}

/// A segunda abertura do dia com a mesma pauta não dispara aviso novo.
#[allow(dead_code)] // AP01.2: a entrega consulta a chave do último aviso antes de avisar.
pub fn ja_avisado(chave_anterior: Option<&str>, atual: &str) -> bool {
    chave_anterior == Some(atual)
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

    #[test]
    fn segunda_abertura_do_dia_nao_dispara_novo_aviso() {
        let v = agora() + 2 * HORA;
        let entradas = || {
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
        };
        let primeira = montar(entradas(), &tudo_ok(), agora());
        let chave = chave_do_dia(&primeira, DIA);
        assert!(!ja_avisado(None, &chave), "a primeira abertura avisa");

        // Reabre duas horas depois, com a mesma pauta.
        let segunda = montar(entradas(), &tudo_ok(), agora() + 2 * HORA);
        assert!(ja_avisado(Some(&chave), &chave_do_dia(&segunda, DIA)));

        // Chegou um item novo: isso sim é aviso novo.
        let mut mais = entradas();
        mais.push(item(
            "agenda:c",
            Fonte::Agenda,
            Papel::Compromisso,
            "Reunião",
            Some(v + 2 * HORA),
        ));
        let nova = montar(mais, &tudo_ok(), agora() + 2 * HORA);
        assert!(!ja_avisado(Some(&chave), &chave_do_dia(&nova, DIA)));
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
}
