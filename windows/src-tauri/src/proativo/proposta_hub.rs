// AP05c editor no Hub: a lista de propostas de rotina e os comandos que editam, validam, aprovam e
// recusam uma versão. Guarda só em memória: nada vai ao disco e nada roda. Aprovar marca a versão
// vista no núcleo (`proposta`); a rotina só ganha execução depois, pelo executor, com o clique dele.
//
// Regras:
// - a ficha tem o que o dono revisa (passos, controles, permissões, simulação, erro do validador),
//   nunca um valor digitado: o núcleo só guarda `{parametro_n}`;
// - editar sobe a versão e tira a aprovação; quem edita precisa dizer a versão que está na tela;
// - aprovar exige a versão e a impressão vistas; uma versão divergente falha;
// - os comandos aceitam só a janela do Hub.

use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use super::proposta::{
    self, Biblioteca, Campo, Diferencas, Entrada, ParametroOuLiteral, PassoRascunho, Pendencia,
    Rascunho, Simulacao, FREQ_RECORRENTE, FREQ_SOB_PEDIDO,
};

/// As frequências que o editor oferece: as duas que o núcleo sabe montar.
const FREQUENCIAS: [&str; 2] = [FREQ_SOB_PEDIDO, FREQ_RECORRENTE];

/// Quantas versões uma proposta guarda, a atual contando. Passou disso, sai a mais antiga.
pub const MAX_VERSOES: usize = 20;

/// Uma proposta com o histórico das versões anteriores. Arquivo sem `historico` carrega sem histórico.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Proposta {
    id: String,
    rascunho: Rascunho,
    /// As versões anteriores, da mais antiga para a mais nova (a atual fica em `rascunho`).
    #[serde(default)]
    historico: Vec<Rascunho>,
}

/// As propostas vivas no app. Em memória: uma proposta não sobrevive a um reinício.
#[derive(Debug, Clone, Default)]
pub struct Propostas {
    itens: Vec<Proposta>,
    ultimo_id: u32,
}

/// Guarda a versão atual no histórico antes de mudá-la. Passou de `MAX_VERSOES`, sai a mais antiga.
fn guardar_anterior(item: &mut Proposta) {
    item.historico.push(item.rascunho.clone());
    let sobra = item.historico.len().saturating_sub(MAX_VERSOES - 1);
    item.historico.drain(..sobra);
}

static PROPOSTAS: LazyLock<Mutex<Propostas>> = LazyLock::new(|| Mutex::new(Propostas::default()));

fn trancar() -> MutexGuard<'static, Propostas> {
    PROPOSTAS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Um valor de passo como a ficha o mostra. Só aparece o nome do parâmetro ou a tecla fixa.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "tipo", rename_all = "snake_case")]
pub enum ValorFicha {
    Parametro { nome: String },
    Tecla { nome: String },
    Nenhum,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PassoFicha {
    pub ferramenta: String,
    pub referencia: String,
    pub valor: ValorFicha,
}

/// Uma proposta como o Hub a recebe. `aprovada` e `impressao` dizem qual versão o clique aprova.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FichaProposta {
    pub id: String,
    pub versao: u32,
    pub simulacao: Simulacao,
    pub passos: Vec<PassoFicha>,
    pub parametros: Vec<String>,
    /// As frequências que o editor oferece.
    pub frequencias: Vec<String>,
    pub aprovada: bool,
    pub impressao: String,
    /// O motivo do validador; `None` quando a versão é válida.
    pub erro: Option<String>,
}

fn valor_ficha(v: &ParametroOuLiteral) -> ValorFicha {
    match v {
        ParametroOuLiteral::Parametro(nome) => ValorFicha::Parametro { nome: nome.clone() },
        ParametroOuLiteral::Literal(tecla) => ValorFicha::Tecla {
            nome: tecla.clone(),
        },
        ParametroOuLiteral::Nenhum => ValorFicha::Nenhum,
    }
}

fn passo_ficha(p: &PassoRascunho) -> PassoFicha {
    PassoFicha {
        ferramenta: p.ferramenta.clone(),
        referencia: p.referencia.clone(),
        valor: valor_ficha(&p.valor),
    }
}

fn ficha(p: &Proposta) -> FichaProposta {
    let r = &p.rascunho;
    FichaProposta {
        id: p.id.clone(),
        versao: r.versao,
        simulacao: proposta::simular(r),
        passos: r.passos.iter().map(passo_ficha).collect(),
        parametros: r.parametros.clone(),
        frequencias: FREQUENCIAS.iter().map(|f| (*f).to_string()).collect(),
        aprovada: proposta::aprovada(r),
        impressao: proposta::impressao(r),
        erro: proposta::validar(r).err().map(|e| e.motivo()),
    }
}

/// O que o editor pode mudar. Frequência escolhe entre as opções; alvo troca a referência de um passo.
/// Texto livre não entra: a referência é validada pelo núcleo, que recusa o que não for id estável.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "tipo", rename_all = "snake_case")]
pub enum CampoEdicao {
    Frequencia { valor: String },
    Alvo { passo: usize, referencia: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PedidoEdicao {
    pub id: String,
    /// A versão que estava na tela. Uma versão diferente é recusada.
    pub versao: u32,
    pub campo: CampoEdicao,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PedidoAprovacao {
    pub id: String,
    pub versao: u32,
    /// A impressão que o dono viu na ficha.
    pub impressao: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PedidoVersao {
    pub id: String,
    pub versao: u32,
}

/// Compara a versão antiga `outra` com a atual, que é a versão que a tela mostra (`versao`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PedidoComparar {
    pub id: String,
    pub versao: u32,
    pub outra: u32,
}

/// Restaura a versão `restaurar` como versão nova. `versao` é a atual que a tela mostra.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PedidoRestauracao {
    pub id: String,
    pub versao: u32,
    pub restaurar: u32,
}

/// Uma versão anterior na lista do Hub. Sem valor digitado: só o que o dono revisa.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersaoFicha {
    pub versao: u32,
    pub frequencia: String,
    pub passos: usize,
    pub destinos: Vec<String>,
    pub resultado_esperado: String,
    /// A versão chegou a ser aprovada (a impressão dela bate com a aprovação guardada).
    pub aprovada: bool,
}

fn versao_ficha(r: &Rascunho) -> VersaoFicha {
    VersaoFicha {
        versao: r.versao,
        frequencia: r.frequencia.clone(),
        passos: r.passos.len(),
        destinos: r.destinos.clone(),
        resultado_esperado: r.resultado_esperado.clone(),
        aprovada: proposta::aprovada(r),
    }
}

impl Propostas {
    pub fn listar(&self) -> Vec<FichaProposta> {
        self.itens.iter().map(ficha).collect()
    }

    fn acha_ref(&self, id: &str) -> Result<&Proposta, String> {
        self.itens
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(|| "Esta proposta não existe mais.".to_string())
    }

    /// As versões anteriores, da mais nova para a mais antiga. Só leitura.
    pub fn versoes(&self, pedido: &PedidoVersao) -> Result<Vec<VersaoFicha>, String> {
        let item = self.acha_ref(&pedido.id)?;
        Self::conferir(item, pedido.versao)?;
        Ok(item.historico.iter().rev().map(versao_ficha).collect())
    }

    /// Compara uma versão anterior com a atual. Só leitura.
    pub fn comparar(&self, pedido: &PedidoComparar) -> Result<Diferencas, String> {
        let item = self.acha_ref(&pedido.id)?;
        Self::conferir(item, pedido.versao)?;
        let antiga = if pedido.outra == item.rascunho.versao {
            &item.rascunho
        } else {
            item.historico
                .iter()
                .find(|r| r.versao == pedido.outra)
                .ok_or_else(|| "Esta versão não está mais guardada.".to_string())?
        };
        Ok(proposta::comparar(antiga, &item.rascunho))
    }

    /// Restaura uma versão antiga como versão nova, pendente de aprovação. Nunca reaproveita a aprovação
    /// antiga e revalida as permissões de hoje. Sem captura real ainda, as permissões de hoje são as da
    /// versão vista: quando houver a permissão real de acessibilidade, ela entra aqui.
    pub fn restaurar(&mut self, pedido: &PedidoRestauracao) -> Result<(), String> {
        let item = self.achar(&pedido.id, pedido.versao)?;
        if pedido.restaurar == item.rascunho.versao {
            return Err("Esta já é a versão atual.".into());
        }
        let lib = Biblioteca {
            versoes: item
                .historico
                .iter()
                .chain(std::iter::once(&item.rascunho))
                .cloned()
                .collect(),
        };
        let atuais = item.rascunho.permissoes.clone();
        let nova = proposta::restaurar(&lib, pedido.restaurar, &atuais)?;
        guardar_anterior(item);
        item.rascunho = nova;
        Ok(())
    }

    /// Guarda a entrada como proposta nova, depois de passar pelo validador do núcleo. Devolve o id.
    /// Nenhuma entrada chega aqui ainda: a captura e a frase entram nas fatias AP05c.1 e AP05c.2.
    #[allow(dead_code)]
    pub fn propor(
        &mut self,
        entrada: &Entrada,
        apps_autorizados: &[String],
        coleta_ativa: bool,
    ) -> Result<String, Pendencia> {
        let rascunho = proposta::para_rascunho(entrada, apps_autorizados, coleta_ativa)?;
        self.ultimo_id += 1;
        let id = format!("pr-{}", self.ultimo_id);
        self.itens.push(Proposta {
            id: id.clone(),
            rascunho,
            historico: Vec::new(),
        });
        Ok(id)
    }

    /// Converte uma `rotinas::modelo::Entrada` (vinda de aviso de rotina ou da ferramenta
    /// `propor_rotina`) em rascunho AP05c, sem guardar valores literais de argumentos.
    pub fn adicionar_de_entrada(
        &mut self,
        entrada: &crate::rotinas::modelo::Entrada,
    ) -> Result<String, String> {
        let gatilho = entrada.nome.trim();
        if gatilho.is_empty() {
            return Err("A proposta não tem nome.".into());
        }
        if entrada.passos.is_empty() {
            return Err("A rotina não tem passos.".into());
        }
        let mut passos = Vec::with_capacity(entrada.passos.len());
        let mut ferramentas: Vec<String> = Vec::new();
        let mut destinos: Vec<String> = Vec::new();
        for (i, passo) in entrada.passos.iter().enumerate() {
            let destino = passo.ferramenta.trim();
            if destino.is_empty() {
                return Err(format!("Passo {} sem ferramenta.", i + 1));
            }
            let ferramenta = format!("{destino}:Abrir");
            let referencia = id_estavel_de(destino, i);
            passos.push(PassoRascunho {
                ferramenta: ferramenta.clone(),
                referencia,
                valor: ParametroOuLiteral::Nenhum,
            });
            if !ferramentas.contains(&ferramenta) {
                ferramentas.push(ferramenta);
            }
            if !destinos.contains(&destino.to_string()) {
                destinos.push(destino.to_string());
            }
        }
        let permissoes = destinos
            .iter()
            .map(|d| format!("acessibilidade:{d}"))
            .collect();
        let frequencia = if entrada.horario.is_some() {
            FREQ_RECORRENTE
        } else {
            FREQ_SOB_PEDIDO
        };
        let resultado_esperado = format!(
            "{} passo(s) em {}, nesta ordem.",
            passos.len(),
            destinos.join(", ")
        );
        let rascunho = Rascunho {
            versao: 1,
            gatilho: gatilho.to_string(),
            frequencia: frequencia.into(),
            ferramentas,
            destinos,
            permissoes,
            resultado_esperado,
            passos,
            parametros: Vec::new(),
            aprovada_impressao: None,
        };
        proposta::validar(&rascunho).map_err(|e| e.motivo())?;
        self.itens
            .retain(|p| p.rascunho.gatilho != rascunho.gatilho);
        self.ultimo_id += 1;
        let id = format!("pr-{}", self.ultimo_id);
        self.itens.push(Proposta {
            id: id.clone(),
            rascunho,
            historico: Vec::new(),
        });
        while self.itens.len() > crate::rotinas::MAX_PROPOSTAS {
            self.itens.remove(0);
        }
        Ok(id)
    }

    /// Confere a versão que o Hub mostra. Versão antiga não passa.
    fn conferir(item: &Proposta, versao: u32) -> Result<(), String> {
        if item.rascunho.versao != versao {
            return Err("Esta versão mudou. Atualize a lista e revise de novo.".into());
        }
        Ok(())
    }

    /// Acha a proposta e confere a versão que o Hub mostra. Versão antiga não passa.
    fn achar(&mut self, id: &str, versao: u32) -> Result<&mut Proposta, String> {
        let item = self
            .itens
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| "Esta proposta não existe mais.".to_string())?;
        Self::conferir(item, versao)?;
        Ok(item)
    }

    /// Simula a versão vista. Só leitura: a proposta fica como estava.
    pub fn simular(&self, pedido: &PedidoVersao) -> Result<Simulacao, String> {
        let item = self
            .itens
            .iter()
            .find(|p| p.id == pedido.id)
            .ok_or_else(|| "Esta proposta não existe mais.".to_string())?;
        Self::conferir(item, pedido.versao)?;
        Ok(proposta::simular(&item.rascunho))
    }

    /// Edita um campo permitido. Sobe a versão e tira a aprovação; um rascunho inválido fica guardado
    /// com o erro do validador, para o dono ver e corrigir. Não aprova nem executa nada.
    pub fn editar(&mut self, pedido: &PedidoEdicao) -> Result<(), String> {
        let item = self.achar(&pedido.id, pedido.versao)?;
        let campo = match &pedido.campo {
            CampoEdicao::Frequencia { valor } => {
                if !FREQUENCIAS.contains(&valor.as_str()) {
                    return Err("Essa frequência não está disponível.".into());
                }
                Campo::Frequencia(valor.clone())
            }
            CampoEdicao::Alvo { passo, referencia } => {
                if *passo >= item.rascunho.passos.len() {
                    return Err("Este passo não existe mais.".into());
                }
                Campo::Alvo {
                    passo: *passo,
                    referencia: referencia.trim().to_string(),
                }
            }
        };
        guardar_anterior(item);
        proposta::alterar(&mut item.rascunho, campo);
        item.rascunho.versao += 1;
        Ok(())
    }

    /// Aprova a versão vista. Falha se a versão mudou, se a impressão não bate ou se o validador recusa.
    pub fn aprovar(&mut self, pedido: &PedidoAprovacao) -> Result<(), String> {
        let item = self.achar(&pedido.id, pedido.versao)?;
        proposta::aprovar(&mut item.rascunho, &pedido.impressao)
    }

    /// Tira a proposta da lista. Não executa nada.
    pub fn recusar(&mut self, pedido: &PedidoVersao) -> Result<(), String> {
        self.achar(&pedido.id, pedido.versao)?;
        self.itens.retain(|p| p.id != pedido.id);
        Ok(())
    }
}

/// Gera um id estável (`[a-z0-9][a-z0-9._:-]*`, até 128 bytes) a partir do id da ferramenta.
fn id_estavel_de(ferramenta: &str, indice: usize) -> String {
    let limpo: String = ferramenta
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | ':' | '-')
        })
        .take(128)
        .collect();
    if limpo
        .chars()
        .next()
        .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
    {
        limpo
    } else {
        format!("passo_{}", indice + 1)
    }
}

/// Adiciona uma proposta de rotina ao store AP05c do app (em memória, nunca salva nem executa).
pub(crate) fn propor_de_entrada(
    entrada: &crate::rotinas::modelo::Entrada,
) -> Result<String, String> {
    trancar().adicionar_de_entrada(entrada)
}

#[cfg(test)]
pub(crate) fn listar_no_app() -> Vec<FichaProposta> {
    trancar().listar()
}

#[cfg(test)]
pub(crate) fn limpar_por_prefixo(prefixo: &str) {
    trancar()
        .itens
        .retain(|p| !p.rascunho.gatilho.starts_with(prefixo));
}

/// Fichas de todas as propostas do app, para o Hub. Só leitura.
#[tauri::command]
pub fn proativo_propostas(window: WebviewWindow) -> Result<Vec<FichaProposta>, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(trancar().listar())
}

/// Edita um campo de uma versão vista. Devolve as fichas depois da mudança.
#[tauri::command]
pub fn proativo_proposta_editar(
    window: WebviewWindow,
    pedido: PedidoEdicao,
) -> Result<Vec<FichaProposta>, String> {
    crate::window_guard::only_hub(&window)?;
    let mut propostas = trancar();
    propostas.editar(&pedido)?;
    Ok(propostas.listar())
}

/// Aprova a versão que o dono viu. Devolve as fichas depois da mudança.
#[tauri::command]
pub fn proativo_proposta_aprovar(
    window: WebviewWindow,
    pedido: PedidoAprovacao,
) -> Result<Vec<FichaProposta>, String> {
    crate::window_guard::only_hub(&window)?;
    let mut propostas = trancar();
    propostas.aprovar(&pedido)?;
    Ok(propostas.listar())
}

/// Recusa a versão que o dono viu. Devolve as fichas depois da mudança.
#[tauri::command]
pub fn proativo_proposta_recusar(
    window: WebviewWindow,
    pedido: PedidoVersao,
) -> Result<Vec<FichaProposta>, String> {
    crate::window_guard::only_hub(&window)?;
    let mut propostas = trancar();
    propostas.recusar(&pedido)?;
    Ok(propostas.listar())
}

/// Simula a versão que o dono viu. Leitura: não grava, não aprova e não roda nada.
#[tauri::command]
pub fn proativo_proposta_simular(
    window: WebviewWindow,
    pedido: PedidoVersao,
) -> Result<Simulacao, String> {
    crate::window_guard::only_hub(&window)?;
    trancar().simular(&pedido)
}

/// As versões anteriores de uma proposta, da mais nova para a mais antiga. Só leitura.
#[tauri::command]
pub fn proativo_proposta_versoes(
    window: WebviewWindow,
    pedido: PedidoVersao,
) -> Result<Vec<VersaoFicha>, String> {
    crate::window_guard::only_hub(&window)?;
    trancar().versoes(&pedido)
}

/// As diferenças entre uma versão anterior e a atual. Só leitura.
#[tauri::command]
pub fn proativo_proposta_comparar(
    window: WebviewWindow,
    pedido: PedidoComparar,
) -> Result<Diferencas, String> {
    crate::window_guard::only_hub(&window)?;
    trancar().comparar(&pedido)
}

/// Restaura uma versão antiga como versão nova, pendente de aprovação. Devolve as fichas depois.
#[tauri::command]
pub fn proativo_proposta_restaurar(
    window: WebviewWindow,
    pedido: PedidoRestauracao,
) -> Result<Vec<FichaProposta>, String> {
    crate::window_guard::only_hub(&window)?;
    let mut propostas = trancar();
    propostas.restaurar(&pedido)?;
    Ok(propostas.listar())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proativo::proposta::{EventoAcess, Tipo};
    use serde_json::json;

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

    /// Uma proposta vinda de demonstração sintética com um clique em `btn-enviar`.
    fn com_uma_proposta() -> (Propostas, String) {
        let mut p = Propostas::default();
        let entrada =
            Entrada::Demonstracao(vec![ev("Planilha", Tipo::Clique, Some("btn-enviar"), None)]);
        let id = p.propor(&entrada, &apps(), true).unwrap();
        (p, id)
    }

    fn versao_e_impressao(p: &Propostas, id: &str) -> (u32, String) {
        let f = p.listar().into_iter().find(|f| f.id == id).unwrap();
        (f.versao, f.impressao)
    }

    #[test]
    fn propor_guarda_so_entradas_validas() {
        let (p, id) = com_uma_proposta();
        let fichas = p.listar();
        assert_eq!(fichas.len(), 1);
        assert_eq!(fichas[0].id, id);
        assert_eq!(fichas[0].versao, 1);
        assert_eq!(fichas[0].erro, None);
        assert!(!fichas[0].aprovada);

        let mut vazio = Propostas::default();
        let banco = Entrada::Frase("clicar BancoSintetico/btn-pagar".into());
        assert!(vazio.propor(&banco, &apps(), true).is_err());
        assert!(vazio.listar().is_empty());
    }

    #[test]
    fn editar_invalida_aprovacao_e_sobe_a_versao() {
        let (mut p, id) = com_uma_proposta();
        let (versao, impressao) = versao_e_impressao(&p, &id);
        p.aprovar(&PedidoAprovacao {
            id: id.clone(),
            versao,
            impressao,
        })
        .unwrap();
        assert!(p.listar()[0].aprovada);

        p.editar(&PedidoEdicao {
            id: id.clone(),
            versao,
            campo: CampoEdicao::Frequencia {
                valor: FREQ_RECORRENTE.into(),
            },
        })
        .unwrap();
        let depois = &p.listar()[0];
        assert!(!depois.aprovada);
        assert_eq!(depois.versao, versao + 1);
        assert_eq!(depois.simulacao.frequencia, FREQ_RECORRENTE);
    }

    #[test]
    fn aprovar_versao_divergente_falha() {
        let (mut p, id) = com_uma_proposta();
        let (v1, impressao_v1) = versao_e_impressao(&p, &id);
        p.editar(&PedidoEdicao {
            id: id.clone(),
            versao: v1,
            campo: CampoEdicao::Alvo {
                passo: 0,
                referencia: "btn-cancelar".into(),
            },
        })
        .unwrap();
        // A tela ainda mostra a versão 1: a aprovação dela falha, mesmo com a impressão antiga.
        assert!(p
            .aprovar(&PedidoAprovacao {
                id: id.clone(),
                versao: v1,
                impressao: impressao_v1.clone(),
            })
            .is_err());
        // Versão certa, impressão antiga: também falha.
        let (v2, _) = versao_e_impressao(&p, &id);
        assert!(p
            .aprovar(&PedidoAprovacao {
                id: id.clone(),
                versao: v2,
                impressao: impressao_v1,
            })
            .is_err());
        assert!(!p.listar()[0].aprovada);
        // A versão vista agora aprova.
        let (v2, impressao_v2) = versao_e_impressao(&p, &id);
        p.aprovar(&PedidoAprovacao {
            id: id.clone(),
            versao: v2,
            impressao: impressao_v2,
        })
        .unwrap();
        assert!(p.listar()[0].aprovada);
    }

    #[test]
    fn referencia_removida_mostra_erro_do_validador_e_nao_aprova() {
        let (mut p, id) = com_uma_proposta();
        let (versao, impressao) = versao_e_impressao(&p, &id);
        p.editar(&PedidoEdicao {
            id: id.clone(),
            versao,
            campo: CampoEdicao::Alvo {
                passo: 0,
                referencia: "   ".into(),
            },
        })
        .unwrap();
        let ficha = &p.listar()[0];
        let erro = ficha.erro.clone().expect("o validador tem de recusar");
        assert!(erro.contains("passo 1"), "{erro}");
        assert!(p
            .aprovar(&PedidoAprovacao {
                id,
                versao: ficha.versao,
                impressao,
            })
            .is_err());
    }

    #[test]
    fn edicao_fora_do_permitido_e_recusada() {
        let (mut p, id) = com_uma_proposta();
        let (versao, _) = versao_e_impressao(&p, &id);
        assert!(p
            .editar(&PedidoEdicao {
                id: id.clone(),
                versao,
                campo: CampoEdicao::Frequencia {
                    valor: "Toda hora".into(),
                },
            })
            .is_err());
        assert!(p
            .editar(&PedidoEdicao {
                id: id.clone(),
                versao,
                campo: CampoEdicao::Alvo {
                    passo: 9,
                    referencia: "btn-x".into(),
                },
            })
            .is_err());
        // Nada mudou: a versão continua a mesma.
        assert_eq!(p.listar()[0].versao, versao);
    }

    #[test]
    fn recusar_tira_a_versao_e_exige_a_versao_vista() {
        let (mut p, id) = com_uma_proposta();
        let (versao, _) = versao_e_impressao(&p, &id);
        p.editar(&PedidoEdicao {
            id: id.clone(),
            versao,
            campo: CampoEdicao::Frequencia {
                valor: FREQ_RECORRENTE.into(),
            },
        })
        .unwrap();
        // Recusar com a versão antiga falha e a proposta continua.
        assert!(p
            .recusar(&PedidoVersao {
                id: id.clone(),
                versao,
            })
            .is_err());
        assert_eq!(p.listar().len(), 1);
        p.recusar(&PedidoVersao {
            id: id.clone(),
            versao: versao + 1,
        })
        .unwrap();
        assert!(p.listar().is_empty());
    }

    #[test]
    fn ficha_nao_leva_dado_digitado() {
        const SEGREDO: &str = "Segredo Sintetico 4242";
        let mut p = Propostas::default();
        let entrada = Entrada::Demonstracao(vec![
            ev("Planilha", Tipo::Clique, Some("btn-abrir"), None),
            ev(
                "Planilha",
                Tipo::Digitar,
                Some("campo-senha"),
                Some(SEGREDO),
            ),
        ]);
        p.propor(&entrada, &apps(), true).unwrap();
        let serial = serde_json::to_string(&p.listar()).unwrap();
        assert!(!serial.contains(SEGREDO), "vazou: {serial}");
        assert!(serial.contains("{parametro_1}"));
    }

    #[test]
    fn pedido_do_hub_tem_o_formato_esperado() {
        let edicao: PedidoEdicao = serde_json::from_value(json!({
            "id": "pr-1",
            "versao": 1,
            "campo": { "tipo": "alvo", "passo": 0, "referencia": "btn-x" }
        }))
        .unwrap();
        assert_eq!(
            edicao.campo,
            CampoEdicao::Alvo {
                passo: 0,
                referencia: "btn-x".into()
            }
        );
        let freq: PedidoEdicao = serde_json::from_value(json!({
            "id": "pr-1",
            "versao": 2,
            "campo": { "tipo": "frequencia", "valor": "Sob pedido" }
        }))
        .unwrap();
        assert_eq!(
            freq.campo,
            CampoEdicao::Frequencia {
                valor: "Sob pedido".into()
            }
        );
        let aprova: PedidoAprovacao = serde_json::from_value(json!({
            "id": "pr-1",
            "versao": 2,
            "impressao": "abc"
        }))
        .unwrap();
        assert_eq!(aprova.versao, 2);
    }

    #[test]
    fn simular_so_le_e_confere_a_versao_vista() {
        let (mut p, id) = com_uma_proposta();
        let antes = p.listar();
        let sim = p
            .simular(&PedidoVersao {
                id: id.clone(),
                versao: 1,
            })
            .unwrap();
        assert_eq!(sim.versao, 1);
        assert_eq!(sim.passos_simulados.len(), 1);
        assert!(sim.passos_simulados[0].pede_confirmacao);
        // Não mudou a lista nem aprovou.
        assert_eq!(p.listar(), antes);
        assert!(!p.listar()[0].aprovada);

        // Versão que o Hub não mostra mais: recusada, com a mesma mensagem dos outros comandos.
        let erro = p
            .simular(&PedidoVersao {
                id: id.clone(),
                versao: 7,
            })
            .unwrap_err();
        assert!(erro.contains("Atualize a lista"), "{erro}");

        // Proposta que não existe mais: recusada.
        assert!(p
            .simular(&PedidoVersao {
                id: "pr-99".into(),
                versao: 1,
            })
            .is_err());

        // Depois de editar, a versão antiga não simula; a nova mostra a frequência nova.
        p.editar(&PedidoEdicao {
            id: id.clone(),
            versao: 1,
            campo: CampoEdicao::Frequencia {
                valor: FREQ_RECORRENTE.into(),
            },
        })
        .unwrap();
        assert!(p
            .simular(&PedidoVersao {
                id: id.clone(),
                versao: 1,
            })
            .is_err());
        let nova = p.simular(&PedidoVersao { id, versao: 2 }).unwrap();
        assert_eq!(nova.frequencia, FREQ_RECORRENTE);
    }

    fn editar_frequencia(p: &mut Propostas, id: &str, versao: u32, valor: &str) {
        p.editar(&PedidoEdicao {
            id: id.into(),
            versao,
            campo: CampoEdicao::Frequencia {
                valor: valor.into(),
            },
        })
        .unwrap();
    }

    #[test]
    fn historico_grava_as_anteriores_e_limita_a_vinte_versoes() {
        let (mut p, id) = com_uma_proposta();
        for v in 1..=25u32 {
            let valor = if v % 2 == 0 {
                FREQ_SOB_PEDIDO
            } else {
                FREQ_RECORRENTE
            };
            editar_frequencia(&mut p, &id, v, valor);
        }
        let item = p.itens.iter().find(|i| i.id == id).unwrap();
        assert_eq!(item.rascunho.versao, 26);
        // A atual conta: anteriores + atual nunca passam de 20. Sai a mais antiga.
        assert_eq!(item.historico.len() + 1, MAX_VERSOES);
        assert_eq!(item.historico.first().unwrap().versao, 7);
        assert_eq!(item.historico.last().unwrap().versao, 25);
    }

    #[test]
    fn versoes_listam_as_anteriores_da_mais_nova_e_conferem_a_versao_vista() {
        let (mut p, id) = com_uma_proposta();
        editar_frequencia(&mut p, &id, 1, FREQ_RECORRENTE);
        editar_frequencia(&mut p, &id, 2, FREQ_SOB_PEDIDO);
        let lista = p
            .versoes(&PedidoVersao {
                id: id.clone(),
                versao: 3,
            })
            .unwrap();
        assert_eq!(
            lista.iter().map(|v| v.versao).collect::<Vec<_>>(),
            vec![2, 1]
        );
        assert_eq!(lista[0].frequencia, FREQ_RECORRENTE);
        assert_eq!(lista[1].frequencia, FREQ_SOB_PEDIDO);
        assert!(lista.iter().all(|v| !v.aprovada));
        // Versão que o Hub não mostra mais: recusada.
        assert!(p.versoes(&PedidoVersao { id, versao: 1 }).is_err());
    }

    #[test]
    fn comparar_versao_antiga_com_a_atual_e_recusa_o_que_saiu() {
        let (mut p, id) = com_uma_proposta();
        editar_frequencia(&mut p, &id, 1, FREQ_RECORRENTE);
        let d = p
            .comparar(&PedidoComparar {
                id: id.clone(),
                versao: 2,
                outra: 1,
            })
            .unwrap();
        assert!(d.frequencia_mudou);
        assert!(!d.destinos_mudaram);
        let igual = p
            .comparar(&PedidoComparar {
                id: id.clone(),
                versao: 2,
                outra: 2,
            })
            .unwrap();
        assert!(igual.linhas.is_empty());
        assert!(p
            .comparar(&PedidoComparar {
                id: id.clone(),
                versao: 2,
                outra: 9,
            })
            .is_err());
        assert!(p
            .comparar(&PedidoComparar {
                id,
                versao: 1,
                outra: 1,
            })
            .is_err());
    }

    #[test]
    fn restaurar_cria_versao_nova_sem_aprovacao_e_revalida_permissoes() {
        let mut p = Propostas::default();
        let entrada = Entrada::Demonstracao(vec![
            ev("Planilha", Tipo::Clique, Some("btn-enviar"), None),
            ev("Mail", Tipo::Clique, Some("btn-responder"), None),
        ]);
        let id = p.propor(&entrada, &apps(), true).unwrap();
        editar_frequencia(&mut p, &id, 1, FREQ_RECORRENTE);
        // A permissão do Mail foi tirada depois da versão 1: a versão atual só tem a da Planilha.
        {
            let item = p.itens.iter_mut().find(|i| i.id == id).unwrap();
            proposta::alterar(
                &mut item.rascunho,
                Campo::Permissoes(vec!["acessibilidade:Planilha".into()]),
            );
        }
        let (versao, impressao) = versao_e_impressao(&p, &id);
        assert_eq!(versao, 2);
        p.aprovar(&PedidoAprovacao {
            id: id.clone(),
            versao,
            impressao,
        })
        .unwrap();
        assert!(p.listar()[0].aprovada);

        p.restaurar(&PedidoRestauracao {
            id: id.clone(),
            versao: 2,
            restaurar: 1,
        })
        .unwrap();
        let ficha = &p.listar()[0];
        assert_eq!(ficha.versao, 3);
        assert!(!ficha.aprovada, "restaurar não reaproveita a aprovação");
        assert_eq!(ficha.simulacao.frequencia, FREQ_SOB_PEDIDO);
        assert_eq!(
            ficha.simulacao.permissoes,
            vec!["acessibilidade:Planilha".to_string()],
            "a permissão do Mail não volta"
        );
        assert_eq!(ficha.simulacao.sem_permissao, vec!["Mail".to_string()]);
        assert_eq!(
            p.versoes(&PedidoVersao {
                id: id.clone(),
                versao: 3,
            })
            .unwrap()
            .len(),
            2
        );
        // A versão atual não se restaura sobre ela mesma, e versão fora do histórico é recusada.
        assert!(p
            .restaurar(&PedidoRestauracao {
                id: id.clone(),
                versao: 3,
                restaurar: 3,
            })
            .is_err());
        assert!(p
            .restaurar(&PedidoRestauracao {
                id,
                versao: 3,
                restaurar: 9,
            })
            .is_err());
    }

    #[test]
    fn arquivo_sem_historico_carrega_sem_versoes_anteriores() {
        let (p, id) = com_uma_proposta();
        let mut antigo = serde_json::to_value(&p.itens[0]).unwrap();
        antigo.as_object_mut().unwrap().remove("historico");
        let carregada: Proposta = serde_json::from_value(antigo).unwrap();
        assert!(carregada.historico.is_empty());
        assert_eq!(carregada.id, id);
        assert_eq!(carregada.rascunho.versao, 1);
    }

    #[test]
    fn adicionar_de_entrada_cria_ficha_valida_simulavel_e_sem_argumento_literal() {
        let mut p = Propostas::default();
        let entrada = crate::rotinas::modelo::Entrada {
            id: None,
            nome: "Resposta semanal: Ana".into(),
            passos: vec![crate::rotinas::modelo::Passo {
                ferramenta: "whatsapp_rascunho".into(),
                argumentos: serde_json::json!({
                    "chat_id": "segredo-chat",
                    "msg_id": "segredo-msg"
                }),
            }],
            horario: Some(crate::rotinas::modelo::Horario {
                hora: 9,
                minuto: 0,
                ate: None,
                dias: vec![0],
                em: None,
            }),
            vigia: None,
        };
        let id = p.adicionar_de_entrada(&entrada).unwrap();
        assert!(id.starts_with("pr-"));
        let fichas = p.listar();
        assert_eq!(fichas.len(), 1);
        let f = &fichas[0];
        assert_eq!(f.erro, None);
        assert!(!f.aprovada);
        assert_eq!(f.simulacao.gatilho, "Resposta semanal: Ana");
        assert_eq!(f.simulacao.frequencia, FREQ_RECORRENTE);
        assert!(f.simulacao.sem_permissao.is_empty());
        let json = serde_json::to_string(f).unwrap();
        assert!(!json.contains("segredo-chat"));
        assert!(!json.contains("segredo-msg"));
        // Pode aprovar a versão vista.
        p.aprovar(&PedidoAprovacao {
            id: id.clone(),
            versao: f.versao,
            impressao: f.impressao.clone(),
        })
        .unwrap();
        assert!(p.listar()[0].aprovada);
    }
}
