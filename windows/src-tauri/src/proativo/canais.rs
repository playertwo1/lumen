#![allow(dead_code)] // AP05x: ligado nas fatias seguintes
                     // AP05b: continuidade de uma missão em outro canal. Núcleo puro, sem E/S: não envia, não lê disco
                     // e não conhece a UI. Escolhe um único canal por aviso, registra entregas por identificador opaco,
                     // revalida após falha confirmada, reconcilia entrega incerta antes de reenviar e aceita só a
                     // primeira resposta válida. Fones conectados nunca concedem voz.
                     // Tipos próprios: não depende de `silencio.rs`, que está em outro PR.

use std::collections::BTreeMap;

/// Canal de entrega ou de resposta de um aviso.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Canal {
    Ilha,
    /// Janela do Hub no PC. Só responde; não entra na ordem de entrega (`ORDEM`).
    Hub,
    Windows,
    Voz,
    WhatsAppProprio,
    SegundaMente,
}

/// Ordem fixa de preferência entre canais.
const ORDEM: [Canal; 5] = [
    Canal::Ilha,
    Canal::Windows,
    Canal::Voz,
    Canal::WhatsAppProprio,
    Canal::SegundaMente,
];

pub(crate) const RESPOSTA_JA_REGISTRADA: &str = "Resposta já registrada.";
pub(crate) const RESPOSTA_NAO_ACEITA: &str = "Resposta não aceita.";
pub(crate) const PEDIDO_MUDOU: &str = "Este pedido mudou. Responda ao pedido atual.";
pub(crate) const PEDIDO_EXPIRADO: &str = "Este pedido expirou.";
const RESPONDA_NO_PC: &str = "Responda no PC.";
const RISCO_ALTO_NO_PC: &str = "Risco alto: responda no PC.";
pub(crate) const CANAL_SEM_PERMISSAO: &str = "Canal sem permissão.";

/// Permissões concedidas pelo dono. `voz_autorizada` só vale junto com `Canal::Voz` autorizado.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Permissoes {
    pub canais_autorizados: Vec<Canal>,
    pub aprovacao_habilitada: Vec<Canal>,
    pub voz_autorizada: bool,
}

/// Estado do momento. `fones_conectados` é físico: não concede voz.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Situacao {
    pub pausa_global: bool,
    pub concentracao_absoluta: bool,
    pub compartilhando_tela: bool,
    pub tela_bloqueada: bool,
    pub em_reuniao: bool,
    pub fora_do_pc: bool,
    pub fones_conectados: bool,
}

/// Decisão do dono sobre um aviso de aprovação. Recusar não executa nada e também encerra o aviso.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decisao {
    Aprovar,
    Recusar,
}

/// Aviso a entregar. `ocorrencia_id` é opaco (hash), nunca texto de conversa.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Aviso {
    pub ocorrencia_id: String,
    pub prioridade_alta: bool,
    pub contem_dado_pessoal: bool,
    pub e_aprovacao: bool,
    pub versao_pedido: u64,
    pub vence_ms: i64,
    pub risco_alto: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Escolha {
    Canal(Canal),
    Aguardar(String),
    Bloquear(String),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Entrega {
    Ok,
    FalhaConfirmada,
    Incerta,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProximaAcao {
    AguardarResposta,
    RevalidarAviso,
    Reconciliar,
    Nada,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Pendencia {
    Nenhuma,
    Revalidar,
    Reconciliar,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ocorrencia {
    pub versao_pedido: u64,
    pub canal_atual: Option<Canal>,
    pub canais_tentados: Vec<Canal>,
    pub tentativas: u32,
    /// Preservada em toda troca de canal: uma vez executada, a ação da missão não se repete.
    pub acao_da_missao_executada: bool,
    /// Já houve uma resposta válida (aprovar ou recusar). As seguintes são ignoradas.
    pub respondida: bool,
    /// Quantas respostas chegaram depois da primeira válida (registradas como duplicadas).
    pub respostas_duplicadas: u32,
    pendencia: Pendencia,
}

impl Ocorrencia {
    fn nova(versao_pedido: u64) -> Self {
        Self {
            versao_pedido,
            canal_atual: None,
            canais_tentados: Vec::new(),
            tentativas: 0,
            acao_da_missao_executada: false,
            respondida: false,
            respostas_duplicadas: 0,
            pendencia: Pendencia::Nenhuma,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct Registro {
    ocorrencias: BTreeMap<String, Ocorrencia>,
}

impl Registro {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn ocorrencia(&self, id: &str) -> Option<&Ocorrencia> {
        self.ocorrencias.get(id)
    }

    /// Quantas ocorrências estão registradas.
    pub fn len(&self) -> usize {
        self.ocorrencias.len()
    }

    pub fn is_empty(&self) -> bool {
        self.ocorrencias.is_empty()
    }

    /// Descarta as ocorrências de menor chave até restarem `max`. O chamador usa ids de largura
    /// fixa, então a menor chave é a mais antiga.
    pub fn limitar(&mut self, max: usize) {
        while self.ocorrencias.len() > max {
            let Some(chave) = self.ocorrencias.keys().next().cloned() else {
                break;
            };
            self.ocorrencias.remove(&chave);
        }
    }
}

/// Encerra uma ocorrência que não chegou a ser entregue (ex.: silenciada pelo dono). Não reenvia e
/// não registra tentativa. Ocorrência respondida nunca é removida (a resposta ainda vale).
pub fn encerrar_sem_entrega(reg: &mut Registro, id: &str) {
    if reg
        .ocorrencias
        .get(id)
        .is_some_and(|occ| !occ.acao_da_missao_executada && !occ.respondida)
    {
        reg.ocorrencias.remove(id);
    }
}

/// Resposta vinda de um canal (um dispositivo).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Resposta {
    pub ocorrencia_id: String,
    pub versao_pedido: u64,
    pub canal: Canal,
    pub decisao: Decisao,
    pub identidade_ok: bool,
    pub em_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Aceite {
    Efeito,
    Ignorada(String),
    EncaminharAoPc(String),
    Recusada(String),
}

fn pode_usar(canal: Canal, perm: &Permissoes) -> bool {
    if !perm.canais_autorizados.contains(&canal) {
        return false;
    }
    match canal {
        Canal::Voz => perm.voz_autorizada,
        _ => true,
    }
}

/// Canal privado: nada aparece na tela compartilhada nem é lido em voz alta.
fn e_privado(canal: Canal) -> bool {
    matches!(canal, Canal::WhatsAppProprio | Canal::SegundaMente)
}

/// Verdadeiro quando o aviso deve sair sem dado pessoal (tela compartilhada ou bloqueada).
pub fn aviso_discreto(aviso: &Aviso, sit: &Situacao) -> bool {
    aviso.contem_dado_pessoal && (sit.compartilhando_tela || sit.tela_bloqueada)
}

/// Canais autorizados para a ação, na ordem de preferência. Em aprovação, os de aprovação
/// habilitada vêm primeiro (o aviso pode sair por outro canal, mas a resposta vai ao PC).
pub fn canais_por_acao(aviso: &Aviso, perm: &Permissoes) -> Vec<Canal> {
    canais_na_ordem(aviso, perm, &ORDEM)
}

fn canais_na_ordem(aviso: &Aviso, perm: &Permissoes, ordem: &[Canal]) -> Vec<Canal> {
    let mut canais: Vec<Canal> = ordem
        .iter()
        .copied()
        .filter(|&c| pode_usar(c, perm))
        .collect();
    if aviso.e_aprovacao {
        canais.sort_by_key(|c| !perm.aprovacao_habilitada.contains(c));
    }
    canais
}

/// Escolhe um único canal autorizado, ou aguarda, ou bloqueia (ordem global `ORDEM`).
pub fn escolher_canal(aviso: &Aviso, perm: &Permissoes, sit: &Situacao, agora_ms: i64) -> Escolha {
    escolher_canal_na_ordem(aviso, perm, sit, agora_ms, &ORDEM)
}

/// Igual a `escolher_canal`, com a ordem de preferência entregue pelo chamador. O broker usa isso
/// para manter a ordem de superfícies que já tinha; a ordem global do núcleo fica intacta.
pub fn escolher_canal_na_ordem(
    aviso: &Aviso,
    perm: &Permissoes,
    sit: &Situacao,
    agora_ms: i64,
    ordem: &[Canal],
) -> Escolha {
    if sit.pausa_global {
        return Escolha::Bloquear("Pausa global ativa.".into());
    }
    if sit.concentracao_absoluta {
        return Escolha::Bloquear("Concentração absoluta: nem o celular recebe.".into());
    }
    if agora_ms >= aviso.vence_ms {
        return Escolha::Bloquear("Aviso vencido.".into());
    }
    let discreto = aviso_discreto(aviso, sit);
    let escolhido = canais_na_ordem(aviso, perm, ordem).into_iter().find(|&c| {
        if discreto && !e_privado(c) {
            return false;
        }
        match c {
            Canal::Ilha | Canal::Hub | Canal::Windows => !sit.fora_do_pc,
            Canal::Voz => !sit.em_reuniao,
            Canal::WhatsAppProprio | Canal::SegundaMente => true,
        }
    });
    match escolhido {
        Some(c) => Escolha::Canal(c),
        None => Escolha::Aguardar("Sem canal adequado agora.".into()),
    }
}

/// Registra o resultado de uma tentativa de entrega. Nunca reenvia com pendência aberta.
pub fn entregar(
    reg: &mut Registro,
    aviso: &Aviso,
    canal: Canal,
    resultado: Entrega,
) -> ProximaAcao {
    let occ = reg
        .ocorrencias
        .entry(aviso.ocorrencia_id.clone())
        .or_insert_with(|| Ocorrencia::nova(aviso.versao_pedido));
    if occ.acao_da_missao_executada || occ.respondida {
        return ProximaAcao::Nada;
    }
    match occ.pendencia {
        Pendencia::Reconciliar => return ProximaAcao::Reconciliar,
        Pendencia::Revalidar => return ProximaAcao::RevalidarAviso,
        Pendencia::Nenhuma => {}
    }
    if occ.versao_pedido != aviso.versao_pedido {
        return ProximaAcao::RevalidarAviso;
    }
    if occ.canal_atual.is_some() {
        // Entrega já em andamento: não reenvia. Trocar de canal exige `retomar_em_outro_canal`.
        return ProximaAcao::AguardarResposta;
    }
    occ.tentativas += 1;
    occ.canais_tentados.push(canal);
    match resultado {
        Entrega::Ok => {
            occ.canal_atual = Some(canal);
            ProximaAcao::AguardarResposta
        }
        Entrega::FalhaConfirmada => {
            occ.pendencia = Pendencia::Revalidar;
            ProximaAcao::RevalidarAviso
        }
        Entrega::Incerta => {
            occ.canal_atual = Some(canal);
            occ.pendencia = Pendencia::Reconciliar;
            ProximaAcao::Reconciliar
        }
    }
}

/// Após falha confirmada ou reconciliação, revalida o aviso antes de tentar outro canal.
/// Atualiza a versão do pedido para a atual; a ação da missão não se repete.
pub fn revalidar(reg: &mut Registro, aviso: &Aviso, agora_ms: i64) -> Result<(), String> {
    let occ = reg
        .ocorrencias
        .get_mut(&aviso.ocorrencia_id)
        .ok_or("Pedido desconhecido.")?;
    if occ.acao_da_missao_executada || occ.respondida {
        return Err("A ação da missão já foi executada.".into());
    }
    if occ.pendencia == Pendencia::Reconciliar {
        return Err("Reconcilie a entrega incerta antes de revalidar.".into());
    }
    if agora_ms >= aviso.vence_ms {
        return Err(PEDIDO_EXPIRADO.into());
    }
    occ.versao_pedido = aviso.versao_pedido;
    occ.pendencia = Pendencia::Nenhuma;
    Ok(())
}

/// Resolve uma entrega incerta. Se não foi entregue, exige revalidação antes de qualquer reenvio.
pub fn reconciliar(reg: &mut Registro, ocorrencia_id: &str, entregue: bool) -> ProximaAcao {
    let Some(occ) = reg.ocorrencias.get_mut(ocorrencia_id) else {
        return ProximaAcao::Nada;
    };
    if occ.pendencia != Pendencia::Reconciliar {
        return ProximaAcao::Nada;
    }
    if entregue {
        occ.pendencia = Pendencia::Nenhuma;
        ProximaAcao::AguardarResposta
    } else {
        occ.canal_atual = None;
        occ.pendencia = Pendencia::Revalidar;
        ProximaAcao::RevalidarAviso
    }
}

/// Troca o canal de uma missão iniciada em outro canal. Não executa a ação: só libera a próxima
/// entrega, que o chamador faz com `entregar`. Recusa após a ação executada.
pub fn retomar_em_outro_canal(
    reg: &mut Registro,
    ocorrencia_id: &str,
    novo_canal: Canal,
) -> Result<(), String> {
    let occ = reg
        .ocorrencias
        .get_mut(ocorrencia_id)
        .ok_or("Pedido desconhecido.")?;
    if occ.acao_da_missao_executada || occ.respondida {
        return Err("A ação da missão já foi executada.".into());
    }
    if occ.pendencia != Pendencia::Nenhuma {
        return Err("Revalide ou reconcilie antes de trocar de canal.".into());
    }
    if occ.canal_atual == Some(novo_canal) {
        return Err("Já em andamento neste canal.".into());
    }
    occ.canal_atual = None;
    Ok(())
}

/// Valida uma resposta. Só a primeira válida produz efeito (aprovar ou recusar); as demais não
/// executam nada, são contadas como duplicadas e não revelam dados (mensagem genérica).
/// `Efeito` vale para qualquer decisão; quem chama só executa a ação da missão para `Aprovar`.
pub fn aceitar_resposta(
    reg: &mut Registro,
    resp: &Resposta,
    aviso: &Aviso,
    perm: &Permissoes,
    agora_ms: i64,
) -> Aceite {
    let Some(occ) = reg.ocorrencias.get_mut(&resp.ocorrencia_id) else {
        return Aceite::Recusada(RESPOSTA_NAO_ACEITA.into());
    };
    if occ.respondida {
        occ.respostas_duplicadas = occ.respostas_duplicadas.saturating_add(1);
        return Aceite::Ignorada(RESPOSTA_JA_REGISTRADA.into());
    }
    if resp.ocorrencia_id != aviso.ocorrencia_id || !resp.identidade_ok {
        return Aceite::Recusada(RESPOSTA_NAO_ACEITA.into());
    }
    if resp.versao_pedido != aviso.versao_pedido || occ.versao_pedido != aviso.versao_pedido {
        return Aceite::Recusada(PEDIDO_MUDOU.into());
    }
    if agora_ms >= aviso.vence_ms || resp.em_ms >= aviso.vence_ms {
        return Aceite::Recusada(PEDIDO_EXPIRADO.into());
    }
    if !pode_usar(resp.canal, perm) {
        return Aceite::Recusada(CANAL_SEM_PERMISSAO.into());
    }
    // Recusar vale em todo canal autorizado (nada executa); aprovar exige aprovação habilitada.
    if resp.decisao == Decisao::Aprovar && !perm.aprovacao_habilitada.contains(&resp.canal) {
        let msg = if aviso.risco_alto {
            RISCO_ALTO_NO_PC
        } else {
            RESPONDA_NO_PC
        };
        return Aceite::EncaminharAoPc(msg.into());
    }
    occ.respondida = true;
    if resp.decisao == Decisao::Aprovar {
        occ.acao_da_missao_executada = true;
    }
    Aceite::Efeito
}

#[cfg(test)]
mod tests {
    use super::*;

    const AGORA: i64 = 1_000;
    const VENCE: i64 = 10_000;

    fn aviso(id: &str) -> Aviso {
        Aviso {
            ocorrencia_id: id.into(),
            prioridade_alta: false,
            contem_dado_pessoal: false,
            e_aprovacao: true,
            versao_pedido: 1,
            vence_ms: VENCE,
            risco_alto: false,
        }
    }

    fn todos() -> Permissoes {
        Permissoes {
            canais_autorizados: ORDEM.to_vec(),
            aprovacao_habilitada: vec![Canal::Windows, Canal::WhatsAppProprio],
            voz_autorizada: true,
        }
    }

    fn so(canais: &[Canal]) -> Permissoes {
        Permissoes {
            canais_autorizados: canais.to_vec(),
            aprovacao_habilitada: Vec::new(),
            voz_autorizada: false,
        }
    }

    fn resposta(id: &str, canal: Canal) -> Resposta {
        Resposta {
            ocorrencia_id: id.into(),
            versao_pedido: 1,
            canal,
            decisao: Decisao::Aprovar,
            identidade_ok: true,
            em_ms: AGORA,
        }
    }

    #[test]
    fn dois_dispositivos_respondem_so_a_primeira_vale() {
        let mut reg = Registro::new();
        let a = aviso("oc-dup");
        let perm = todos();
        assert_eq!(
            entregar(&mut reg, &a, Canal::Windows, Entrega::Ok),
            ProximaAcao::AguardarResposta
        );
        let primeira = aceitar_resposta(
            &mut reg,
            &resposta("oc-dup", Canal::Windows),
            &a,
            &perm,
            AGORA,
        );
        assert_eq!(primeira, Aceite::Efeito);
        let segunda = aceitar_resposta(
            &mut reg,
            &resposta("oc-dup", Canal::WhatsAppProprio),
            &a,
            &perm,
            AGORA,
        );
        assert_eq!(segunda, Aceite::Ignorada(RESPOSTA_JA_REGISTRADA.into()));
    }

    #[test]
    fn resposta_tardia_nao_executa_nem_revela_dados() {
        let mut reg = Registro::new();
        let a = aviso("oc-tarde");
        let perm = todos();
        entregar(&mut reg, &a, Canal::Windows, Entrega::Ok);
        assert_eq!(
            aceitar_resposta(
                &mut reg,
                &resposta("oc-tarde", Canal::Windows),
                &a,
                &perm,
                AGORA
            ),
            Aceite::Efeito
        );
        // Tardia, de outro canal e com identidade inválida: não executa e não revela nada.
        let mut tardia = resposta("oc-tarde", Canal::SegundaMente);
        tardia.identidade_ok = false;
        let r = aceitar_resposta(&mut reg, &tardia, &a, &perm, AGORA);
        match r {
            Aceite::Ignorada(msg) => {
                assert_eq!(msg, RESPOSTA_JA_REGISTRADA);
                assert!(!msg.contains("Segunda"));
                assert!(!msg.contains("Windows"));
            }
            outro => panic!("esperava Ignorada, veio {outro:?}"),
        }
        assert!(reg.ocorrencia("oc-tarde").unwrap().acao_da_missao_executada);
    }

    #[test]
    fn compartilhamento_de_tela_nao_mostra_dado_pessoal() {
        let mut a = aviso("oc-tela");
        a.contem_dado_pessoal = true;
        let sit = Situacao {
            compartilhando_tela: true,
            ..Default::default()
        };
        assert!(aviso_discreto(&a, &sit));
        let perm = so(&[Canal::Ilha, Canal::Windows, Canal::WhatsAppProprio]);
        assert_eq!(
            escolher_canal(&a, &perm, &sit, AGORA),
            Escolha::Canal(Canal::WhatsAppProprio)
        );
        // Sem canal privado autorizado, não mostra na tela compartilhada: aguarda.
        let so_pc = so(&[Canal::Ilha, Canal::Windows]);
        assert!(matches!(
            escolher_canal(&a, &so_pc, &sit, AGORA),
            Escolha::Aguardar(_)
        ));
    }

    #[test]
    fn tela_bloqueada_nao_exibe_nem_le_em_voz() {
        let mut a = aviso("oc-lock");
        a.contem_dado_pessoal = true;
        let sit = Situacao {
            tela_bloqueada: true,
            ..Default::default()
        };
        let perm = todos();
        assert_eq!(
            escolher_canal(&a, &perm, &sit, AGORA),
            Escolha::Canal(Canal::WhatsAppProprio)
        );
        let so_voz = Permissoes {
            canais_autorizados: vec![Canal::Voz],
            aprovacao_habilitada: Vec::new(),
            voz_autorizada: true,
        };
        assert!(matches!(
            escolher_canal(&a, &so_voz, &sit, AGORA),
            Escolha::Aguardar(_)
        ));
    }

    #[test]
    fn fones_conectados_nao_concedem_voz() {
        let a = aviso("oc-fones");
        let sit = Situacao {
            fones_conectados: true,
            ..Default::default()
        };
        let so_voz = Permissoes {
            canais_autorizados: vec![Canal::Voz],
            aprovacao_habilitada: Vec::new(),
            voz_autorizada: false,
        };
        assert!(matches!(
            escolher_canal(&a, &so_voz, &sit, AGORA),
            Escolha::Aguardar(_)
        ));
        // Com WhatsApp autorizado, a escolha vai ao WhatsApp, nunca à voz.
        let com_whats = Permissoes {
            canais_autorizados: vec![Canal::Voz, Canal::WhatsAppProprio],
            aprovacao_habilitada: Vec::new(),
            voz_autorizada: false,
        };
        assert_eq!(
            escolher_canal(&a, &com_whats, &sit, AGORA),
            Escolha::Canal(Canal::WhatsAppProprio)
        );
    }

    #[test]
    fn concentracao_absoluta_bloqueia_tambem_o_celular() {
        let a = aviso("oc-conc");
        let sit = Situacao {
            concentracao_absoluta: true,
            ..Default::default()
        };
        let perm = todos();
        assert!(matches!(
            escolher_canal(&a, &perm, &sit, AGORA),
            Escolha::Bloquear(_)
        ));
        let so_celular = so(&[Canal::WhatsAppProprio, Canal::SegundaMente]);
        assert!(matches!(
            escolher_canal(&a, &so_celular, &sit, AGORA),
            Escolha::Bloquear(_)
        ));
    }

    #[test]
    fn sem_canal_adequado_aguarda() {
        let a = aviso("oc-sem");
        let sit = Situacao {
            fora_do_pc: true,
            ..Default::default()
        };
        // Só canais do PC, e o usuário saiu do PC: nenhum canal serve.
        let perm = so(&[Canal::Ilha, Canal::Windows]);
        assert!(matches!(
            escolher_canal(&a, &perm, &sit, AGORA),
            Escolha::Aguardar(_)
        ));
    }

    #[test]
    fn entrega_incerta_reconcilia_antes_de_reenviar() {
        let mut reg = Registro::new();
        let a = aviso("oc-inc");
        assert_eq!(
            entregar(&mut reg, &a, Canal::Windows, Entrega::Incerta),
            ProximaAcao::Reconciliar
        );
        // Tentar reenviar em outro canal antes de reconciliar não envia nada.
        assert_eq!(
            entregar(&mut reg, &a, Canal::WhatsAppProprio, Entrega::Ok),
            ProximaAcao::Reconciliar
        );
        assert_eq!(reg.ocorrencia("oc-inc").unwrap().tentativas, 1);
        // Reconciliado como não entregue: revalida e só então reenvia.
        assert_eq!(
            reconciliar(&mut reg, "oc-inc", false),
            ProximaAcao::RevalidarAviso
        );
        assert_eq!(revalidar(&mut reg, &a, AGORA), Ok(()));
        assert_eq!(
            entregar(&mut reg, &a, Canal::WhatsAppProprio, Entrega::Ok),
            ProximaAcao::AguardarResposta
        );
        assert_eq!(reg.ocorrencia("oc-inc").unwrap().tentativas, 2);
    }

    #[test]
    fn falha_confirmada_revalida_antes_de_outro_canal() {
        let mut reg = Registro::new();
        let a = aviso("oc-falha");
        assert_eq!(
            entregar(&mut reg, &a, Canal::Ilha, Entrega::FalhaConfirmada),
            ProximaAcao::RevalidarAviso
        );
        // Outro canal só depois de revalidar.
        assert_eq!(
            entregar(&mut reg, &a, Canal::Windows, Entrega::Ok),
            ProximaAcao::RevalidarAviso
        );
        assert_eq!(reg.ocorrencia("oc-falha").unwrap().tentativas, 1);
        // Revalidar com o aviso vencido falha.
        assert!(revalidar(&mut reg, &a, VENCE).is_err());
        assert_eq!(revalidar(&mut reg, &a, AGORA), Ok(()));
        assert_eq!(
            entregar(&mut reg, &a, Canal::Windows, Entrega::Ok),
            ProximaAcao::AguardarResposta
        );
        assert_eq!(reg.ocorrencia("oc-falha").unwrap().tentativas, 2);
    }

    #[test]
    fn troca_de_canal_nao_repete_acao_da_missao() {
        let mut reg = Registro::new();
        let a = aviso("oc-troca");
        let perm = todos();
        entregar(&mut reg, &a, Canal::Ilha, Entrega::FalhaConfirmada);
        assert_eq!(revalidar(&mut reg, &a, AGORA), Ok(()));
        assert_eq!(
            retomar_em_outro_canal(&mut reg, "oc-troca", Canal::WhatsAppProprio),
            Ok(())
        );
        assert_eq!(
            entregar(&mut reg, &a, Canal::WhatsAppProprio, Entrega::Ok),
            ProximaAcao::AguardarResposta
        );
        assert_eq!(
            aceitar_resposta(
                &mut reg,
                &resposta("oc-troca", Canal::WhatsAppProprio),
                &a,
                &perm,
                AGORA
            ),
            Aceite::Efeito
        );
        // Depois da ação executada, nenhuma troca de canal nem nova entrega a repete.
        assert!(retomar_em_outro_canal(&mut reg, "oc-troca", Canal::Windows).is_err());
        assert_eq!(
            entregar(&mut reg, &a, Canal::Windows, Entrega::Ok),
            ProximaAcao::Nada
        );
        let occ = reg.ocorrencia("oc-troca").unwrap();
        assert!(occ.acao_da_missao_executada);
        assert_eq!(occ.tentativas, 2);
    }

    #[test]
    fn aprovacao_vencida_ou_versao_antiga_recusada() {
        let perm = todos();
        // Vencida.
        let mut reg = Registro::new();
        let a = aviso("oc-venc");
        entregar(&mut reg, &a, Canal::Windows, Entrega::Ok);
        assert_eq!(
            aceitar_resposta(
                &mut reg,
                &resposta("oc-venc", Canal::Windows),
                &a,
                &perm,
                VENCE
            ),
            Aceite::Recusada(PEDIDO_EXPIRADO.into())
        );
        // Versão antiga do pedido.
        let mut reg = Registro::new();
        let a = aviso("oc-versao");
        entregar(&mut reg, &a, Canal::Windows, Entrega::Ok);
        let mut antiga = resposta("oc-versao", Canal::Windows);
        antiga.versao_pedido = 0;
        assert_eq!(
            aceitar_resposta(&mut reg, &antiga, &a, &perm, AGORA),
            Aceite::Recusada(PEDIDO_MUDOU.into())
        );
        assert!(
            !reg.ocorrencia("oc-versao")
                .unwrap()
                .acao_da_missao_executada
        );
    }

    #[test]
    fn canal_sem_aprovacao_habilitada_encaminha_ao_pc() {
        let mut reg = Registro::new();
        let a = aviso("oc-pc");
        let perm = Permissoes {
            canais_autorizados: vec![Canal::Ilha, Canal::WhatsAppProprio],
            aprovacao_habilitada: vec![Canal::WhatsAppProprio],
            voz_autorizada: false,
        };
        entregar(&mut reg, &a, Canal::Ilha, Entrega::Ok);
        assert_eq!(
            aceitar_resposta(&mut reg, &resposta("oc-pc", Canal::Ilha), &a, &perm, AGORA),
            Aceite::EncaminharAoPc(RESPONDA_NO_PC.into())
        );
        assert!(!reg.ocorrencia("oc-pc").unwrap().acao_da_missao_executada);
        // Encaminhar ao PC não consome a decisão: o canal com aprovação ainda responde.
        assert_eq!(
            aceitar_resposta(
                &mut reg,
                &resposta("oc-pc", Canal::WhatsAppProprio),
                &a,
                &perm,
                AGORA
            ),
            Aceite::Efeito
        );
    }

    #[test]
    fn iniciar_no_pc_retomar_em_canal_autorizado_uma_unica_execucao() {
        let mut reg = Registro::new();
        let a = aviso("oc-unica");
        let perm = todos();
        assert_eq!(
            entregar(&mut reg, &a, Canal::Windows, Entrega::Ok),
            ProximaAcao::AguardarResposta
        );
        assert_eq!(
            retomar_em_outro_canal(&mut reg, "oc-unica", Canal::WhatsAppProprio),
            Ok(())
        );
        assert_eq!(
            entregar(&mut reg, &a, Canal::WhatsAppProprio, Entrega::Ok),
            ProximaAcao::AguardarResposta
        );
        let respostas = [
            Canal::WhatsAppProprio,
            Canal::Windows,
            Canal::WhatsAppProprio,
        ];
        let efeitos = respostas
            .iter()
            .filter(|&&c| {
                aceitar_resposta(&mut reg, &resposta("oc-unica", c), &a, &perm, AGORA)
                    == Aceite::Efeito
            })
            .count();
        assert_eq!(efeitos, 1);
    }

    #[test]
    fn recusa_consome_a_decisao_sem_executar_a_acao() {
        let mut reg = Registro::new();
        let a = aviso("oc-recusa");
        let perm = todos();
        entregar(&mut reg, &a, Canal::Windows, Entrega::Ok);
        let mut recusa = resposta("oc-recusa", Canal::Windows);
        recusa.decisao = Decisao::Recusar;
        assert_eq!(
            aceitar_resposta(&mut reg, &recusa, &a, &perm, AGORA),
            Aceite::Efeito
        );
        let occ = reg.ocorrencia("oc-recusa").unwrap();
        assert!(occ.respondida);
        assert!(!occ.acao_da_missao_executada);
        // Depois da recusa, a aprovação não vale, a entrega não reabre o aviso e a limpeza não o remove.
        assert!(matches!(
            aceitar_resposta(
                &mut reg,
                &resposta("oc-recusa", Canal::Windows),
                &a,
                &perm,
                AGORA
            ),
            Aceite::Ignorada(_)
        ));
        assert_eq!(
            entregar(&mut reg, &a, Canal::Ilha, Entrega::Ok),
            ProximaAcao::Nada
        );
        encerrar_sem_entrega(&mut reg, "oc-recusa");
        let occ = reg.ocorrencia("oc-recusa").unwrap();
        assert_eq!(occ.respostas_duplicadas, 1);
        assert!(!occ.acao_da_missao_executada);
    }

    #[test]
    fn pausa_global_bloqueia_todos() {
        let a = aviso("oc-pausa");
        let sit = Situacao {
            pausa_global: true,
            ..Default::default()
        };
        let perm = todos();
        for c in ORDEM {
            let so_um = so(&[c]);
            assert!(
                matches!(
                    escolher_canal(&a, &so_um, &sit, AGORA),
                    Escolha::Bloquear(_)
                ),
                "canal {c:?} não foi bloqueado pela pausa"
            );
        }
        assert!(matches!(
            escolher_canal(&a, &perm, &sit, AGORA),
            Escolha::Bloquear(_)
        ));
    }

    #[test]
    fn um_unico_canal_escolhido() {
        let a = aviso("oc-um");
        let perm = todos();
        let sit = Situacao::default();
        match escolher_canal(&a, &perm, &sit, AGORA) {
            Escolha::Canal(c) => assert!(perm.canais_autorizados.contains(&c)),
            outro => panic!("esperava um canal, veio {outro:?}"),
        }
    }
}
