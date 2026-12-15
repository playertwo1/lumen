// AP04: ligado nas fatias seguintes.
#![allow(dead_code)]

// A missão entre navegador e PC (AP04): uma tarefa com passos, aprovação e retomada. **Núcleo puro**:
// não chama ferramenta, não lê arquivo, não agenda. Quem chama passa o estado (pausa global,
// permissão, ambiente) e recebe uma decisão. A única E/S é a persistência no fim do arquivo
// (`salvar_em`, `carregar_de`), e nenhum caminho do app a chama ainda.
//
// Regras centrais:
// - a aprovação vale para o conteúdo visto (`impressao`); qualquer edição de escopo a tira;
// - pedido direto, pontual e autorizado começa na hora; sugestão e recorrência esperam aprovação;
// - `decidir_passo` roda antes de cada passo, na ordem fixa documentada nele;
// - efeito confirmado nunca se repete; efeito incerto é relido antes de qualquer nova tentativa.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::mochi::guardas::canonico;

/// Continuidade da missão (D4): onde ela pode rodar quando não está observando a tela.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Modo {
    SomenteNaSessao,
    SegundoPlanoLocal,
    NavegadorPessoal,
    NavegadorIsolado,
    PcDisponivel,
    ServidorFuturo,
}

impl Modo {
    /// Nome em pt-BR para a ficha e para as mensagens de parada.
    pub fn nome(self) -> &'static str {
        match self {
            Modo::SomenteNaSessao => "Somente na sessão",
            Modo::SegundoPlanoLocal => "Segundo plano local",
            Modo::NavegadorPessoal => "Navegador pessoal",
            Modo::NavegadorIsolado => "Navegador isolado",
            Modo::PcDisponivel => "PC disponível",
            Modo::ServidorFuturo => "Servidor futuro",
        }
    }

    /// Chave estável para a impressão: renomear o nome de tela não muda a aprovação.
    fn chave(self) -> &'static str {
        match self {
            Modo::SomenteNaSessao => "sessao",
            Modo::SegundoPlanoLocal => "segundo-plano",
            Modo::NavegadorPessoal => "navegador-pessoal",
            Modo::NavegadorIsolado => "navegador-isolado",
            Modo::PcDisponivel => "pc",
            Modo::ServidorFuturo => "servidor",
        }
    }
}

/// Por que a missão existe. Só `PedidoDireto` pontual e autorizado começa sozinho.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Origem {
    PedidoDireto,
    Sugestao,
    Recorrente,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Risco {
    Baixo,
    Medio,
    Alto,
}

impl Risco {
    fn chave(self) -> &'static str {
        match self {
            Risco::Baixo => "baixo",
            Risco::Medio => "medio",
            Risco::Alto => "alto",
        }
    }
}

/// Prefixo do destino que só lê. Qualquer outro destino é tratado como escrita.
const PREFIXO_LEITURA: &str = "leitura:";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Passo {
    pub id: String,
    pub ferramenta: String,
    pub risco: Risco,
    /// Para onde o passo vai. Destino de leitura começa com `leitura:`.
    pub destino: String,
    /// Só o chat pode executar (o agendador nunca se apresenta como chat).
    pub exclusivo_do_chat: bool,
    /// Manda algo para fora do PC, para outra pessoa ou serviço.
    pub envia_a_terceiros: bool,
}

impl Passo {
    /// Escreve ou digita: risco acima de baixo, ou destino que não é de leitura.
    fn escreve(&self) -> bool {
        self.risco != Risco::Baixo || !self.destino.starts_with(PREFIXO_LEITURA)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Missao {
    pub id: String,
    pub versao: u32,
    pub origem: Origem,
    pub modo: Modo,
    pub objetivo: String,
    pub fontes: Vec<String>,
    pub ferramentas_permitidas: Vec<String>,
    pub so_leitura: bool,
    pub passos: Vec<Passo>,
    /// A impressão que o dono aprovou por último.
    pub aprovada_impressao: Option<String>,
    pub pausada: bool,
    pub cancelada: bool,
}

// ── Aprovação ─────────────────────────────────────────────────────────────────

/// SHA-256 do conteúdo em forma canônica: é isto que o dono aprova. Não entram origem, aprovação,
/// pausa, cancelamento nem versão. Fontes e ferramentas entram na ordem recebida, então reordenar
/// também tira a aprovação (escolha conservadora).
pub fn impressao(m: &Missao) -> String {
    let corpo = json!({
        "objetivo": m.objetivo,
        "fontes": m.fontes,
        "ferramentas": m.ferramentas_permitidas,
        "so_leitura": m.so_leitura,
        "modo": m.modo.chave(),
        "passos": m.passos.iter().map(|p| json!({
            "id": p.id,
            "f": p.ferramenta,
            "r": p.risco.chave(),
            "d": p.destino,
            "c": p.exclusivo_do_chat,
            "t": p.envia_a_terceiros,
        })).collect::<Vec<_>>(),
    });
    let digest = ring::digest::digest(&ring::digest::SHA256, canonico(&corpo).as_bytes());
    digest.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// A impressão atual é a que o dono aprovou.
pub fn aprovada(m: &Missao) -> bool {
    m.aprovada_impressao.as_deref() == Some(impressao(m).as_str())
}

/// O clique "Aprovar": só vale para a impressão que o dono viu e para missão não cancelada.
pub fn aprovar(m: &mut Missao, impressao_vista: &str) -> Result<(), String> {
    if m.cancelada {
        return Err("A missão foi cancelada e não pode ser aprovada.".into());
    }
    if impressao(m) != impressao_vista {
        return Err("A missão mudou desde que você a viu. Revise e aprove de novo.".into());
    }
    m.aprovada_impressao = Some(impressao_vista.to_string());
    Ok(())
}

// ── Início ────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Inicio {
    Imediato,
    AguardaAprovacao,
    PlanoEmEtapas,
    /// A pergunta que muda a execução. Vem antes do plano: não se planeja sobre dado faltando.
    Perguntar(String),
}

/// Decide como a missão começa. Sugestão e recorrência nunca começam sem aprovação.
pub fn iniciar(
    origem: Origem,
    recorrente: bool,
    complexa: bool,
    falta_info_decisiva: Option<String>,
    ja_autorizada: bool,
) -> Inicio {
    if origem != Origem::PedidoDireto || recorrente {
        return Inicio::AguardaAprovacao;
    }
    if let Some(pergunta) = falta_info_decisiva.filter(|p| !p.trim().is_empty()) {
        return Inicio::Perguntar(pergunta);
    }
    if complexa {
        return Inicio::PlanoEmEtapas;
    }
    if ja_autorizada {
        Inicio::Imediato
    } else {
        Inicio::AguardaAprovacao
    }
}

// ── Decisão por passo ─────────────────────────────────────────────────────────

/// Quem pede o passo. O agendador roda sem chat e nunca faz o que só o chat faz.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrigemChamada {
    Agendador,
    Chat,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decisao {
    Executar,
    PedirClique(String),
    PedirDecisaoDoDono(String),
    Parar(String),
    Negar(String),
}

/// Decide um passo. Roda antes de cada passo e na retomada. Ordem fixa: a primeira condição que
/// casa decide. `ambiente_ok` falso para a missão, sem trocar o modo.
pub fn decidir_passo(
    m: &Missao,
    passo: &Passo,
    origem_chamada: OrigemChamada,
    global_pausada: bool,
    permissao_vigente: bool,
    ambiente_ok: bool,
) -> Decisao {
    if global_pausada {
        return Decisao::Parar("A pausa global está ligada. Nenhum passo roda.".into());
    }
    if m.cancelada {
        return Decisao::Parar("A missão foi cancelada.".into());
    }
    if m.pausada {
        return Decisao::Parar("A missão está pausada.".into());
    }
    if !aprovada(m) {
        return Decisao::Negar("A versão atual da missão não tem a sua aprovação.".into());
    }
    if !permissao_vigente {
        return Decisao::Parar("Revalidar o acesso antes de continuar.".into());
    }
    if !ambiente_ok {
        return Decisao::Parar(format!(
            "O ambiente do modo {} não está disponível. O modo não foi trocado.",
            m.modo.nome()
        ));
    }
    if !m.ferramentas_permitidas.contains(&passo.ferramenta) {
        return Decisao::Negar(format!(
            "A ferramenta {} não está entre as permitidas nesta missão.",
            passo.ferramenta
        ));
    }
    if m.so_leitura && passo.escreve() {
        return Decisao::Parar(
            "Missão limitada à leitura: este passo escreve ou digita, então para aqui.".into(),
        );
    }
    if passo.exclusivo_do_chat && origem_chamada == OrigemChamada::Agendador {
        return Decisao::PedirClique("Abra a proposta no chat e confirme.".into());
    }
    if passo.envia_a_terceiros {
        return Decisao::PedirClique(
            "Envio a terceiros exige um clique específico neste passo.".into(),
        );
    }
    if passo.risco == Risco::Alto {
        return Decisao::PedirClique("Risco alto: confirme este passo.".into());
    }
    Decisao::Executar
}

// ── Efeito incerto e retomada ─────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EstadoEfeito {
    NaoTentado,
    Confirmado,
    /// Uma escrita caiu no meio (queda, timeout ou cancelamento). Pode ou não ter ocorrido.
    Incerto,
    ComprovadamenteAusente,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tentativa {
    pub passo_id: String,
    /// `missao:versao:fonte:evento`. Tentativas da mesma ocorrência compartilham a chave.
    pub chave: String,
    pub estado: EstadoEfeito,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Acao {
    AvancarSemRepetir,
    Revalidar,
    Reexecutar,
    PedirDecisaoDoDono,
}

/// O que fazer ao retomar, antes de reler a fonte. Efeito confirmado nunca se repete.
pub fn retomar(t: &Tentativa) -> Acao {
    match t.estado {
        EstadoEfeito::Confirmado => Acao::AvancarSemRepetir,
        EstadoEfeito::Incerto => Acao::Revalidar,
        EstadoEfeito::ComprovadamenteAusente | EstadoEfeito::NaoTentado => Acao::Reexecutar,
    }
}

/// Depois da releitura de um efeito incerto. `Some(false)` ainda pede nova decisão de `decidir_passo`
/// antes de reexecutar. `None` (a releitura não consegue provar) entrega a decisão ao dono.
/// Para os demais estados, vale `retomar`.
pub fn apos_releitura(t: &Tentativa, releitura: Option<bool>) -> Acao {
    if t.estado != EstadoEfeito::Incerto {
        return retomar(t);
    }
    match releitura {
        Some(true) => Acao::AvancarSemRepetir,
        Some(false) => Acao::Reexecutar,
        None => Acao::PedirDecisaoDoDono,
    }
}

/// Reserva a ocorrência antes do primeiro efeito. Devolve `true` se outra tentativa já a reservou.
pub fn ja_reservada(chaves: &mut Vec<String>, chave: &str) -> bool {
    if chaves.iter().any(|c| c == chave) {
        return true;
    }
    chaves.push(chave.to_string());
    false
}

/// A pauta só entra no documento escolhido, e só se ele ainda é o que estava na tela.
pub fn verificar_destino(escolhido: &str, atual: &str) -> Result<(), String> {
    if escolhido.trim().is_empty() {
        return Err("Escolha o destino antes de inserir.".into());
    }
    if escolhido != atual {
        return Err(
            "O documento mudou antes da inserção. Nada foi escrito; confira o destino.".into(),
        );
    }
    Ok(())
}

// ── Continuidade, ficha e ciclo de vida ───────────────────────────────────────

/// Dias ativa sem prazo para propor revisão de utilidade.
pub const DIAS_PARA_REVISAR: u32 = 30;

/// O motivo do modo, em pt-BR, para a ficha.
pub fn motivo_do_modo(modo: Modo) -> &'static str {
    match modo {
        Modo::SomenteNaSessao => {
            "Só roda enquanto você inicia uma sessão. Aguarda a próxima sessão sua."
        }
        Modo::SegundoPlanoLocal => {
            "Continua consultas permitidas, sem observar a tela nem disputar o foco."
        }
        Modo::NavegadorPessoal => {
            "Usa o seu perfil pessoal já conectado, em aba própria e só nos domínios autorizados."
        }
        Modo::NavegadorIsolado => {
            "Lê sites públicos em perfil isolado, sem cookies pessoais nem rede privada."
        }
        Modo::PcDisponivel => "Faz operações locais autorizadas que não dependem da tela.",
        Modo::ServidorFuturo => "Depende de projeto e autorização próprios. Fora do piloto local.",
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ficha {
    pub objetivo: String,
    pub resultado_esperado: String,
    pub etapas: Vec<String>,
    pub modo: Modo,
    pub motivo_modo: String,
    pub permissoes: Vec<String>,
    pub proxima_execucao_ms: Option<i64>,
    /// "ativa", "pausada", "cancelada" ou "aguardando aprovação".
    pub estado: String,
    pub revisar_utilidade: bool,
}

fn estado_da_missao(m: &Missao) -> &'static str {
    if m.cancelada {
        "cancelada"
    } else if m.pausada {
        "pausada"
    } else if !aprovada(m) {
        "aguardando aprovação"
    } else {
        "ativa"
    }
}

pub fn montar_ficha(
    m: &Missao,
    resultado_esperado: &str,
    proxima_execucao_ms: Option<i64>,
    sem_prazo: bool,
    dias_ativa: u32,
) -> Ficha {
    Ficha {
        objetivo: m.objetivo.clone(),
        resultado_esperado: resultado_esperado.to_string(),
        etapas: m.passos.iter().map(|p| p.ferramenta.clone()).collect(),
        modo: m.modo,
        motivo_modo: motivo_do_modo(m.modo).to_string(),
        permissoes: m.ferramentas_permitidas.clone(),
        proxima_execucao_ms,
        estado: estado_da_missao(m).to_string(),
        revisar_utilidade: sem_prazo && dias_ativa >= DIAS_PARA_REVISAR,
    }
}

/// Pausa só esta missão. Cancelada não pausa nem volta.
pub fn pausar(m: &mut Missao) {
    if !m.cancelada {
        m.pausada = true;
    }
}

/// Retoma só com a aprovação da versão atual. Revogar a permissão na pausa é pego por `decidir_passo`.
pub fn retomar_missao(m: &mut Missao) -> Result<(), String> {
    if m.cancelada {
        return Err("A missão foi cancelada. Cancelar não volta.".into());
    }
    if !aprovada(m) {
        return Err("A versão atual precisa da sua aprovação antes de retomar.".into());
    }
    m.pausada = false;
    Ok(())
}

/// Irreversível: a missão não volta, nem retomada nem aprovada.
pub fn cancelar(m: &mut Missao) {
    m.cancelada = true;
}

// ── Persistência (AP04.7, parte pura) ─────────────────────────────────────────
//
// Grava, por missão: a versão aceita (o `Missao` inteiro), a impressão da aprovação, pausa e
// cancelamento, as reservas de efeito, os efeitos conhecidos com o estado de cada um e o último
// passo verificado. Não grava texto de mensagens nem nada além do que `Missao` já tem. A permissão
// nunca vai ao disco: volta como não vigente e só vale depois de revalidada pelo chamador.
// Nenhum caminho do app chama estas funções ainda (ligação nas fatias seguintes).

const ARQUIVO_MISSOES: &str = "missoes.json";

/// O que o chamador guarda de uma missão. `permissao_vigente` nunca vai ao disco: a carga a devolve
/// `false` e só o chamador a põe em `true`, depois de revalidar o acesso.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Registro {
    pub missao: Missao,
    /// Chaves `missao:versao:fonte:evento` já reservadas antes de um efeito (ver `ja_reservada`).
    #[serde(default)]
    pub reservas: Vec<String>,
    /// Efeitos conhecidos e o estado de cada um. Um incerto continua incerto após o reinício.
    #[serde(default)]
    pub tentativas: Vec<Tentativa>,
    /// Id do último passo cujo efeito foi verificado.
    #[serde(default)]
    pub ultimo_passo_verificado: Option<String>,
    #[serde(skip)]
    pub permissao_vigente: bool,
}

/// Pasta do estado de missões: a mesma do resto do pró-ativo.
pub fn dir() -> PathBuf {
    super::estado::dir()
}

/// Grava todas as missões por um temporário e uma troca. Falha deixa o arquivo anterior intacto.
pub fn salvar_em(dir: &Path, registros: &[Registro]) -> bool {
    serde_json::to_vec(registros)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join(ARQUIVO_MISSOES), &bytes))
        .is_ok()
}

/// Lê as missões. Arquivo ausente, ilegível ou de formato errado (inclusive uma missão com campo
/// desconhecido) vira lista vazia: nada roda. Ao carregar, a aprovação só vale se a impressão
/// recalculada bater com a gravada; senão a missão volta a aguardar aprovação.
pub fn carregar_de(dir: &Path) -> Vec<Registro> {
    let lidos: Vec<Registro> = std::fs::read(dir.join(ARQUIVO_MISSOES))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    lidos
        .into_iter()
        .map(|mut r| {
            if !aprovada(&r.missao) {
                r.missao.aprovada_impressao = None;
            }
            // O último passo verificado só conta se a missão ainda tem esse passo.
            let existe = r
                .ultimo_passo_verificado
                .as_ref()
                .is_some_and(|id| r.missao.passos.iter().any(|p| &p.id == id));
            if !existe {
                r.ultimo_passo_verificado = None;
            }
            r
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn passo(id: &str, ferramenta: &str, risco: Risco, destino: &str) -> Passo {
        Passo {
            id: id.into(),
            ferramenta: ferramenta.into(),
            risco,
            destino: destino.into(),
            exclusivo_do_chat: false,
            envia_a_terceiros: false,
        }
    }

    fn missao() -> Missao {
        Missao {
            id: "ms-1".into(),
            versao: 1,
            origem: Origem::PedidoDireto,
            modo: Modo::NavegadorIsolado,
            objetivo: "Ler a pauta sintética da reunião".into(),
            fontes: vec!["pauta-local".into()],
            ferramentas_permitidas: vec!["pagina_ler".into()],
            so_leitura: false,
            passos: vec![passo("p1", "pagina_ler", Risco::Baixo, "leitura:pauta")],
            aprovada_impressao: None,
            pausada: false,
            cancelada: false,
        }
    }

    fn aprovar_atual(m: &mut Missao) {
        let imp = impressao(m);
        aprovar(m, &imp).unwrap();
    }

    fn decidir(m: &Missao, p: &Passo, origem: OrigemChamada) -> Decisao {
        decidir_passo(m, p, origem, false, true, true)
    }

    #[test]
    fn pedido_direto_pontual_autorizado_comeca_imediatamente() {
        assert_eq!(
            iniciar(Origem::PedidoDireto, false, false, None, true),
            Inicio::Imediato
        );
        assert_eq!(
            iniciar(Origem::PedidoDireto, false, false, None, false),
            Inicio::AguardaAprovacao
        );
    }

    #[test]
    fn sugestao_aguarda_aceite() {
        assert_eq!(
            iniciar(Origem::Sugestao, false, false, None, true),
            Inicio::AguardaAprovacao
        );
        let m = Missao {
            origem: Origem::Sugestao,
            ..missao()
        };
        assert!(matches!(
            decidir(&m, &m.passos[0], OrigemChamada::Chat),
            Decisao::Negar(_)
        ));
    }

    #[test]
    fn pedido_recorrente_nao_agenda_antes_da_aprovacao() {
        assert_eq!(
            iniciar(Origem::PedidoDireto, true, false, None, true),
            Inicio::AguardaAprovacao
        );
        let mut m = Missao {
            origem: Origem::Recorrente,
            ..missao()
        };
        assert!(matches!(
            decidir(&m, &m.passos[0], OrigemChamada::Agendador),
            Decisao::Negar(_)
        ));
        aprovar_atual(&mut m);
        assert_eq!(
            decidir(&m, &m.passos[0], OrigemChamada::Agendador),
            Decisao::Executar
        );
    }

    #[test]
    fn edicao_de_escopo_invalida_a_aprovacao() {
        let mut m = missao();
        aprovar_atual(&mut m);
        let imp_antiga = impressao(&m);
        assert!(aprovada(&m));
        assert_eq!(imp_antiga.len(), 64);

        // Pausa, cancelamento e versão não mudam o conteúdo aprovado.
        pausar(&mut m);
        m.versao = 2;
        assert!(aprovada(&m));

        // Cada edição de escopo tira a aprovação.
        let edicoes: Vec<fn(&mut Missao)> = vec![
            |m: &mut Missao| m.objetivo.push_str(" e a do fim"),
            |m: &mut Missao| m.fontes.push("outra-fonte".into()),
            |m: &mut Missao| m.ferramentas_permitidas.push("editor_inserir".into()),
            |m: &mut Missao| m.passos[0].destino = "leitura:outra".into(),
            |m: &mut Missao| m.modo = Modo::PcDisponivel,
            |m: &mut Missao| m.so_leitura = true,
            |m: &mut Missao| {
                m.passos
                    .push(passo("p2", "pagina_ler", Risco::Baixo, "leitura:x"))
            },
        ];
        for editar in edicoes {
            let mut editada = m.clone();
            editar(&mut editada);
            assert!(!aprovada(&editada));
            // A aprovação antiga não vale para o conteúdo editado.
            assert!(aprovar(&mut editada, &imp_antiga).is_err());
        }
    }

    #[test]
    fn retomada_com_permissao_vencida_para_e_nao_age() {
        let mut m = missao();
        aprovar_atual(&mut m);
        pausar(&mut m);
        retomar_missao(&mut m).unwrap();
        let p = m.passos[0].clone();
        // Com a permissão vigente o passo rodaria; sem ela, para antes de qualquer ação.
        assert_eq!(
            decidir_passo(&m, &p, OrigemChamada::Chat, false, true, true),
            Decisao::Executar
        );
        let d = decidir_passo(&m, &p, OrigemChamada::Chat, false, false, true);
        let Decisao::Parar(motivo) = d else {
            panic!("esperava Parar, veio {d:?}");
        };
        assert!(motivo.to_lowercase().contains("revalidar o acesso"));
    }

    #[test]
    fn efeito_confirmado_nunca_repete() {
        let t = Tentativa {
            passo_id: "p1".into(),
            chave: "ms-1:1:pauta-local:reuniao-1".into(),
            estado: EstadoEfeito::Confirmado,
        };
        assert_eq!(retomar(&t), Acao::AvancarSemRepetir);
        assert_eq!(apos_releitura(&t, Some(false)), Acao::AvancarSemRepetir);
        assert_eq!(apos_releitura(&t, None), Acao::AvancarSemRepetir);
    }

    #[test]
    fn queda_apos_digitar_incerto_revalida_e_sem_prova_pede_o_dono() {
        let t = Tentativa {
            passo_id: "p2".into(),
            chave: "ms-1:1:editor:reuniao-1".into(),
            estado: EstadoEfeito::Incerto,
        };
        assert_eq!(retomar(&t), Acao::Revalidar);
        assert_eq!(apos_releitura(&t, None), Acao::PedirDecisaoDoDono);
        assert_eq!(apos_releitura(&t, Some(true)), Acao::AvancarSemRepetir);
        assert_eq!(apos_releitura(&t, Some(false)), Acao::Reexecutar);
    }

    #[test]
    fn sem_efeito_confirmado_a_retomada_reexecuta() {
        for estado in [
            EstadoEfeito::NaoTentado,
            EstadoEfeito::ComprovadamenteAusente,
        ] {
            let t = Tentativa {
                passo_id: "p2".into(),
                chave: "ms-1:1:editor:reuniao-1".into(),
                estado,
            };
            assert_eq!(retomar(&t), Acao::Reexecutar);
        }
    }

    #[test]
    fn missao_so_leitura_para_antes_de_digitar_mesmo_com_editor_autorizado() {
        let mut m = missao();
        m.ferramentas_permitidas.push("editor_inserir".into());
        let editor = passo("p2", "editor_inserir", Risco::Medio, "editor:rascunho");
        m.passos.push(editor.clone());
        aprovar_atual(&mut m);
        // No cotidiano, o editor autorizado roda.
        assert_eq!(decidir(&m, &editor, OrigemChamada::Chat), Decisao::Executar);

        // Limitada à leitura: para antes de digitar, mesmo com o editor autorizado.
        m.so_leitura = true;
        aprovar_atual(&mut m);
        let d = decidir(&m, &editor, OrigemChamada::Chat);
        let Decisao::Parar(motivo) = d else {
            panic!("esperava Parar, veio {d:?}");
        };
        assert!(motivo.contains("limitada à leitura"));
        // A leitura continua permitida.
        assert_eq!(
            decidir(&m, &m.passos[0], OrigemChamada::Chat),
            Decisao::Executar
        );
    }

    #[test]
    fn revogar_na_pausa_vale_na_retomada() {
        let mut m = missao();
        aprovar_atual(&mut m);
        pausar(&mut m);
        let p = m.passos[0].clone();
        assert!(matches!(
            decidir(&m, &p, OrigemChamada::Chat),
            Decisao::Parar(_)
        ));
        // A permissão é revogada durante a pausa.
        retomar_missao(&mut m).unwrap();
        let d = decidir_passo(&m, &p, OrigemChamada::Chat, false, false, true);
        assert!(matches!(d, Decisao::Parar(ref motivo) if motivo.contains("Revalidar")));
    }

    #[test]
    fn missao_ampla_ainda_exige_clique_antes_de_enviar_a_terceiros() {
        let mut m = missao();
        m.ferramentas_permitidas.push("email_enviar".into());
        let envio = Passo {
            envia_a_terceiros: true,
            ..passo("p2", "email_enviar", Risco::Baixo, "terceiros:contato")
        };
        m.passos.push(envio.clone());
        aprovar_atual(&mut m);
        assert!(!m.so_leitura);
        assert!(matches!(
            decidir(&m, &envio, OrigemChamada::Chat),
            Decisao::PedirClique(_)
        ));
        assert!(matches!(
            decidir(&m, &envio, OrigemChamada::Agendador),
            Decisao::PedirClique(_)
        ));
    }

    #[test]
    fn agendador_nunca_executa_passo_exclusivo_do_chat() {
        let mut m = missao();
        m.ferramentas_permitidas.push("proposta_chat".into());
        let proposta = Passo {
            exclusivo_do_chat: true,
            ..passo("p2", "proposta_chat", Risco::Baixo, "leitura:proposta")
        };
        m.passos.push(proposta.clone());
        aprovar_atual(&mut m);
        assert_eq!(
            decidir(&m, &proposta, OrigemChamada::Agendador),
            Decisao::PedirClique("Abra a proposta no chat e confirme.".into())
        );
        assert_eq!(
            decidir(&m, &proposta, OrigemChamada::Chat),
            Decisao::Executar
        );
    }

    #[test]
    fn pausa_global_prevalece() {
        // Tudo o mais falha (sem aprovação, sem permissão, sem ambiente), e a pausa global ainda
        // é a primeira razão a aparecer.
        let m = missao();
        let d = decidir_passo(&m, &m.passos[0], OrigemChamada::Chat, true, false, false);
        let Decisao::Parar(motivo) = d else {
            panic!("esperava Parar, veio {d:?}");
        };
        assert!(motivo.contains("pausa global"));
    }

    #[test]
    fn trocar_documento_antes_da_insercao_e_recusado() {
        assert!(verificar_destino("doc-pauta", "doc-pauta").is_ok());
        assert!(verificar_destino("doc-pauta", "doc-outro").is_err());
        assert!(verificar_destino("", "doc-pauta").is_err());
        // Entre os documentos abertos, só o escolhido recebe a pauta.
        let abertos = ["doc-pauta", "doc-outro", "doc-rascunho"];
        let recebem = abertos
            .iter()
            .filter(|atual| verificar_destino("doc-pauta", atual).is_ok())
            .count();
        assert_eq!(recebem, 1);
    }

    #[test]
    fn segunda_tentativa_da_mesma_ocorrencia_ve_a_reserva() {
        let mut reservas = Vec::new();
        let chave = "ms-1:1:pauta-local:reuniao-1";
        assert!(!ja_reservada(&mut reservas, chave));
        assert!(ja_reservada(&mut reservas, chave));
        assert!(!ja_reservada(&mut reservas, "ms-1:1:pauta-local:reuniao-2"));
    }

    #[test]
    fn ficha_mostra_modo_motivo_e_proxima_execucao() {
        let mut m = missao();
        aprovar_atual(&mut m);
        let f = montar_ficha(
            &m,
            "Pauta lida e resumida",
            Some(1_796_000_000_000),
            false,
            3,
        );
        assert_eq!(f.modo, Modo::NavegadorIsolado);
        assert_eq!(f.motivo_modo, motivo_do_modo(Modo::NavegadorIsolado));
        assert!(f.motivo_modo.contains("isolado"));
        assert_eq!(f.proxima_execucao_ms, Some(1_796_000_000_000));
        assert_eq!(f.estado, "ativa");
        assert_eq!(f.etapas, vec!["pagina_ler".to_string()]);
        assert_eq!(f.permissoes, vec!["pagina_ler".to_string()]);
        assert!(!f.revisar_utilidade);
    }

    #[test]
    fn missao_sem_prazo_propoe_revisao_apos_trinta_dias() {
        let m = missao();
        assert!(!montar_ficha(&m, "", None, true, 29).revisar_utilidade);
        assert!(montar_ficha(&m, "", None, true, 30).revisar_utilidade);
        assert!(!montar_ficha(&m, "", None, false, 90).revisar_utilidade);
    }

    #[test]
    fn cancelar_nao_volta() {
        let mut m = missao();
        aprovar_atual(&mut m);
        cancelar(&mut m);
        assert!(retomar_missao(&mut m).is_err());
        assert!(m.cancelada);
        pausar(&mut m);
        assert!(!m.pausada);
        let imp = impressao(&m);
        assert!(aprovar(&mut m, &imp).is_err());
        assert_eq!(montar_ficha(&m, "", None, false, 0).estado, "cancelada");
        let d = decidir(&m, &m.passos[0], OrigemChamada::Chat);
        assert!(matches!(d, Decisao::Parar(ref motivo) if motivo.contains("cancelada")));
    }

    #[test]
    fn ambiente_do_modo_ausente_para_sem_trocar_de_modo() {
        let mut m = missao();
        m.modo = Modo::NavegadorPessoal;
        aprovar_atual(&mut m);
        let d = decidir_passo(&m, &m.passos[0], OrigemChamada::Chat, false, true, false);
        let Decisao::Parar(motivo) = d else {
            panic!("esperava Parar, veio {d:?}");
        };
        assert!(motivo.contains(Modo::NavegadorPessoal.nome()));
        assert_eq!(m.modo, Modo::NavegadorPessoal);
    }

    #[test]
    fn iniciar_pergunta_antes_de_planejar_e_planeja_so_quando_preciso() {
        assert_eq!(
            iniciar(
                Origem::PedidoDireto,
                false,
                true,
                Some("Qual reunião?".into()),
                true
            ),
            Inicio::Perguntar("Qual reunião?".into())
        );
        assert_eq!(
            iniciar(Origem::PedidoDireto, false, true, None, true),
            Inicio::PlanoEmEtapas
        );
        assert_eq!(
            iniciar(Origem::PedidoDireto, false, false, Some("  ".into()), true),
            Inicio::Imediato
        );
    }

    #[test]
    fn fora_da_lista_permitida_e_risco_alto_pedem_ou_negam() {
        let mut m = missao();
        let fora = passo("p2", "ferramenta_fora", Risco::Baixo, "leitura:x");
        m.passos.push(fora.clone());
        let alto = passo("p3", "pagina_ler", Risco::Alto, "leitura:y");
        m.passos.push(alto.clone());
        aprovar_atual(&mut m);
        assert!(matches!(
            decidir(&m, &fora, OrigemChamada::Chat),
            Decisao::Negar(_)
        ));
        assert!(matches!(
            decidir(&m, &alto, OrigemChamada::Chat),
            Decisao::PedirClique(_)
        ));
    }

    // ── Persistência ──

    fn pasta_de_teste(nome: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lumen-missao-{nome}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn registro(m: Missao) -> Registro {
        Registro {
            missao: m,
            reservas: Vec::new(),
            tentativas: Vec::new(),
            ultimo_passo_verificado: None,
            permissao_vigente: true,
        }
    }

    #[test]
    fn persistencia_ida_e_volta_preserva_aprovacao_efeitos_e_ultimo_passo() {
        let dir = pasta_de_teste("ida-volta");
        let mut m = missao();
        aprovar_atual(&mut m);
        let chave = "ms-1:1:pauta-local:reuniao-1".to_string();
        let original = Registro {
            reservas: vec![chave.clone()],
            tentativas: vec![Tentativa {
                passo_id: "p1".into(),
                chave,
                estado: EstadoEfeito::Confirmado,
            }],
            ultimo_passo_verificado: Some("p1".into()),
            ..registro(m.clone())
        };
        assert!(salvar_em(&dir, std::slice::from_ref(&original)));

        let volta = carregar_de(&dir);
        assert_eq!(volta.len(), 1);
        assert_eq!(volta[0].missao, m);
        assert!(aprovada(&volta[0].missao));
        assert_eq!(volta[0].reservas, original.reservas);
        assert_eq!(volta[0].tentativas, original.tentativas);
        assert_eq!(volta[0].ultimo_passo_verificado.as_deref(), Some("p1"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_arquivo_ausente_ou_corrompido_vira_lista_vazia() {
        let dir = pasta_de_teste("ausente-corrompido");
        assert!(carregar_de(&dir).is_empty());

        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(ARQUIVO_MISSOES), b"[ isto nao e json").unwrap();
        assert!(carregar_de(&dir).is_empty());
        // JSON de outro formato: também não roda nada.
        std::fs::write(dir.join(ARQUIVO_MISSOES), br#"{"missoes":"sim"}"#).unwrap();
        assert!(carregar_de(&dir).is_empty());
        // Um único registro com modo desconhecido derruba o arquivo inteiro, sem virar outro modo.
        assert!(salvar_em(&dir, &[registro(missao())]));
        let caminho = dir.join(ARQUIVO_MISSOES);
        let raw = std::fs::read_to_string(&caminho).unwrap();
        assert!(raw.contains("navegador_isolado"));
        std::fs::write(&caminho, raw.replace("navegador_isolado", "modo_inventado")).unwrap();
        assert!(carregar_de(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_aprovacao_com_impressao_divergente_volta_a_aguardar() {
        let dir = pasta_de_teste("impressao-divergente");
        let mut m = missao();
        aprovar_atual(&mut m);
        assert!(salvar_em(&dir, &[registro(m)]));

        // O objetivo muda no arquivo depois da aprovação (edição fora do app).
        let caminho = dir.join(ARQUIVO_MISSOES);
        let raw = std::fs::read_to_string(&caminho).unwrap();
        assert!(raw.contains("Ler a pauta"));
        std::fs::write(&caminho, raw.replace("Ler a pauta", "Ler outra pauta")).unwrap();

        let volta = carregar_de(&dir).remove(0);
        let r = &volta.missao;
        assert!(!aprovada(r));
        assert_eq!(r.aprovada_impressao, None);
        assert_eq!(
            montar_ficha(r, "", None, false, 0).estado,
            "aguardando aprovação"
        );
        assert!(matches!(
            decidir(r, &r.passos[0], OrigemChamada::Chat),
            Decisao::Negar(_)
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_reserva_evita_repeticao_apos_reinicio() {
        let dir = pasta_de_teste("reserva");
        let chave = "ms-1:1:editor:reuniao-1";
        let mut reservas = Vec::new();
        assert!(!ja_reservada(&mut reservas, chave));
        assert!(salvar_em(
            &dir,
            &[Registro {
                reservas,
                ..registro(missao())
            }]
        ));

        // Reinício: a segunda tentativa da mesma ocorrência vê a reserva; outra ocorrência não.
        let mut volta = carregar_de(&dir).remove(0);
        assert!(ja_reservada(&mut volta.reservas, chave));
        assert!(!ja_reservada(
            &mut volta.reservas,
            "ms-1:1:editor:reuniao-2"
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_efeito_incerto_continua_incerto_e_nao_repete_sem_decisao() {
        let dir = pasta_de_teste("incerto");
        let chave = "ms-1:1:editor:reuniao-1".to_string();
        let mut reservas = Vec::new();
        ja_reservada(&mut reservas, &chave);
        let tentativa = Tentativa {
            passo_id: "p2".into(),
            chave: chave.clone(),
            estado: EstadoEfeito::Incerto,
        };
        assert!(salvar_em(
            &dir,
            &[Registro {
                reservas,
                tentativas: vec![tentativa],
                ..registro(missao())
            }]
        ));

        let volta = carregar_de(&dir).remove(0);
        let t = &volta.tentativas[0];
        assert_eq!(t.estado, EstadoEfeito::Incerto);
        // Depois do reinício ainda é incerto: relê antes de qualquer nova tentativa.
        assert_eq!(retomar(t), Acao::Revalidar);
        // Sem prova na releitura, a decisão vai para o dono.
        assert_eq!(apos_releitura(t, None), Acao::PedirDecisaoDoDono);
        // A reserva da ocorrência também sobrevive.
        let mut reservas = volta.reservas.clone();
        assert!(ja_reservada(&mut reservas, &chave));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_cancelada_continua_cancelada_apos_reinicio() {
        let dir = pasta_de_teste("cancelada");
        let mut m = missao();
        aprovar_atual(&mut m);
        cancelar(&mut m);
        assert!(salvar_em(&dir, &[registro(m)]));

        let mut volta = carregar_de(&dir).remove(0).missao;
        assert!(volta.cancelada);
        assert!(retomar_missao(&mut volta).is_err());
        pausar(&mut volta);
        assert!(!volta.pausada);
        let imp = impressao(&volta);
        assert!(aprovar(&mut volta, &imp).is_err());
        assert!(matches!(
            decidir(&volta, &volta.passos[0], OrigemChamada::Chat),
            Decisao::Parar(ref motivo) if motivo.contains("cancelada")
        ));
        assert_eq!(montar_ficha(&volta, "", None, false, 0).estado, "cancelada");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_permissao_volta_nao_vigente_e_revogada_apos_carga_para() {
        let dir = pasta_de_teste("permissao");
        let mut m = missao();
        aprovar_atual(&mut m);
        pausar(&mut m);
        // A permissão estava vigente antes do reinício; o disco não guarda isso.
        assert!(salvar_em(&dir, &[registro(m)]));

        let mut volta = carregar_de(&dir).remove(0);
        assert!(volta.missao.pausada);
        assert!(!volta.permissao_vigente);
        retomar_missao(&mut volta.missao).unwrap();
        let p = volta.missao.passos[0].clone();
        let decidir_com = |vigente: bool| {
            decidir_passo(&volta.missao, &p, OrigemChamada::Chat, false, vigente, true)
        };
        // Sem revalidar, para antes de qualquer ação.
        assert!(matches!(
            decidir_com(volta.permissao_vigente),
            Decisao::Parar(ref motivo) if motivo.contains("Revalidar")
        ));
        // Revalidado, o passo roda; revogado depois da carga, volta a parar.
        assert_eq!(decidir_com(true), Decisao::Executar);
        assert!(matches!(decidir_com(false), Decisao::Parar(_)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_ultimo_passo_so_vale_se_a_missao_ainda_o_tem() {
        let dir = pasta_de_teste("ultimo-passo");
        let r = Registro {
            ultimo_passo_verificado: Some("p-que-sumiu".into()),
            ..registro(missao())
        };
        assert!(salvar_em(&dir, &[r]));
        assert_eq!(carregar_de(&dir)[0].ultimo_passo_verificado, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persistencia_salvar_substitui_sem_deixar_temporario() {
        let dir = pasta_de_teste("atomica");
        assert!(salvar_em(&dir, &[]));
        assert!(salvar_em(&dir, &[registro(missao())]));
        assert_eq!(carregar_de(&dir).len(), 1);
        let nomes: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(nomes, vec![ARQUIVO_MISSOES.to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
