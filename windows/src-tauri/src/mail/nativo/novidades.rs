// Aviso de e-mail novo no Gmail (spec docs/superpowers/specs/2026-12-28-aviso-email-novo.md).
//
// A cada 15 s o Lumen pergunta a cada conta Gmail conectada se chegou mensagem não lida na
// Entrada, pelo `historyId` (só na memória, nunca em disco). A primeira leitura de uma conta só
// guarda o ponto de partida: mensagem antiga nunca é anunciada. Quem decide o que aparece é
// `mail/mod.rs`; aqui ficam a consulta, o filtro e os textos.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::{LazyLock, Mutex};

use serde_json::Value;

use super::gmail;
use super::graph::Chamada;
use super::{Conta, Provedor};
use crate::mail::outlook::Message;
use crate::mochi::sanitize::sanitize_external_text;

/// Quantas mensagens novas são buscadas (as mais recentes) por rodada.
const BUSCA_MAX: usize = 5;
/// Quantas mensagens novas ficam guardadas para o cartão.
pub const MAX_NOVAS: usize = 5;
const VALIDADE_MS: i64 = 24 * 60 * 60 * 1000;
/// Rótulos que tiram a mensagem do aviso (mesmo critério da aba Principal do Gmail).
const ROTULOS_FORA: [&str; 7] = [
    "SENT",
    "DRAFT",
    "SPAM",
    "TRASH",
    "CATEGORY_PROMOTIONS",
    "CATEGORY_SOCIAL",
    "CATEGORY_FORUMS",
];

/// A regra do aviso, num lugar só: na Entrada, não lida e fora das abas e pastas de ruído. Sem a
/// lista de rótulos (`None`) a mensagem passa; quem tem a lista confere a regra.
pub fn e_aviso(rotulos: Option<&[&str]>) -> bool {
    match rotulos {
        None => true,
        Some(r) => {
            r.contains(&"INBOX")
                && r.contains(&"UNREAD")
                && !ROTULOS_FORA.iter().any(|f| r.contains(f))
        }
    }
}

fn rotulos_de(v: &Value) -> Option<Vec<&str>> {
    v.get("labelIds")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).collect())
}

/// Estado guardado entre rodadas: só na memória.
#[derive(Default)]
pub struct Estado {
    /// `historyId` de cada conta Gmail já conhecida.
    cursores: HashMap<String, String>,
    /// Último erro registrado, para o log não repetir o mesmo.
    ultimo_erro: Option<String>,
}

static ESTADO: LazyLock<Mutex<Estado>> = LazyLock::new(|| Mutex::new(Estado::default()));

/// Resultado de uma rodada sobre todas as contas Gmail.
#[derive(Debug, Default, PartialEq)]
pub struct Rodada {
    /// Até `MAX_NOVAS`, mais recentes primeiro, ainda não lidas.
    pub novas: Vec<Message>,
    /// Quantas chegaram desde a rodada anterior (sem as já lidas ou apagadas).
    pub total: usize,
    /// Erros das contas nesta rodada.
    pub erros: Vec<String>,
    /// Texto dos erros, só quando mudou desde a rodada anterior (para o log).
    pub erro_novo: Option<String>,
    /// Contas consultadas sem erro.
    pub ok: usize,
}

impl Rodada {
    /// Nenhuma conta respondeu: a próxima rodada espera mais.
    pub fn falhou(&self) -> bool {
        self.ok == 0 && !self.erros.is_empty()
    }
}

/// Espera até a próxima rodada, dado quantas falhas seguidas já houve (0 = a última deu certo).
pub fn espera_segundos(falhas_seguidas: u32) -> u64 {
    match falhas_seguidas {
        0 => 15,
        1 => 30,
        2 => 60,
        _ => 120,
    }
}

/// Espera enquanto o aviso está pausado, com a pílula desligada ou sem conta Gmail.
pub const ESPERA_PARADO_SEGUNDOS: u64 = 60;

/// Esquece os `historyId`: quando o aviso é desligado, ligar de novo não anuncia o que chegou antes.
pub fn esquecer() {
    let mut e = ESTADO.lock().unwrap_or_else(|x| x.into_inner());
    e.cursores.clear();
    e.ultimo_erro = None;
}

/// Uma rodada real: consulta o Gmail das contas conectadas com o token de cada uma.
pub async fn rodada(contas: &[Conta]) -> Rodada {
    let mut estado = std::mem::take(&mut *ESTADO.lock().unwrap_or_else(|x| x.into_inner()));
    let r = verificar(
        &mut estado,
        contas,
        &|c: Conta, ch: Chamada| async move { super::chamar(&c, &ch).await },
        super::offset(),
    )
    .await;
    *ESTADO.lock().unwrap_or_else(|x| x.into_inner()) = estado;
    r
}

/// Ids das mensagens que entraram na Entrada não lidas, do mais antigo para o mais novo, sem
/// repetir. Ignora as que também estão em rascunho, enviadas, lixo, spam ou nas abas de
/// promoções, redes sociais e fóruns.
pub fn ids_novos(v: &Value) -> Vec<String> {
    let mut vistos = HashSet::new();
    let mut ids = Vec::new();
    for historia in v
        .get("history")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let adicionadas = historia.get("messagesAdded").and_then(Value::as_array);
        for ma in adicionadas.into_iter().flatten() {
            let Some(m) = ma.get("message") else {
                continue;
            };
            let rotulos = rotulos_de(m);
            let id = m
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty());
            if let (true, Some(id)) = (e_aviso(rotulos.as_deref()), id) {
                if vistos.insert(id.to_string()) {
                    ids.push(id.to_string());
                }
            }
        }
    }
    ids
}

fn id_de_valor(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// A rodada sobre as contas dadas (só as Gmail). Uma conta com erro não para as outras, e o
/// cursor dela não avança, então nada se perde: a próxima rodada tenta de novo.
pub async fn verificar<F, Fut>(
    estado: &mut Estado,
    contas: &[Conta],
    chamar: &F,
    offset: i64,
) -> Rodada
where
    F: Fn(Conta, Chamada) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    estado
        .cursores
        .retain(|id, _| contas.iter().any(|c| &c.id == id));
    let mut r = Rodada::default();
    let mut erros = Vec::new();
    for c in contas.iter().filter(|c| c.provedor == Provedor::Gmail) {
        match conta(estado, c, chamar, offset).await {
            Ok((novas, total)) => {
                r.ok += 1;
                r.novas.extend(novas);
                r.total += total;
            }
            Err(e) => erros.push(e),
        }
    }
    r.novas.sort_by_key(|m| std::cmp::Reverse(m.date));
    r.novas.truncate(MAX_NOVAS);
    let texto = (!erros.is_empty()).then(|| erros.join(" | "));
    if texto != estado.ultimo_erro {
        r.erro_novo = texto.clone();
    }
    estado.ultimo_erro = texto;
    r.erros = erros;
    r
}

/// Uma conta: (mensagens novas não lidas, quantas chegaram).
async fn conta<F, Fut>(
    estado: &mut Estado,
    c: &Conta,
    chamar: &F,
    offset: i64,
) -> Result<(Vec<Message>, usize), String>
where
    F: Fn(Conta, Chamada) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let Some(cursor) = estado.cursores.get(&c.id).cloned() else {
        let id = inicio(c, chamar).await?;
        estado.cursores.insert(c.id.clone(), id);
        return Ok((Vec::new(), 0));
    };
    let resposta = match chamar(c.clone(), gmail::historico(&cursor)).await {
        Ok(v) => v,
        Err(e) if gmail::e_erro_404(&e) => {
            // O historyId expirou: começa de novo, sem anunciar nada.
            estado.cursores.remove(&c.id);
            let id = inicio(c, chamar).await?;
            estado.cursores.insert(c.id.clone(), id);
            return Ok((Vec::new(), 0));
        }
        Err(e) => return Err(e),
    };
    let ids = ids_novos(&resposta);
    let mut novas = Vec::new();
    let mut sumiram = 0;
    for id in ids.iter().rev().take(BUSCA_MAX) {
        match chamar(c.clone(), gmail::cabecalhos(id)).await {
            Ok(v) => match gmail::mensagem(&v, &c.id, &c.email, offset) {
                Some(m) if m.unread && e_aviso(rotulos_de(&v).as_deref()) => novas.push(m),
                _ => sumiram += 1,
            },
            Err(e) if gmail::e_erro_404(&e) => sumiram += 1,
            Err(e) => return Err(e),
        }
    }
    if let Some(novo) = resposta.get("historyId").and_then(id_de_valor) {
        estado.cursores.insert(c.id.clone(), novo);
    }
    Ok((novas, ids.len() - sumiram))
}

/// O ponto de partida de uma conta: o `historyId` atual do perfil.
async fn inicio<F, Fut>(c: &Conta, chamar: &F) -> Result<String, String>
where
    F: Fn(Conta, Chamada) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let perfil = chamar(c.clone(), gmail::perfil()).await?;
    perfil
        .get("historyId")
        .and_then(id_de_valor)
        .ok_or_else(|| "Resposta do Gmail sem historyId.".to_string())
}

fn limpo(s: &str) -> String {
    sanitize_external_text(s, 100)
}

fn nome_ou_endereco(m: &Message) -> String {
    if m.sender_name.trim().is_empty() {
        limpo(&m.address)
    } else {
        limpo(&m.sender_name)
    }
}

/// Título e detalhe do aviso. Uma mensagem: quem enviou e o assunto. Duas ou mais: quantas, e
/// até três remetentes diferentes.
pub fn aviso(novas: &[Message], total: usize) -> Option<(String, String)> {
    match total {
        0 => None,
        1 => match novas.first() {
            Some(m) => {
                let quem = nome_ou_endereco(m);
                let assunto = limpo(&m.subject);
                let assunto = if assunto.is_empty() {
                    "(sem assunto)".to_string()
                } else {
                    assunto
                };
                let quem = if quem.is_empty() {
                    "Novo e-mail".to_string()
                } else {
                    quem
                };
                Some((quem, assunto))
            }
            None => Some(("1 e-mail novo".to_string(), String::new())),
        },
        n => {
            let mut nomes: Vec<String> = Vec::new();
            for m in novas {
                let nome = nome_ou_endereco(m);
                if !nome.is_empty() && !nomes.contains(&nome) {
                    nomes.push(nome);
                }
                if nomes.len() == 3 {
                    break;
                }
            }
            Some((format!("{n} e-mails novos"), nomes.join(", ")))
        }
    }
}

/// Junta as mensagens que chegaram às guardadas: sem repetir, só as das últimas 24 h, as mais
/// recentes primeiro, no máximo `MAX_NOVAS`.
pub fn juntar_novas(atuais: &[Message], chegaram: &[Message], agora_ms: i64) -> Vec<Message> {
    let mut vistos = HashSet::new();
    let mut todas: Vec<Message> = chegaram
        .iter()
        .chain(atuais.iter())
        .filter(|m| vistos.insert(m.entry_id.clone()))
        .filter(|m| agora_ms - m.date <= VALIDADE_MS)
        .cloned()
        .collect();
    todas.sort_by_key(|m| std::cmp::Reverse(m.date));
    todas.truncate(MAX_NOVAS);
    todas
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;
    use serde_json::json;

    const AGORA: i64 = 1_790_000_000_000;

    fn block_on<F: Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    fn conta(id: &str) -> Conta {
        Conta {
            id: id.into(),
            provedor: Provedor::Gmail,
            email: format!("{id}@example.com"),
            nome: String::new(),
            conectada_em: 0,
            client_id: String::new(),
        }
    }

    fn historia(entradas: &[(&str, &[&str])]) -> Value {
        let adicionadas: Vec<Value> = entradas
            .iter()
            .map(|(id, rotulos)| json!({ "message": { "id": id, "labelIds": rotulos } }))
            .collect();
        json!({ "history": [{ "id": "1", "messagesAdded": adicionadas }], "historyId": "200" })
    }

    const CAIXA: &[&str] = &["INBOX", "UNREAD"];

    fn msg(id: &str, de: &str, assunto: &str, lidas: bool, data: i64) -> Value {
        let rotulos: Vec<&str> = if lidas {
            vec!["INBOX"]
        } else {
            vec!["INBOX", "UNREAD"]
        };
        json!({
            "id": id,
            "labelIds": rotulos,
            "internalDate": data.to_string(),
            "payload": { "headers": [
                { "name": "From", "value": de },
                { "name": "Subject", "value": assunto }
            ]}
        })
    }

    /// Respostas do Gmail por conta e caminho (sem a consulta).
    #[derive(Default)]
    struct Fake {
        respostas: RefCell<HashMap<String, Result<Value, String>>>,
    }

    impl Fake {
        fn poe(&self, conta: &str, caminho: &str, r: Result<Value, String>) {
            self.respostas
                .borrow_mut()
                .insert(format!("{conta}|{caminho}"), r);
        }
        fn responde(&self, c: &Conta, ch: &Chamada) -> Result<Value, String> {
            let caminho = ch.caminho.split('?').next().unwrap_or("");
            let chave = format!("{}|{caminho}", c.id);
            self.respostas
                .borrow()
                .get(&chave)
                .cloned()
                .unwrap_or_else(|| Err(format!("sem resposta para {chave}")))
        }
    }

    fn rodar(estado: &mut Estado, contas: &[Conta], fake: &Fake) -> Rodada {
        block_on(verificar(
            estado,
            contas,
            &|c: Conta, ch: Chamada| std::future::ready(fake.responde(&c, &ch)),
            0,
        ))
    }

    const HIST: &str = "/users/me/history";
    const PERFIL: &str = "/users/me/profile";

    #[test]
    fn filtro_de_ids_novos() {
        let v = historia(&[
            ("a", CAIXA),
            ("promo", &["INBOX", "UNREAD", "CATEGORY_PROMOTIONS"]),
            ("social", &["INBOX", "UNREAD", "CATEGORY_SOCIAL"]),
            ("enviada", &["SENT", "INBOX", "UNREAD"]),
            ("lida", &["INBOX"]),
            ("fora", &["UNREAD"]),
            ("rascunho", &["DRAFT", "INBOX", "UNREAD"]),
            ("lixo", &["TRASH", "INBOX", "UNREAD"]),
            ("spam", &["SPAM", "INBOX", "UNREAD"]),
            ("forum", &["INBOX", "UNREAD", "CATEGORY_FORUMS"]),
            ("b", CAIXA),
            ("a", CAIXA),
        ]);
        assert_eq!(ids_novos(&v), vec!["a", "b"]);
        assert!(ids_novos(&json!({ "historyId": "9" })).is_empty());
    }

    #[test]
    fn mensagem_sem_labelids_no_historico_nao_some() {
        let v =
            json!({ "history": [{ "messagesAdded": [{ "message": { "id": "sem-rotulos" } }] }] });
        assert_eq!(ids_novos(&v), vec!["sem-rotulos"]);
    }

    #[test]
    fn busca_confere_a_regra_com_os_rotulos_da_mensagem() {
        let fake = Fake::default();
        fake.poe("c1", PERFIL, Ok(json!({ "historyId": "100" })));
        let mut estado = Estado::default();
        let contas = [conta("c1")];
        rodar(&mut estado, &contas, &fake);
        // Sem rótulos no histórico, mas a busca mostra que é promoção: não anuncia.
        fake.poe(
            "c1",
            HIST,
            Ok(json!({
                "historyId": "200",
                "history": [{ "messagesAdded": [{ "message": { "id": "p1" } }] }]
            })),
        );
        fake.poe(
            "c1",
            "/users/me/messages/p1",
            Ok(json!({
                "id": "p1",
                "labelIds": ["INBOX", "UNREAD", "CATEGORY_PROMOTIONS"],
                "internalDate": AGORA.to_string(),
                "payload": { "headers": [{ "name": "From", "value": "Loja <loja@example.com>" }] }
            })),
        );
        let r = rodar(&mut estado, &contas, &fake);
        assert!(r.novas.is_empty());
        assert_eq!(r.total, 0);
    }

    #[test]
    fn e_aviso_regra_unica() {
        assert!(e_aviso(None));
        assert!(e_aviso(Some(&["INBOX", "UNREAD"])));
        assert!(!e_aviso(Some(&["UNREAD"])));
        assert!(!e_aviso(Some(&["INBOX"])));
        assert!(!e_aviso(Some(&["INBOX", "UNREAD", "CATEGORY_SOCIAL"])));
    }

    #[test]
    fn primeira_leitura_nao_anuncia_e_a_segunda_anuncia() {
        let fake = Fake::default();
        fake.poe("c1", PERFIL, Ok(json!({ "historyId": "100" })));
        let mut estado = Estado::default();
        let contas = [conta("c1")];
        let r = rodar(&mut estado, &contas, &fake);
        assert_eq!(r.total, 0);
        assert_eq!(r.ok, 1);
        assert_eq!(estado.cursores.get("c1").map(String::as_str), Some("100"));

        fake.poe("c1", HIST, Ok(historia(&[("m1", CAIXA)])));
        fake.poe(
            "c1",
            "/users/me/messages/m1",
            Ok(msg("m1", "Ana <ana@example.com>", "Boleto", false, AGORA)),
        );
        let r = rodar(&mut estado, &contas, &fake);
        assert_eq!(r.total, 1);
        assert_eq!(r.novas.len(), 1);
        assert_eq!(r.novas[0].sender_name, "Ana");
        assert_eq!(estado.cursores.get("c1").map(String::as_str), Some("200"));
    }

    #[test]
    fn mensagem_ja_lida_nao_entra_no_aviso() {
        let fake = Fake::default();
        fake.poe("c1", PERFIL, Ok(json!({ "historyId": "100" })));
        let mut estado = Estado::default();
        let contas = [conta("c1")];
        rodar(&mut estado, &contas, &fake);
        fake.poe("c1", HIST, Ok(historia(&[("m1", CAIXA), ("m2", CAIXA)])));
        fake.poe(
            "c1",
            "/users/me/messages/m1",
            Ok(msg("m1", "Ana <ana@example.com>", "Oi", true, AGORA)),
        );
        fake.poe(
            "c1",
            "/users/me/messages/m2",
            Err("Gmail API (404 Not Found): {}".into()),
        );
        let r = rodar(&mut estado, &contas, &fake);
        assert!(r.novas.is_empty());
        assert_eq!(r.total, 0);
        assert_eq!(r.erros, Vec::<String>::new());
    }

    #[test]
    fn historico_expirado_refaz_a_base_sem_anunciar() {
        let fake = Fake::default();
        fake.poe("c1", PERFIL, Ok(json!({ "historyId": "100" })));
        let mut estado = Estado::default();
        let contas = [conta("c1")];
        rodar(&mut estado, &contas, &fake);
        fake.poe("c1", HIST, Err("Gmail API (404 Not Found): {}".into()));
        fake.poe("c1", PERFIL, Ok(json!({ "historyId": "500" })));
        let r = rodar(&mut estado, &contas, &fake);
        assert_eq!(r.total, 0);
        assert!(r.novas.is_empty());
        assert!(r.erros.is_empty());
        assert_eq!(estado.cursores.get("c1").map(String::as_str), Some("500"));
    }

    #[test]
    fn erro_de_rede_mantem_o_cursor_e_a_proxima_rodada_anuncia() {
        let fake = Fake::default();
        fake.poe("c1", PERFIL, Ok(json!({ "historyId": "100" })));
        let mut estado = Estado::default();
        let contas = [conta("c1")];
        rodar(&mut estado, &contas, &fake);

        fake.poe("c1", HIST, Err("Sem resposta do Google: timeout".into()));
        let r = rodar(&mut estado, &contas, &fake);
        assert!(r.falhou());
        assert_eq!(
            r.erro_novo.as_deref(),
            Some("Sem resposta do Google: timeout")
        );
        assert_eq!(estado.cursores.get("c1").map(String::as_str), Some("100"));

        // Mesmo erro de novo: não é "novo" para o log.
        let r = rodar(&mut estado, &contas, &fake);
        assert!(r.erro_novo.is_none());

        fake.poe("c1", HIST, Ok(historia(&[("m1", CAIXA)])));
        fake.poe(
            "c1",
            "/users/me/messages/m1",
            Ok(msg("m1", "Ana <ana@example.com>", "Oi", false, AGORA)),
        );
        let r = rodar(&mut estado, &contas, &fake);
        assert!(!r.falhou());
        assert_eq!(r.total, 1);
        assert_eq!(estado.cursores.get("c1").map(String::as_str), Some("200"));
    }

    #[test]
    fn uma_conta_com_erro_nao_para_a_outra() {
        let fake = Fake::default();
        fake.poe("c1", PERFIL, Ok(json!({ "historyId": "100" })));
        fake.poe("c2", PERFIL, Ok(json!({ "historyId": "100" })));
        let mut estado = Estado::default();
        let contas = [conta("c1"), conta("c2")];
        rodar(&mut estado, &contas, &fake);

        fake.poe("c1", HIST, Err("O Google recusou o acesso.".into()));
        fake.poe("c2", HIST, Ok(historia(&[("m9", CAIXA)])));
        fake.poe(
            "c2",
            "/users/me/messages/m9",
            Ok(msg("m9", "Bia <bia@example.com>", "Reunião", false, AGORA)),
        );
        let r = rodar(&mut estado, &contas, &fake);
        assert_eq!(r.erros.len(), 1);
        assert_eq!(r.ok, 1);
        assert!(!r.falhou());
        assert_eq!(r.total, 1);
        assert_eq!(r.novas[0].account, "c2@example.com");
        assert_eq!(estado.cursores.get("c1").map(String::as_str), Some("100"));
        assert_eq!(estado.cursores.get("c2").map(String::as_str), Some("200"));
    }

    #[test]
    fn conta_desconectada_sai_do_mapa() {
        let fake = Fake::default();
        fake.poe("c1", PERFIL, Ok(json!({ "historyId": "100" })));
        let mut estado = Estado::default();
        rodar(&mut estado, &[conta("c1")], &fake);
        assert!(estado.cursores.contains_key("c1"));
        rodar(&mut estado, &[], &fake);
        assert!(estado.cursores.is_empty());
    }

    #[test]
    fn textos_do_aviso() {
        let m = |de: &str, nome: &str, assunto: &str| {
            let v = msg("x", de, assunto, false, AGORA);
            let mut mm = gmail::mensagem(&v, "0123456789abcdef", "eu@example.com", 0).unwrap();
            mm.sender_name = nome.into();
            mm
        };
        let uma = [m("Ana <ana@example.com>", "Ana", "Boleto")];
        assert_eq!(aviso(&uma, 1), Some(("Ana".into(), "Boleto".into())));
        // Sem nome: o endereço. Sem assunto: "(sem assunto)".
        let sem = [m("bruno@example.com", "", "")];
        assert_eq!(
            aviso(&sem, 1),
            Some(("bruno@example.com".into(), "(sem assunto)".into()))
        );
        // Uma nova, mas sem mensagem buscada (passou do limite): só o número.
        assert_eq!(aviso(&[], 1), Some(("1 e-mail novo".into(), String::new())));
        let duas = [
            m("Ana <ana@example.com>", "Ana", "a"),
            m("Ana <ana@example.com>", "Ana", "b"),
        ];
        assert_eq!(
            aviso(&duas, 2),
            Some(("2 e-mails novos".into(), "Ana".into()))
        );
        let quatro = [
            m("Ana <a@example.com>", "Ana", "1"),
            m("Bruno <b@example.com>", "Bruno", "2"),
            m("Ana <a@example.com>", "Ana", "3"),
            m("Carla <c@example.com>", "Carla", "4"),
        ];
        assert_eq!(
            aviso(&quatro, 4),
            Some(("4 e-mails novos".into(), "Ana, Bruno, Carla".into()))
        );
        let cinco = [
            m("Ana <a@example.com>", "Ana", "1"),
            m("Bruno <b@example.com>", "", "2"),
            m("Carla <c@example.com>", "Carla", "3"),
            m("Dani <d@example.com>", "Dani", "4"),
        ];
        assert_eq!(
            aviso(&cinco, 5),
            Some(("5 e-mails novos".into(), "Ana, b@example.com, Carla".into()))
        );
        assert_eq!(aviso(&quatro, 0), None);
    }

    #[test]
    fn texto_externo_passa_pela_limpeza() {
        let v = msg("x", "Ana <ana@example.com>", "<b>oi</b>", false, AGORA);
        let m = gmail::mensagem(&v, "0123456789abcdef", "eu@example.com", 0).unwrap();
        let (_, assunto) = aviso(&[m], 1).unwrap();
        assert_eq!(assunto, "&lt;b&gt;oi&lt;/b&gt;");
    }

    #[test]
    fn esperas() {
        assert_eq!(espera_segundos(0), 15);
        assert_eq!(espera_segundos(1), 30);
        assert_eq!(espera_segundos(2), 60);
        assert_eq!(espera_segundos(3), 120);
        assert_eq!(espera_segundos(50), 120);
        assert_eq!(ESPERA_PARADO_SEGUNDOS, 60);
    }

    fn m_novo(id: &str, data: i64) -> Message {
        Message {
            entry_id: format!("gm:0123456789abcdef:{id}"),
            store_id: super::super::STORE.into(),
            account: "eu@example.com".into(),
            sender_name: "Ana".into(),
            address: "ana@example.com".into(),
            subject: "Oi".into(),
            date: data,
            unread: true,
            flagged: false,
            local: String::new(),
        }
    }

    #[test]
    fn novas_cap_validade_e_sem_repetir() {
        let sete: Vec<Message> = (0..7)
            .map(|i| m_novo(&format!("m{i}"), AGORA - i * 1000))
            .collect();
        let j = juntar_novas(&[], &sete, AGORA);
        assert_eq!(j.len(), MAX_NOVAS);
        assert_eq!(j[0].entry_id, "gm:0123456789abcdef:m0");

        // Mais de 24 h: sai.
        let velha = m_novo("velha", AGORA - VALIDADE_MS - 1);
        let j = juntar_novas(std::slice::from_ref(&velha), &[], AGORA);
        assert!(j.is_empty());

        // Repetida: fica uma só, com a versão que chegou agora.
        let mut atualizada = m_novo("m1", AGORA);
        atualizada.unread = false;
        let j = juntar_novas(&sete[..2], &[atualizada.clone()], AGORA);
        assert_eq!(
            j.iter()
                .filter(|m| m.entry_id == atualizada.entry_id)
                .count(),
            1
        );
        assert!(
            !j.iter()
                .find(|m| m.entry_id == atualizada.entry_id)
                .unwrap()
                .unread
        );
    }
}
