// Rotina por frase, demonstração ou repetição (AP05c). **Núcleo puro**: não grava, não lê a tela,
// não chama ferramenta e não dispara nada. As três entradas viram um `Rascunho` pelo mesmo caminho:
// `montar` e depois `validar`, que é o único validador delas.
//
// Regras centrais:
// - valor digitado vira `{parametro_n}`: o literal nunca entra no rascunho, na impressão nem no histórico;
// - controle sem referência estável pede esclarecimento; nunca se aproxima por coordenadas;
// - a aprovação vale para a impressão vista; qualquer alteração a tira;
// - simular, alterar e descartar não agem: só a aprovação explícita seguida do executor dispara.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::i18n::tf;
use crate::mochi::guardas::canonico;

pub const MAX_PASSOS: usize = 20;
pub const MAX_FRASE: usize = 500;
const GATILHO_FRASE: &str = "Pedido por frase";
const GATILHO_DEMO: &str = "Pedido do dono (demonstração)";
const GATILHO_REPETICAO: &str = "Repetição da demonstração";
pub const FREQ_SOB_PEDIDO: &str = "Sob pedido";
pub const FREQ_RECORRENTE: &str = "Recorrente (padrão autorizado)";
/// Nomes de tecla não são dado pessoal; qualquer outro valor de `Teclar` vira parâmetro.
const TECLAS_FIXAS: &[&str] = &[
    "Enter",
    "Tab",
    "Esc",
    "Backspace",
    "Delete",
    "Home",
    "End",
    "PageUp",
    "PageDown",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Tipo {
    Clique,
    Digitar,
    Abrir,
    Teclar,
}

impl Tipo {
    fn nome(self) -> &'static str {
        match self {
            Tipo::Clique => "Clique",
            Tipo::Digitar => "Digitar",
            Tipo::Abrir => "Abrir",
            Tipo::Teclar => "Teclar",
        }
    }
}

/// Um evento de acessibilidade já registrado. `valor` é o dado digitado: sai do rascunho como parâmetro.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventoAcess {
    pub app: String,
    pub tipo: Tipo,
    /// Id estável do controle (nunca posição na tela).
    pub referencia: Option<String>,
    pub valor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Entrada {
    Frase(String),
    Demonstracao(Vec<EventoAcess>),
    Repeticao(Vec<EventoAcess>),
}

/// O valor de um passo: um parâmetro a preencher, uma tecla fixa, ou nada.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ParametroOuLiteral {
    Parametro(String),
    Literal(String),
    Nenhum,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PassoRascunho {
    /// `app:Tipo`, por exemplo `Planilha:Clique`.
    pub ferramenta: String,
    /// Id estável do controle; vazio quando falta.
    pub referencia: String,
    pub valor: ParametroOuLiteral,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rascunho {
    pub versao: u32,
    pub gatilho: String,
    pub frequencia: String,
    /// `app:Tipo` de cada passo, sem repetir.
    pub ferramentas: Vec<String>,
    /// Os apps onde a rotina age.
    pub destinos: Vec<String>,
    /// `acessibilidade:app`, um por destino.
    pub permissoes: Vec<String>,
    pub resultado_esperado: String,
    pub passos: Vec<PassoRascunho>,
    /// Os nomes `{parametro_n}` que o dono preenche antes de rodar.
    pub parametros: Vec<String>,
    /// A impressão que o dono aprovou (`None` = sem aprovação).
    pub aprovada_impressao: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Pendencia {
    /// O passo (`passo n`) não tem referência estável do controle.
    FaltaReferenciaSegura(String),
    AppNaoAutorizado(String),
    ColetaInativa,
    /// Aponta o passo que não pode virar rotina.
    OperacaoNaoRepresentavel(String),
}

impl Pendencia {
    /// Texto em pt-BR para o dono.
    pub fn motivo(&self) -> String {
        match self {
            Pendencia::FaltaReferenciaSegura(passo) => format!(
                "{passo}: falta uma referência segura do controle. Pergunte qual é o controle."
            ),
            Pendencia::AppNaoAutorizado(app) => {
                format!("O app \"{app}\" não está autorizado.")
            }
            Pendencia::ColetaInativa => {
                "A coleta não está concluída: comece e termine a coleta com início e fim explícitos."
                    .into()
            }
            Pendencia::OperacaoNaoRepresentavel(passo) => {
                format!("{passo}. Esta operação não pode virar rotina.")
            }
        }
    }
}

/// Um passo antes de montar o rascunho: a forma comum das três entradas.
#[derive(Clone, Debug)]
struct Proposto {
    app: String,
    tipo: Tipo,
    referencia: String,
    valor: Option<String>,
}

fn app_autorizado(app: &str, apps: &[String]) -> bool {
    let alvo = app.trim().to_lowercase();
    !alvo.is_empty() && apps.iter().any(|a| a.trim().to_lowercase() == alvo)
}

/// Id estável: minúsculas, dígitos e `._:-`, começando por letra ou dígito.
fn id_estavel(s: &str) -> bool {
    let mut cs = s.chars();
    matches!(cs.next(), Some(c) if c.is_ascii_lowercase() || c.is_ascii_digit())
        && s.len() <= 128
        && cs.all(|c| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | ':' | '-')
        })
}

fn texto_util(v: &Option<String>) -> Option<&str> {
    v.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

fn sem_aspas(s: &str) -> String {
    let t = s.trim();
    let entre_aspas = t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')));
    if entre_aspas {
        t[1..t.len() - 1].to_string()
    } else {
        t.to_string()
    }
}

fn permissao_de(app: &str) -> String {
    format!("acessibilidade:{app}")
}

/// Forma mínima: `verbo app/referencia [valor]`, uma cláusula por `;`. Texto livre não é interpretado.
fn parse_frase(texto: &str, apps: &[String]) -> Result<Vec<Proposto>, Pendencia> {
    if texto.chars().count() > MAX_FRASE {
        return Err(Pendencia::OperacaoNaoRepresentavel(
            "A frase é longa demais".into(),
        ));
    }
    let clausulas: Vec<&str> = texto.split(';').filter(|c| !c.trim().is_empty()).collect();
    if clausulas.is_empty() {
        return Err(Pendencia::OperacaoNaoRepresentavel(
            "A frase não tem ação".into(),
        ));
    }
    let mut propostos = Vec::with_capacity(clausulas.len());
    for (i, clausula) in clausulas.iter().enumerate() {
        let n = i + 1;
        let palavras: Vec<&str> = clausula.split_whitespace().collect();
        let tipo = match palavras[0].to_lowercase().as_str() {
            "clicar" => Tipo::Clique,
            "digitar" => Tipo::Digitar,
            "abrir" => Tipo::Abrir,
            "teclar" => Tipo::Teclar,
            _ => {
                return Err(Pendencia::OperacaoNaoRepresentavel(format!(
                    "passo {n}: operação não reconhecida"
                )))
            }
        };
        let Some(&alvo) = palavras.get(1) else {
            return Err(Pendencia::FaltaReferenciaSegura(format!("passo {n}")));
        };
        let (app, referencia) = alvo.split_once('/').unwrap_or((alvo, ""));
        if !app_autorizado(app, apps) {
            return Err(Pendencia::AppNaoAutorizado(app.to_string()));
        }
        let resto = palavras
            .iter()
            .skip(2)
            .copied()
            .collect::<Vec<&str>>()
            .join(" ");
        let valor = sem_aspas(&resto);
        propostos.push(Proposto {
            app: app.trim().to_string(),
            tipo,
            referencia: referencia.trim().to_string(),
            valor: (!valor.is_empty()).then_some(valor),
        });
    }
    Ok(propostos)
}

fn eventos_para_proposto(
    eventos: &[EventoAcess],
    apps: &[String],
) -> Result<Vec<Proposto>, Pendencia> {
    eventos
        .iter()
        .map(|ev| {
            if !app_autorizado(&ev.app, apps) {
                return Err(Pendencia::AppNaoAutorizado(ev.app.clone()));
            }
            Ok(Proposto {
                app: ev.app.trim().to_string(),
                tipo: ev.tipo,
                referencia: ev.referencia.clone().unwrap_or_default(),
                valor: ev.valor.clone(),
            })
        })
        .collect()
}

fn unicos(itens: impl Iterator<Item = String>) -> Vec<String> {
    let mut v: Vec<String> = Vec::new();
    for item in itens {
        if !v.contains(&item) {
            v.push(item);
        }
    }
    v
}

/// Transforma os passos no rascunho. Não valida: quem valida é `validar`.
fn montar(gatilho: &str, frequencia: &str, propostos: &[Proposto]) -> Rascunho {
    let mut parametros: Vec<String> = Vec::new();
    let mut passos = Vec::with_capacity(propostos.len());
    for p in propostos {
        let valor = match p.tipo {
            Tipo::Clique | Tipo::Abrir => ParametroOuLiteral::Nenhum,
            Tipo::Digitar | Tipo::Teclar => match texto_util(&p.valor) {
                None => ParametroOuLiteral::Nenhum,
                Some(t) if p.tipo == Tipo::Teclar && TECLAS_FIXAS.contains(&t) => {
                    ParametroOuLiteral::Literal(t.to_string())
                }
                Some(_) => {
                    let nome = format!("{{parametro_{}}}", parametros.len() + 1);
                    parametros.push(nome.clone());
                    ParametroOuLiteral::Parametro(nome)
                }
            },
        };
        passos.push(PassoRascunho {
            ferramenta: format!("{}:{}", p.app, p.tipo.nome()),
            referencia: p.referencia.clone(),
            valor,
        });
    }
    let ferramentas = unicos(passos.iter().map(|p| p.ferramenta.clone()));
    let destinos = unicos(propostos.iter().map(|p| p.app.clone()));
    let permissoes = destinos.iter().map(|a| permissao_de(a)).collect();
    let resultado_esperado = format!(
        "{} passo(s) em {}, nesta ordem.",
        passos.len(),
        destinos.join(", ")
    );
    Rascunho {
        versao: 1,
        gatilho: gatilho.into(),
        frequencia: frequencia.into(),
        ferramentas,
        destinos,
        permissoes,
        resultado_esperado,
        passos,
        parametros,
        aprovada_impressao: None,
    }
}

/// Checa um passo montado. Só aqui se decide se o passo pode virar rotina.
fn checar_passo(n: usize, passo: &PassoRascunho, parametros: &[String]) -> Result<(), Pendencia> {
    if !id_estavel(&passo.referencia) {
        return Err(Pendencia::FaltaReferenciaSegura(format!("passo {n}")));
    }
    let tipo = passo.ferramenta.rsplit(':').next().unwrap_or("");
    match (tipo, &passo.valor) {
        ("Clique" | "Abrir", ParametroOuLiteral::Nenhum) => Ok(()),
        ("Digitar" | "Teclar", ParametroOuLiteral::Parametro(p)) if parametros.contains(p) => {
            Ok(())
        }
        ("Digitar" | "Teclar", ParametroOuLiteral::Parametro(_)) => Err(
            Pendencia::OperacaoNaoRepresentavel(format!("passo {n}: parâmetro sem definição")),
        ),
        ("Teclar", ParametroOuLiteral::Literal(t)) if TECLAS_FIXAS.contains(&t.as_str()) => Ok(()),
        ("Digitar", ParametroOuLiteral::Literal(_)) => Err(Pendencia::OperacaoNaoRepresentavel(
            format!("passo {n}: texto digitado sem parâmetro"),
        )),
        ("Digitar", ParametroOuLiteral::Nenhum) => Err(Pendencia::OperacaoNaoRepresentavel(
            format!("passo {n}: digitação sem texto"),
        )),
        ("Teclar", ParametroOuLiteral::Nenhum) => Err(Pendencia::OperacaoNaoRepresentavel(
            format!("passo {n}: tecla não informada"),
        )),
        _ => Err(Pendencia::OperacaoNaoRepresentavel(format!(
            "passo {n}: operação não representável"
        ))),
    }
}

/// O único validador das três entradas (e da restauração): um rascunho só é válido se passar aqui.
pub fn validar(r: &Rascunho) -> Result<(), Pendencia> {
    if r.gatilho.trim().is_empty() {
        return Err(Pendencia::OperacaoNaoRepresentavel(
            "A rotina não tem gatilho".into(),
        ));
    }
    if r.passos.is_empty() {
        return Err(Pendencia::OperacaoNaoRepresentavel(
            "A rotina não tem passos".into(),
        ));
    }
    if r.passos.len() > MAX_PASSOS {
        return Err(Pendencia::OperacaoNaoRepresentavel(format!(
            "A rotina tem mais de {MAX_PASSOS} passos"
        )));
    }
    for (i, passo) in r.passos.iter().enumerate() {
        checar_passo(i + 1, passo, &r.parametros)?;
    }
    Ok(())
}

/// Converte uma entrada em rascunho, sem executar nada.
/// `coleta_ativa`: a demonstração ou a repetição vêm de uma coleta com início e fim explícitos.
/// A frase não passa pela coleta, mas passa pelo mesmo validador.
pub fn para_rascunho(
    entrada: &Entrada,
    apps_autorizados: &[String],
    coleta_ativa: bool,
) -> Result<Rascunho, Pendencia> {
    let (gatilho, frequencia, propostos) = match entrada {
        Entrada::Frase(texto) => (
            GATILHO_FRASE,
            FREQ_SOB_PEDIDO,
            parse_frase(texto, apps_autorizados)?,
        ),
        Entrada::Demonstracao(eventos) => {
            if !coleta_ativa {
                return Err(Pendencia::ColetaInativa);
            }
            (
                GATILHO_DEMO,
                FREQ_SOB_PEDIDO,
                eventos_para_proposto(eventos, apps_autorizados)?,
            )
        }
        Entrada::Repeticao(eventos) => {
            if !coleta_ativa {
                return Err(Pendencia::ColetaInativa);
            }
            (
                GATILHO_REPETICAO,
                FREQ_RECORRENTE,
                eventos_para_proposto(eventos, apps_autorizados)?,
            )
        }
    };
    let rascunho = montar(gatilho, frequencia, &propostos);
    validar(&rascunho)?;
    Ok(rascunho)
}

// ── Coleta da demonstração ────────────────────────────────────────────────────

#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Motivo {
    Pausa,
    Revogacao,
    Privado,
}

#[cfg(test)]
impl Motivo {
    fn nome(self) -> &'static str {
        match self {
            Motivo::Pausa => "pausa global",
            Motivo::Revogacao => "permissão revogada",
            Motivo::Privado => "modo privado",
        }
    }
}

#[cfg(test)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Registro {
    Gravado,
    /// Sem início explícito: nada é guardado.
    Ignorado,
    Interrompida(Motivo),
}

/// A coleta entre o início e o fim explícitos do dono. `historico` guarda só tipo, app e referência.
#[cfg(test)]
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ColetaDemo {
    pub ativa: bool,
    pub eventos: Vec<EventoAcess>,
    pub historico: Vec<String>,
}

#[cfg(test)]
impl ColetaDemo {
    pub fn iniciar(&mut self) {
        self.ativa = true;
        self.eventos.clear();
        self.historico.clear();
        self.historico.push("coleta iniciada".into());
    }

    /// Pausa, revogação ou modo privado interrompem a coleta e descartam tudo o que já foi coletado.
    /// Evento privado nunca é guardado.
    pub fn registrar(
        &mut self,
        ev: EventoAcess,
        privado: bool,
        pausa_global: bool,
        revogado: bool,
    ) -> Registro {
        if !self.ativa {
            return Registro::Ignorado;
        }
        let motivo = if pausa_global {
            Some(Motivo::Pausa)
        } else if revogado {
            Some(Motivo::Revogacao)
        } else if privado {
            Some(Motivo::Privado)
        } else {
            None
        };
        if let Some(motivo) = motivo {
            self.eventos.clear();
            self.ativa = false;
            self.historico
                .push(format!("coleta interrompida: {}", motivo.nome()));
            return Registro::Interrompida(motivo);
        }
        let referencia = ev.referencia.as_deref().unwrap_or("(sem referência)");
        self.historico.push(format!(
            "passo {}: {} em {}/{}",
            self.eventos.len() + 1,
            ev.tipo.nome(),
            ev.app,
            referencia
        ));
        self.eventos.push(ev);
        Registro::Gravado
    }

    /// Encerra a coleta e entrega os eventos (a coleta fica vazia).
    pub fn terminar(&mut self) -> Vec<EventoAcess> {
        self.ativa = false;
        self.historico.push("coleta encerrada".into());
        std::mem::take(&mut self.eventos)
    }
}

// ── Simulação e aprovação ─────────────────────────────────────────────────────

/// Um passo como a simulação o mostra: o que faria e se a execução pede clique a cada vez.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PassoSimulado {
    /// Começa em 1.
    pub ordem: usize,
    pub ferramenta: String,
    pub referencia: String,
    /// Frase em pt-BR sem valor digitado: aparece só o nome do parâmetro ou a tecla fixa.
    pub resultado_esperado: String,
    pub pede_confirmacao: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Simulacao {
    /// A versão do rascunho simulado: a tela confere se é a versão que o dono vê.
    pub versao: u32,
    pub gatilho: String,
    pub frequencia: String,
    pub ferramentas: Vec<String>,
    pub destinos: Vec<String>,
    pub permissoes: Vec<String>,
    /// Destinos sem a permissão correspondente: a rotina não roda neles até o dono conceder.
    pub sem_permissao: Vec<String>,
    pub resultado_esperado: String,
    pub passos: usize,
    pub passos_simulados: Vec<PassoSimulado>,
}

/// Quem roda um passo pede clique a cada vez quando o risco dele é alto (`executor.rs`). A proposta
/// não traz classe de risco por passo, então nenhum passo tem como ser classificado como baixo: todos
/// pedem confirmação. Quando houver classificação, este é o único lugar para mudar.
fn pede_confirmacao(_passo: &PassoRascunho) -> bool {
    true
}

/// O que o passo faz, em pt-BR, sem valor digitado. Quem valida a referência é `validar`; aqui só se lê.
fn resultado_do_passo(passo: &PassoRascunho) -> String {
    let (app, tipo) = passo
        .ferramenta
        .rsplit_once(':')
        .unwrap_or((passo.ferramenta.as_str(), ""));
    let alvo = if passo.referencia.is_empty() {
        "controle sem referência".to_string()
    } else {
        passo.referencia.clone()
    };
    let valor = match &passo.valor {
        ParametroOuLiteral::Parametro(nome) | ParametroOuLiteral::Literal(nome) => nome.clone(),
        ParametroOuLiteral::Nenhum => String::new(),
    };
    match tipo {
        "Clique" => format!("Clicar em {alvo} em {app}."),
        "Abrir" => format!("Abrir {app}."),
        "Digitar" => format!("Digitar {valor} em {alvo} em {app}."),
        "Teclar" => format!("Teclar {valor} em {app}."),
        _ => format!("Operação em {app}."),
    }
}

/// Pura: mostra o que a rotina faria. Não altera o rascunho e não dispara nada.
pub fn simular(r: &Rascunho) -> Simulacao {
    let passos_simulados = r
        .passos
        .iter()
        .enumerate()
        .map(|(i, p)| PassoSimulado {
            ordem: i + 1,
            ferramenta: p.ferramenta.clone(),
            referencia: p.referencia.clone(),
            resultado_esperado: resultado_do_passo(p),
            pede_confirmacao: pede_confirmacao(p),
        })
        .collect();
    Simulacao {
        versao: r.versao,
        gatilho: r.gatilho.clone(),
        frequencia: r.frequencia.clone(),
        ferramentas: r.ferramentas.clone(),
        destinos: r.destinos.clone(),
        permissoes: r.permissoes.clone(),
        sem_permissao: r
            .destinos
            .iter()
            .filter(|d| !r.permissoes.contains(&permissao_de(d)))
            .cloned()
            .collect(),
        resultado_esperado: r.resultado_esperado.clone(),
        passos: r.passos.len(),
        passos_simulados,
    }
}

fn valor_json(v: &ParametroOuLiteral) -> Value {
    match v {
        ParametroOuLiteral::Parametro(nome) => json!({ "p": nome }),
        ParametroOuLiteral::Literal(t) => json!({ "l": t }),
        ParametroOuLiteral::Nenhum => Value::Null,
    }
}

/// SHA-256 do conteúdo canônico. Exclui `versao` e `aprovada_impressao`: é isto que o dono vê e aprova.
pub fn impressao(r: &Rascunho) -> String {
    let corpo = json!({
        "gatilho": r.gatilho,
        "frequencia": r.frequencia,
        "ferramentas": r.ferramentas,
        "destinos": r.destinos,
        "permissoes": r.permissoes,
        "resultado": r.resultado_esperado,
        "parametros": r.parametros,
        "passos": r.passos.iter().map(|p| json!({
            "f": p.ferramenta,
            "r": p.referencia,
            "v": valor_json(&p.valor),
        })).collect::<Vec<_>>(),
    });
    let digest = ring::digest::digest(&ring::digest::SHA256, canonico(&corpo).as_bytes());
    digest.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

pub fn aprovada(r: &Rascunho) -> bool {
    r.aprovada_impressao.as_deref() == Some(impressao(r).as_str())
}

/// O clique "Aprovar": só vale para a impressão que o dono viu, e o rascunho precisa ser válido.
pub fn aprovar(r: &mut Rascunho, vista: &str) -> Result<(), String> {
    if impressao(r) != vista {
        return Err("O rascunho mudou desde que você o viu. Revise e aprove de novo.".into());
    }
    validar(r).map_err(|e| e.motivo())?;
    r.aprovada_impressao = Some(vista.to_string());
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Campo {
    Frequencia(String),
    #[cfg(test)]
    Destinos(Vec<String>),
    #[cfg(test)]
    Permissoes(Vec<String>),
    /// Troca a referência do passo (índice de 0). Vazia = referência removida.
    Alvo {
        passo: usize,
        referencia: String,
    },
}

/// Muda o rascunho. Qualquer mudança revoga a aprovação: a impressão nova já não é a vista.
pub fn alterar(r: &mut Rascunho, campo: Campo) {
    match campo {
        Campo::Frequencia(f) => r.frequencia = f,
        #[cfg(test)]
        Campo::Destinos(v) => r.destinos = v,
        #[cfg(test)]
        Campo::Permissoes(v) => r.permissoes = v,
        Campo::Alvo { passo, referencia } => {
            if let Some(p) = r.passos.get_mut(passo) {
                p.referencia = referencia;
            }
        }
    }
    r.aprovada_impressao = None;
}

// ── Biblioteca ────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Biblioteca {
    pub versoes: Vec<Rascunho>,
}

impl Biblioteca {
    pub fn proxima_versao(&self) -> u32 {
        self.versoes.iter().map(|r| r.versao).max().unwrap_or(0) + 1
    }

    /// Guarda uma nova versão e devolve o número dela.
    #[cfg(test)]
    pub fn adicionar(&mut self, mut r: Rascunho) -> u32 {
        let versao = self.proxima_versao();
        r.versao = versao;
        self.versoes.push(r);
        versao
    }

    pub fn versao(&self, versao: u32) -> Option<&Rascunho> {
        self.versoes.iter().find(|r| r.versao == versao)
    }
}

/// O que mudou entre duas versões da mesma proposta. Só diz o que mudou: nunca traz valor digitado,
/// só nomes de app, ferramenta, permissão e a referência do controle.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diferencas {
    pub frequencia_mudou: bool,
    pub permissoes_mudaram: bool,
    pub destinos_mudaram: bool,
    pub ferramentas_mudaram: bool,
    pub resultado_mudou: bool,
    /// Ordens (começam em 1) dos passos que entraram na versão nova.
    pub passos_adicionados: Vec<usize>,
    /// Ordens, na versão antiga, dos passos que saíram.
    pub passos_removidos: Vec<usize>,
    /// Ordens, na versão nova, dos passos cuja ferramenta, referência ou valor mudou.
    pub passos_alterados: Vec<usize>,
    /// Uma linha curta em pt-BR por diferença.
    pub linhas: Vec<String>,
}

/// Os itens que a lista nova ganhou e os que perdeu, na ordem em que aparecem.
fn ganhos_e_perdas(antiga: &[String], nova: &[String]) -> (Vec<String>, Vec<String>) {
    let ganhos = nova
        .iter()
        .filter(|i| !antiga.contains(*i))
        .cloned()
        .collect();
    let perdas = antiga
        .iter()
        .filter(|i| !nova.contains(*i))
        .cloned()
        .collect();
    (ganhos, perdas)
}

/// Compara duas versões: frequência, ferramentas, destinos, permissões, passos e resultado esperado.
pub fn comparar(antiga: &Rascunho, nova: &Rascunho) -> Diferencas {
    let mut d = Diferencas {
        frequencia_mudou: antiga.frequencia != nova.frequencia,
        permissoes_mudaram: antiga.permissoes != nova.permissoes,
        destinos_mudaram: antiga.destinos != nova.destinos,
        ferramentas_mudaram: antiga.ferramentas != nova.ferramentas,
        resultado_mudou: antiga.resultado_esperado != nova.resultado_esperado,
        ..Diferencas::default()
    };
    let mut linhas = Vec::new();
    if d.frequencia_mudou {
        linhas.push(tf(
            "Frequency: from {old} to {new}.",
            &[("old", &antiga.frequencia), ("new", &nova.frequencia)],
        ));
    }
    let (ganhos, perdas) = ganhos_e_perdas(&antiga.ferramentas, &nova.ferramentas);
    if !ganhos.is_empty() {
        linhas.push(tf(
            "Tools added: {items}.",
            &[("items", &ganhos.join(", "))],
        ));
    }
    if !perdas.is_empty() {
        linhas.push(tf(
            "Tools removed: {items}.",
            &[("items", &perdas.join(", "))],
        ));
    }
    let (ganhos, perdas) = ganhos_e_perdas(&antiga.destinos, &nova.destinos);
    if !ganhos.is_empty() {
        linhas.push(tf(
            "Destinations added: {items}.",
            &[("items", &ganhos.join(", "))],
        ));
    }
    if !perdas.is_empty() {
        linhas.push(tf(
            "Destinations removed: {items}.",
            &[("items", &perdas.join(", "))],
        ));
    }
    let (ganhos, perdas) = ganhos_e_perdas(&antiga.permissoes, &nova.permissoes);
    if !ganhos.is_empty() {
        linhas.push(tf(
            "Permissions granted: {items}.",
            &[("items", &ganhos.join(", "))],
        ));
    }
    if !perdas.is_empty() {
        linhas.push(tf(
            "Permissions removed: {items}.",
            &[("items", &perdas.join(", "))],
        ));
    }
    // Passos pela posição: o que existe nas duas versões e mudou, e o que sobra de um lado só.
    let comum = antiga.passos.len().min(nova.passos.len());
    d.passos_alterados = (0..comum)
        .filter(|&i| antiga.passos[i] != nova.passos[i])
        .map(|i| i + 1)
        .collect();
    d.passos_adicionados = (comum + 1..=nova.passos.len()).collect();
    d.passos_removidos = (comum + 1..=antiga.passos.len()).collect();
    for &n in &d.passos_alterados {
        let texto = resultado_do_passo(&nova.passos[n - 1]);
        linhas.push(tf(
            "Step {n} changed: {text}",
            &[("n", &n.to_string()), ("text", &texto)],
        ));
    }
    for &n in &d.passos_adicionados {
        let texto = resultado_do_passo(&nova.passos[n - 1]);
        linhas.push(tf(
            "Step {n} added: {text}",
            &[("n", &n.to_string()), ("text", &texto)],
        ));
    }
    for &n in &d.passos_removidos {
        let texto = resultado_do_passo(&antiga.passos[n - 1]);
        linhas.push(tf(
            "Step {n} removed: {text}",
            &[("n", &n.to_string()), ("text", &texto)],
        ));
    }
    if d.resultado_mudou {
        linhas.push(tf(
            "Expected result now: {new}",
            &[("new", &nova.resultado_esperado)],
        ));
    }
    d.linhas = linhas;
    d
}

/// Muda controle, destino, ferramenta ou permissão: quem chama para, propõe correção, simula de novo
/// e pede aprovação. Frequência sozinha não para.
#[cfg(test)]
pub fn parar_antes_de_agir(a: &Rascunho, b: &Rascunho) -> bool {
    let d = comparar(a, b);
    let controle_mudou = a
        .passos
        .iter()
        .map(|p| (&p.ferramenta, &p.referencia))
        .ne(b.passos.iter().map(|p| (&p.ferramenta, &p.referencia)));
    d.destinos_mudaram || d.ferramentas_mudaram || d.permissoes_mudaram || controle_mudou
}

/// Volta a uma versão. Só volta permissão ainda vigente (interseção), sai sem aprovação e vira nova versão.
pub fn restaurar(
    lib: &Biblioteca,
    versao: u32,
    permissoes_atuais: &[String],
) -> Result<Rascunho, String> {
    let antiga = lib
        .versao(versao)
        .ok_or_else(|| format!("A versão {versao} não existe."))?;
    let mut r = antiga.clone();
    r.permissoes.retain(|p| permissoes_atuais.contains(p));
    r.aprovada_impressao = None;
    r.versao = lib.proxima_versao();
    validar(&r).map_err(|e| e.motivo())?;
    Ok(r)
}

#[cfg(test)]
fn mesmos(a: &[String], b: &[String]) -> bool {
    let mut x = a.to_vec();
    let mut y = b.to_vec();
    x.sort();
    y.sort();
    x == y
}

/// A primeira rotina já guardada com o mesmo gatilho e os mesmos destinos. Mostrar antes de propor outra.
#[cfg(test)]
pub fn rotina_semelhante(lib_existente: &[Rascunho], novo: &Rascunho) -> Option<usize> {
    lib_existente
        .iter()
        .position(|r| r.gatilho == novo.gatilho && mesmos(&r.destinos, &novo.destinos))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(app: &str, tipo: Tipo, referencia: Option<&str>, valor: Option<&str>) -> EventoAcess {
        EventoAcess {
            app: app.into(),
            tipo,
            referencia: referencia.map(Into::into),
            valor: valor.map(Into::into),
        }
    }

    fn apps() -> Vec<String> {
        vec!["Planilha".into(), "Mail".into()]
    }

    fn demo(eventos: Vec<EventoAcess>) -> Rascunho {
        para_rascunho(&Entrada::Demonstracao(eventos), &apps(), true).unwrap()
    }

    #[test]
    fn tres_entradas_passam_pelo_mesmo_validador_e_nao_executam() {
        let eventos = vec![
            ev("Planilha", Tipo::Clique, Some("btn-enviar"), None),
            ev(
                "Planilha",
                Tipo::Digitar,
                Some("campo-nome"),
                Some("Ana Sintetica"),
            ),
        ];
        let frase = Entrada::Frase(
            "clicar Planilha/btn-enviar; digitar Planilha/campo-nome Ana Sintetica".into(),
        );
        let entradas = [
            frase,
            Entrada::Demonstracao(eventos.clone()),
            Entrada::Repeticao(eventos),
        ];
        let rascunhos: Vec<Rascunho> = entradas
            .iter()
            .map(|e| para_rascunho(e, &apps(), true).unwrap())
            .collect();
        for r in &rascunhos {
            assert!(validar(r).is_ok());
            assert!(!aprovada(r));
        }
        // Mesmo objetivo: os passos são iguais nas três formas.
        assert_eq!(rascunhos[0].passos, rascunhos[1].passos);
        assert_eq!(rascunhos[1].passos, rascunhos[2].passos);
        assert_eq!(rascunhos[0].parametros, vec!["{parametro_1}".to_string()]);
    }

    #[test]
    fn mudanca_de_alvo_revoga_aprovacao() {
        let mut r = demo(vec![ev("Planilha", Tipo::Clique, Some("btn-enviar"), None)]);
        let vista = impressao(&r);
        aprovar(&mut r, &vista).unwrap();
        assert!(aprovada(&r));
        let antes = r.clone();
        alterar(
            &mut r,
            Campo::Alvo {
                passo: 0,
                referencia: "btn-cancelar".into(),
            },
        );
        assert!(!aprovada(&r));
        assert!(parar_antes_de_agir(&antes, &r));
        // A impressão vista antes já não vale para o rascunho novo.
        assert!(aprovar(&mut r, &vista).is_err());
        let nova = impressao(&r);
        aprovar(&mut r, &nova).unwrap();
        assert!(aprovada(&r));
    }

    #[test]
    fn voltar_a_versao_antiga_nao_restaura_permissao_revogada() {
        let v1 = demo(vec![
            ev("Planilha", Tipo::Clique, Some("btn-enviar"), None),
            ev("Mail", Tipo::Clique, Some("btn-enviar-mail"), None),
        ]);
        assert_eq!(v1.permissoes.len(), 2);
        let mut lib = Biblioteca::default();
        lib.adicionar(v1);
        let mut v2 = lib.versao(1).unwrap().clone();
        alterar(&mut v2, Campo::Frequencia("Diária".into()));
        lib.adicionar(v2);
        // O acesso ao Mail foi revogado depois da versão 1.
        let atuais = vec!["acessibilidade:Planilha".to_string()];
        let r = restaurar(&lib, 1, &atuais).unwrap();
        assert_eq!(r.permissoes, atuais);
        assert!(!aprovada(&r));
        assert!(restaurar(&lib, 9, &atuais).is_err());
    }

    #[test]
    fn dados_digitados_nao_aparecem_no_rascunho_nem_no_historico() {
        const SEGREDO: &str = "Segredo Sintetico 4242";
        let mut coleta = ColetaDemo::default();
        coleta.iniciar();
        coleta.registrar(
            ev("Planilha", Tipo::Clique, Some("btn-abrir"), None),
            false,
            false,
            false,
        );
        coleta.registrar(
            ev(
                "Planilha",
                Tipo::Digitar,
                Some("campo-senha"),
                Some(SEGREDO),
            ),
            false,
            false,
            false,
        );
        coleta.registrar(
            ev("Planilha", Tipo::Teclar, Some("campo-senha"), Some("Enter")),
            false,
            false,
            false,
        );
        let historico = coleta.historico.join("\n");
        let eventos = coleta.terminar();
        let r = para_rascunho(&Entrada::Demonstracao(eventos), &apps(), true).unwrap();
        assert_eq!(
            r.passos[1].valor,
            ParametroOuLiteral::Parametro("{parametro_1}".into())
        );
        assert_eq!(
            r.passos[2].valor,
            ParametroOuLiteral::Literal("Enter".into())
        );
        let serial = serde_json::to_string(&r).unwrap();
        let debug = format!("{r:?}");
        let sim = format!("{:?}", simular(&r));
        for texto in [&serial, &debug, &sim, &historico] {
            assert!(!texto.contains(SEGREDO), "vazou: {texto}");
        }
        assert!(!historico.is_empty());
    }

    #[test]
    fn rejeitar_simular_ou_alterar_nao_dispara_acoes() {
        // Substituto de teste do executor: só dispara com aprovação da impressão vista.
        // O núcleo não o chama; o teste confere que simular, alterar e descartar não chegam a ele.
        fn disparar_de_teste(r: &Rascunho, vista: &str, disparos: &mut u32) -> bool {
            if aprovada(r) && impressao(r) == vista {
                *disparos += 1;
                true
            } else {
                false
            }
        }
        let r0 = demo(vec![ev("Planilha", Tipo::Clique, Some("btn-enviar"), None)]);
        let vista = impressao(&r0);
        let mut disparos = 0u32;
        let mut r = r0.clone();
        let _ = simular(&r);
        assert_eq!(r, r0);
        alterar(&mut r, Campo::Destinos(vec!["Mail".into()]));
        assert!(!disparar_de_teste(&r, &vista, &mut disparos));
        drop(r);
        assert_eq!(disparos, 0);
        // Só a aprovação explícita da impressão atual, seguida do executor, dispara.
        let mut aprovado = r0.clone();
        aprovar(&mut aprovado, &vista).unwrap();
        assert!(disparar_de_teste(&aprovado, &vista, &mut disparos));
        assert_eq!(disparos, 1);
    }

    #[test]
    fn botao_sem_referencia_nao_clica_por_aproximacao() {
        let sem = Entrada::Demonstracao(vec![ev("Planilha", Tipo::Clique, None, None)]);
        assert_eq!(
            para_rascunho(&sem, &apps(), true),
            Err(Pendencia::FaltaReferenciaSegura("passo 1".into()))
        );
        let por_texto =
            Entrada::Demonstracao(vec![ev("Planilha", Tipo::Clique, Some("Enviar"), None)]);
        assert!(para_rascunho(&por_texto, &apps(), true).is_err());
        let frase = Entrada::Frase("clicar Planilha/Enviar".into());
        assert_eq!(
            para_rascunho(&frase, &apps(), true),
            Err(Pendencia::FaltaReferenciaSegura("passo 1".into()))
        );
        // Trocar o botão de lugar e depois remover a referência: não roda mais.
        let mut r = demo(vec![ev("Planilha", Tipo::Clique, Some("btn-enviar"), None)]);
        alterar(
            &mut r,
            Campo::Alvo {
                passo: 0,
                referencia: String::new(),
            },
        );
        assert_eq!(
            validar(&r),
            Err(Pendencia::FaltaReferenciaSegura("passo 1".into()))
        );
    }

    #[test]
    fn operacao_nao_representavel_aponta_o_passo_faltante() {
        let demo_sem_texto = Entrada::Demonstracao(vec![
            ev("Planilha", Tipo::Clique, Some("btn-abrir"), None),
            ev("Planilha", Tipo::Digitar, Some("campo-nome"), None),
        ]);
        match para_rascunho(&demo_sem_texto, &apps(), true) {
            Err(Pendencia::OperacaoNaoRepresentavel(p)) => assert!(p.contains("passo 2"), "{p}"),
            outro => panic!("{outro:?}"),
        }
        let frase = Entrada::Frase("clicar Planilha/btn-x; arrastar Planilha/item-1".into());
        match para_rascunho(&frase, &apps(), true) {
            Err(Pendencia::OperacaoNaoRepresentavel(p)) => assert!(p.contains("passo 2"), "{p}"),
            outro => panic!("{outro:?}"),
        }
    }

    #[test]
    fn pausa_revogacao_e_privado_interrompem_a_coleta() {
        let mut coleta = ColetaDemo::default();
        assert_eq!(
            coleta.registrar(
                ev("Planilha", Tipo::Clique, Some("btn-a"), None),
                false,
                false,
                false
            ),
            Registro::Ignorado
        );
        coleta.iniciar();
        assert_eq!(
            coleta.registrar(
                ev("Planilha", Tipo::Clique, Some("btn-a"), None),
                false,
                false,
                false
            ),
            Registro::Gravado
        );
        assert_eq!(
            coleta.registrar(
                ev("Planilha", Tipo::Clique, Some("btn-b"), None),
                false,
                true,
                false
            ),
            Registro::Interrompida(Motivo::Pausa)
        );
        assert!(!coleta.ativa && coleta.eventos.is_empty());
        assert!(coleta.terminar().is_empty());

        coleta.iniciar();
        assert_eq!(
            coleta.registrar(
                ev("Mail", Tipo::Clique, Some("btn-c"), None),
                false,
                false,
                true
            ),
            Registro::Interrompida(Motivo::Revogacao)
        );
        assert!(!coleta.ativa && coleta.eventos.is_empty());

        // Em modo privado o evento nem entra na coleta.
        coleta.iniciar();
        assert_eq!(
            coleta.registrar(
                ev("Mail", Tipo::Digitar, Some("campo-x"), Some("x")),
                true,
                false,
                false
            ),
            Registro::Interrompida(Motivo::Privado)
        );
        assert!(!coleta.ativa && coleta.eventos.is_empty());
        assert!(coleta.historico.iter().any(|l| l.contains("modo privado")));
    }

    #[test]
    fn app_nao_autorizado_e_recusado() {
        let banco = Entrada::Demonstracao(vec![ev(
            "Banco Sintetico",
            Tipo::Clique,
            Some("btn-pagar"),
            None,
        )]);
        assert_eq!(
            para_rascunho(&banco, &apps(), true),
            Err(Pendencia::AppNaoAutorizado("Banco Sintetico".into()))
        );
        let frase = Entrada::Frase("clicar BancoSintetico/btn-pagar".into());
        assert_eq!(
            para_rascunho(&frase, &apps(), true),
            Err(Pendencia::AppNaoAutorizado("BancoSintetico".into()))
        );
        let ok = Entrada::Demonstracao(vec![ev("Planilha", Tipo::Clique, Some("btn-a"), None)]);
        assert_eq!(
            para_rascunho(&ok, &apps(), false),
            Err(Pendencia::ColetaInativa)
        );
    }

    #[test]
    fn rotina_semelhante_e_mostrada_antes_de_propor_outra() {
        let mut lib = Biblioteca::default();
        lib.adicionar(demo(vec![ev(
            "Planilha",
            Tipo::Clique,
            Some("btn-enviar"),
            None,
        )]));
        let novo = demo(vec![ev("Planilha", Tipo::Clique, Some("btn-salvar"), None)]);
        assert_eq!(rotina_semelhante(&lib.versoes, &novo), Some(0));
        let outro_destino = demo(vec![ev("Mail", Tipo::Clique, Some("btn-salvar"), None)]);
        assert_eq!(rotina_semelhante(&lib.versoes, &outro_destino), None);
    }

    #[test]
    fn comparar_versoes_mostra_frequencia_permissoes_destinos() {
        let a = demo(vec![ev("Planilha", Tipo::Clique, Some("btn-enviar"), None)]);
        let mut b = a.clone();
        alterar(&mut b, Campo::Frequencia("Toda segunda".into()));
        alterar(
            &mut b,
            Campo::Permissoes(vec![
                "acessibilidade:Planilha".into(),
                "acessibilidade:Mail".into(),
            ]),
        );
        let d = comparar(&a, &b);
        assert!(d.frequencia_mudou);
        assert!(d.permissoes_mudaram);
        assert!(!d.destinos_mudaram);
        assert!(!d.ferramentas_mudaram);
        let mut c = a.clone();
        alterar(&mut c, Campo::Destinos(vec!["Mail".into()]));
        assert!(comparar(&a, &c).destinos_mudaram);
    }

    #[test]
    fn mudou_destino_para_antes_de_agir() {
        let a = demo(vec![ev("Planilha", Tipo::Clique, Some("btn-enviar"), None)]);
        let mut so_freq = a.clone();
        alterar(&mut so_freq, Campo::Frequencia("Diária".into()));
        assert!(!parar_antes_de_agir(&a, &so_freq));
        let mut destino = a.clone();
        alterar(&mut destino, Campo::Destinos(vec!["Mail".into()]));
        assert!(parar_antes_de_agir(&a, &destino));
        let mut permissao = a.clone();
        alterar(&mut permissao, Campo::Permissoes(vec![]));
        assert!(parar_antes_de_agir(&a, &permissao));
        let simulada = simular(&permissao);
        assert_eq!(simulada.sem_permissao, vec!["Planilha".to_string()]);
    }

    #[test]
    fn simular_nao_muda_a_proposta() {
        let r = demo(vec![
            ev("Planilha", Tipo::Clique, Some("btn-enviar"), None),
            ev(
                "Planilha",
                Tipo::Digitar,
                Some("campo-nome"),
                Some("Ana Sintetica"),
            ),
        ]);
        let antes = r.clone();
        let _ = simular(&r);
        let _ = simular(&r);
        assert_eq!(r, antes, "simular é só leitura");
        assert!(!aprovada(&r), "simular não aprova");
    }

    #[test]
    fn simular_carrega_a_versao_do_rascunho() {
        let mut r = demo(vec![ev("Planilha", Tipo::Clique, Some("btn-enviar"), None)]);
        r.versao = 4;
        assert_eq!(simular(&r).versao, 4);
    }

    #[test]
    fn simular_lista_permissoes_e_destinos_e_aponta_o_sem_permissao() {
        let mut r = demo(vec![
            ev("Planilha", Tipo::Clique, Some("btn-enviar"), None),
            ev("Mail", Tipo::Clique, Some("btn-responder"), None),
        ]);
        let sim = simular(&r);
        assert_eq!(sim.destinos, vec!["Planilha", "Mail"]);
        assert_eq!(
            sim.permissoes,
            vec!["acessibilidade:Planilha", "acessibilidade:Mail"]
        );
        assert!(sim.sem_permissao.is_empty());
        assert_eq!(sim.gatilho, GATILHO_DEMO);
        assert_eq!(sim.frequencia, FREQ_SOB_PEDIDO);
        assert_eq!(sim.passos, 2);

        r.permissoes = vec!["acessibilidade:Planilha".into()];
        assert_eq!(simular(&r).sem_permissao, vec!["Mail".to_string()]);
    }

    #[test]
    fn simular_marca_cada_passo_e_o_que_ele_faz() {
        let r = demo(vec![
            ev("Planilha", Tipo::Clique, Some("btn-enviar"), None),
            ev(
                "Planilha",
                Tipo::Digitar,
                Some("campo-nome"),
                Some("Ana Sintetica"),
            ),
            ev("Mail", Tipo::Teclar, Some("corpo"), Some("Enter")),
        ]);
        let sim = simular(&r);
        assert_eq!(sim.passos_simulados.len(), 3);
        let ordens: Vec<usize> = sim.passos_simulados.iter().map(|p| p.ordem).collect();
        assert_eq!(ordens, vec![1, 2, 3]);
        // Sem classe de risco, todo passo pede confirmação a cada vez.
        assert!(sim.passos_simulados.iter().all(|p| p.pede_confirmacao));
        assert_eq!(
            sim.passos_simulados[0].resultado_esperado,
            "Clicar em btn-enviar em Planilha."
        );
        assert_eq!(
            sim.passos_simulados[1].resultado_esperado,
            "Digitar {parametro_1} em campo-nome em Planilha."
        );
        assert_eq!(
            sim.passos_simulados[2].resultado_esperado,
            "Teclar Enter em Mail."
        );
        let serial = serde_json::to_string(&sim).unwrap();
        assert!(!serial.contains("Ana Sintetica"), "vazou: {serial}");
    }

    #[test]
    fn simular_passo_sem_referencia_diz_que_falta() {
        let mut r = demo(vec![ev("Planilha", Tipo::Clique, Some("btn-enviar"), None)]);
        r.passos[0].referencia = String::new();
        let sim = simular(&r);
        assert_eq!(
            sim.passos_simulados[0].resultado_esperado,
            "Clicar em controle sem referência em Planilha."
        );
    }

    #[test]
    fn comparar_acha_passo_destino_e_permissao_em_pt_br() {
        crate::i18n::set_for_test("pt-BR");
        let a = demo(vec![ev("Planilha", Tipo::Clique, Some("btn-enviar"), None)]);
        let b = demo(vec![
            ev("Planilha", Tipo::Clique, Some("btn-salvar"), None),
            ev("Mail", Tipo::Clique, Some("btn-responder"), None),
        ]);
        let d = comparar(&a, &b);
        assert_eq!(d.passos_alterados, vec![1]);
        assert_eq!(d.passos_adicionados, vec![2]);
        assert!(d.passos_removidos.is_empty());
        assert!(d.destinos_mudaram && d.permissoes_mudaram && d.ferramentas_mudaram);
        assert!(!d.frequencia_mudou);
        for linha in [
            "Passo 1 alterado: Clicar em btn-salvar em Planilha.",
            "Passo 2 adicionado: Clicar em btn-responder em Mail.",
            "Destinos incluídos: Mail.",
            "Ferramentas incluídas: Mail:Clique.",
            "Permissões concedidas: acessibilidade:Mail.",
        ] {
            assert!(
                d.linhas.contains(&linha.to_string()),
                "{linha} em {:?}",
                d.linhas
            );
        }
    }

    #[test]
    fn comparar_acha_frequencia_e_passo_retirado() {
        crate::i18n::set_for_test("pt-BR");
        let a = demo(vec![ev("Planilha", Tipo::Clique, Some("btn-enviar"), None)]);
        let mut freq = a.clone();
        alterar(&mut freq, Campo::Frequencia(FREQ_RECORRENTE.into()));
        let d = comparar(&a, &freq);
        assert!(d.frequencia_mudou);
        assert!(d.linhas.contains(&format!(
            "Frequência: de Sob pedido para {FREQ_RECORRENTE}."
        )));
        let dois = demo(vec![
            ev("Planilha", Tipo::Clique, Some("btn-enviar"), None),
            ev("Planilha", Tipo::Clique, Some("btn-x"), None),
        ]);
        let d = comparar(&dois, &a);
        assert_eq!(d.passos_removidos, vec![2]);
        assert!(d
            .linhas
            .contains(&"Passo 2 retirado: Clicar em btn-x em Planilha.".to_string()));
        assert!(comparar(&a, &a.clone()).linhas.is_empty());
    }

    #[test]
    fn comparar_nao_traz_valor_digitado() {
        const SEGREDO: &str = "Segredo Sintetico 4242";
        let com_valor = demo(vec![ev(
            "Planilha",
            Tipo::Digitar,
            Some("campo-senha"),
            Some(SEGREDO),
        )]);
        let outro = demo(vec![ev("Planilha", Tipo::Clique, Some("btn-x"), None)]);
        let d = comparar(&com_valor, &outro);
        assert!(!d.linhas.is_empty());
        let texto = format!("{d:?} {}", serde_json::to_string(&d).unwrap());
        assert!(!texto.contains(SEGREDO), "vazou: {texto}");
    }
}
