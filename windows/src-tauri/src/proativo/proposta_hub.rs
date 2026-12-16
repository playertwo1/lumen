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
    self, Campo, Entrada, ParametroOuLiteral, PassoRascunho, Pendencia, Rascunho, Simulacao,
    FREQ_RECORRENTE, FREQ_SOB_PEDIDO,
};

/// As frequências que o editor oferece: as duas que o núcleo sabe montar.
const FREQUENCIAS: [&str; 2] = [FREQ_SOB_PEDIDO, FREQ_RECORRENTE];

#[derive(Debug, Clone)]
struct Proposta {
    id: String,
    rascunho: Rascunho,
}

/// As propostas vivas no app. Em memória: uma proposta não sobrevive a um reinício.
#[derive(Debug, Clone, Default)]
pub struct Propostas {
    itens: Vec<Proposta>,
    ultimo_id: u32,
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

impl Propostas {
    pub fn listar(&self) -> Vec<FichaProposta> {
        self.itens.iter().map(ficha).collect()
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
        });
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
}
