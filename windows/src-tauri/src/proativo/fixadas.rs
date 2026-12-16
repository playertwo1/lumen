// AP05d · Preferências de escolha: a conta fixada por agente (ou automático) e o que o dono autorizou
// em cada conta.
//
// Para cada agente (a chave do provedor, `claude`, `codex`, `antigravity`, `grok`), a conta que ele quer
// usar, ou nenhuma (automático). Para cada conta, o que o dono configurou: se ela entra no pró-ativo, quais
// capacidades pode atender e se pode receber conteúdo privado. Padrão: nada fixado e nada autorizado, sem
// contexto pessoal. Guarda só nomes de agente, ids opacos das contas e capacidades conhecidas; nunca token,
// texto de conversa ou caminho. O núcleo (`escolha.rs`) recebe a configuração no lugar dos padrões fixos do
// adaptador (`cotas_escolha.rs`).
//
// Persistência num único arquivo (`escolha.json`) na pasta do pró-ativo (`estado::dir()`), gravado por
// `tasks::store::write_atomic`, no padrão de `silencio.rs`. Arquivo ausente, corrompido ou de formato errado
// vira o padrão inteiro (nada fixado, nada autorizado). Conta que sumiu da leitura não é apagada: a
// configuração fica no arquivo e a tela a marca. Falha de gravação não muda o estado em memória e não derruba
// o app.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use super::escolha::CAPACIDADES_CONHECIDAS;

const ARQUIVO_FIXADAS: &str = "escolha.json";

/// O que o dono autorizou para uma conta. O padrão (tudo vazio e falso) não autoriza nada.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ConfigConta {
    /// O agente da conta (a chave do roteador). A conta só conta para esse agente.
    pub agente: String,
    /// `true` quando o dono autoriza a conta no pró-ativo.
    pub autorizada: bool,
    /// Capacidades que a conta pode atender. Só as que o núcleo conhece.
    pub capacidades: Vec<String>,
    /// `true` quando a conta pode receber conteúdo privado (contexto pessoal).
    pub contexto_pessoal: bool,
}

/// Formato do arquivo. Campo ausente vira o padrão: um arquivo antigo, só com as fixadas, carrega sem nenhuma
/// conta autorizada.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ArquivoFixadas {
    fixadas: BTreeMap<String, String>,
    contas: BTreeMap<String, ConfigConta>,
}

/// Preferências de escolha. Conta fixada ausente = automático; conta sem configuração = nada autorizado.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Fixadas {
    por_agente: BTreeMap<String, String>,
    por_conta: BTreeMap<String, ConfigConta>,
}

impl Fixadas {
    /// A conta fixada do agente, se houver.
    pub fn conta_de(&self, agente: &str) -> Option<&str> {
        self.por_agente.get(agente).map(String::as_str)
    }

    /// A configuração que o dono deu à conta, se houver.
    pub fn config_de(&self, conta: &str) -> Option<&ConfigConta> {
        self.por_conta.get(conta)
    }

    /// Configurações guardadas do agente, inclusive de contas que sumiram da leitura.
    pub fn configuradas_do(&self, agente: &str) -> Vec<(&str, &ConfigConta)> {
        self.por_conta
            .iter()
            .filter(|(_, c)| c.agente == agente)
            .map(|(id, c)| (id.as_str(), c))
            .collect()
    }

    /// Cópia com o agente fixado na conta dada, ou em automático (`None`). Não muda o original.
    pub fn com(&self, agente: &str, conta: Option<&str>) -> Fixadas {
        let mut novo = self.clone();
        match conta {
            Some(c) => {
                novo.por_agente.insert(agente.to_string(), c.to_string());
            }
            None => {
                novo.por_agente.remove(agente);
            }
        }
        novo
    }

    /// Cópia com a configuração da conta trocada. Não muda o original.
    pub fn com_config(&self, conta: &str, config: ConfigConta) -> Fixadas {
        let mut novo = self.clone();
        novo.por_conta.insert(conta.to_string(), config);
        novo
    }
}

/// Pasta da preferência: a mesma do resto do pró-ativo.
pub fn dir() -> PathBuf {
    super::estado::dir()
}

/// Grava por um temporário e uma troca. Só o que `ArquivoFixadas` declara vai ao arquivo.
pub fn salvar_em(dir: &Path, fixadas: &Fixadas) -> bool {
    let arquivo = ArquivoFixadas {
        fixadas: fixadas.por_agente.clone(),
        contas: fixadas.por_conta.clone(),
    };
    serde_json::to_vec(&arquivo)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join(ARQUIVO_FIXADAS), &bytes))
        .is_ok()
}

/// Lê a preferência. Arquivo ausente, ilegível ou de formato errado vira o padrão (nada fixado, nada
/// autorizado). Entradas com nome ou id vazios são descartadas, e capacidade que o núcleo não conhece também:
/// uma linha torta nunca autoriza nada por engano.
pub fn carregar_de(dir: &Path) -> Fixadas {
    let lido: ArquivoFixadas = std::fs::read(dir.join(ARQUIVO_FIXADAS))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let por_conta = lido
        .contas
        .into_iter()
        .filter(|(conta, c)| !conta.trim().is_empty() && !c.agente.trim().is_empty())
        .map(|(conta, mut c)| {
            c.capacidades
                .retain(|k| CAPACIDADES_CONHECIDAS.contains(&k.as_str()));
            c.capacidades.sort();
            c.capacidades.dedup();
            (conta, c)
        })
        .collect();
    Fixadas {
        por_agente: lido
            .fixadas
            .into_iter()
            .filter(|(agente, conta)| !agente.trim().is_empty() && !conta.trim().is_empty())
            .collect(),
        por_conta,
    }
}

/// A preferência viva no app. Carregada do disco na primeira leitura (preguiçosa, sem timer).
static FIXADAS: LazyLock<Mutex<Fixadas>> = LazyLock::new(|| Mutex::new(carregar_de(&dir())));

/// Cópia da preferência atual, para a tela e para o núcleo.
pub fn fixadas_no_app() -> Fixadas {
    FIXADAS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

/// Troca a preferência com a trava segura: `f` vê o estado atual e devolve o novo. O novo só entra
/// em memória depois que o disco aceita. Falha de gravação vira erro sem conteúdo no log.
pub fn alterar_no_app<F>(f: F) -> Result<Fixadas, String>
where
    F: FnOnce(&Fixadas) -> Result<Fixadas, String>,
{
    let mut atual = FIXADAS.lock().unwrap_or_else(PoisonError::into_inner);
    let nova = f(&atual)?;
    if !salvar_em(&dir(), &nova) {
        crate::log::line("proativo: não foi possível gravar a escolha de contas");
        return Err("Não foi possível gravar a escolha de conta agora. Tente de novo.".into());
    }
    *atual = nova.clone();
    Ok(nova)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pasta_de_teste(nome: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lumen-fixadas-{nome}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn com_claude_fixada() -> Fixadas {
        Fixadas::default().com("claude", Some("conta-a"))
    }

    fn texto_autorizada(agente: &str) -> ConfigConta {
        ConfigConta {
            agente: agente.to_string(),
            autorizada: true,
            capacidades: vec!["texto".to_string()],
            contexto_pessoal: false,
        }
    }

    #[test]
    fn persistencia_ida_e_volta_preserva_a_fixada_e_o_automatico() {
        let dir = pasta_de_teste("ida-volta");
        let fixadas = com_claude_fixada().com("codex", Some("conta-b"));
        assert!(salvar_em(&dir, &fixadas));
        let lida = carregar_de(&dir);
        assert_eq!(lida, fixadas);
        assert_eq!(lida.conta_de("claude"), Some("conta-a"));
        // Voltar a automático apaga a entrada e a volta também sobrevive ao disco.
        let automatico = lida.com("claude", None);
        assert!(salvar_em(&dir, &automatico));
        let relida = carregar_de(&dir);
        assert_eq!(relida.conta_de("claude"), None);
        assert_eq!(relida.conta_de("codex"), Some("conta-b"));
    }

    #[test]
    fn configuracao_da_conta_sobrevive_ao_disco_e_nao_some_se_a_conta_sumir() {
        let dir = pasta_de_teste("config-ida-volta");
        let fixadas = Fixadas::default().com_config("conta-a", texto_autorizada("claude"));
        assert!(salvar_em(&dir, &fixadas));
        let lida = carregar_de(&dir);
        assert_eq!(lida.config_de("conta-a"), Some(&texto_autorizada("claude")));
        // A conta pode sumir da leitura: a configuração fica no arquivo, sem ser apagada.
        assert!(salvar_em(&dir, &lida));
        assert!(carregar_de(&dir).config_de("conta-a").is_some());
        assert_eq!(lida.configuradas_do("claude").len(), 1);
        assert!(lida.configuradas_do("codex").is_empty());
    }

    #[test]
    fn arquivo_ausente_ou_corrompido_vira_o_padrao_sem_nada_autorizado() {
        let ausente = pasta_de_teste("ausente");
        assert_eq!(carregar_de(&ausente), Fixadas::default());

        let corrompido = pasta_de_teste("corrompido");
        std::fs::write(corrompido.join(ARQUIVO_FIXADAS), b"{ isto nao e json").unwrap();
        assert_eq!(carregar_de(&corrompido), Fixadas::default());
        assert!(carregar_de(&corrompido).config_de("conta-a").is_none());

        // Formato errado (tipo trocado) também cai no padrão, nunca numa conta inventada.
        let errado = pasta_de_teste("formato");
        std::fs::write(errado.join(ARQUIVO_FIXADAS), br#"{"fixadas": ["conta-a"]}"#).unwrap();
        assert_eq!(carregar_de(&errado), Fixadas::default());

        // Seção de contas com tipo errado: o arquivo inteiro cai no padrão, então nada fica autorizado.
        let contas_erradas = pasta_de_teste("contas-erradas");
        std::fs::write(
            contas_erradas.join(ARQUIVO_FIXADAS),
            br#"{"fixadas": {"claude": "conta-a"}, "contas": {"conta-a": "sim"}}"#,
        )
        .unwrap();
        let lida = carregar_de(&contas_erradas);
        assert!(lida.config_de("conta-a").is_none());
        assert_eq!(lida.conta_de("claude"), None);
    }

    #[test]
    fn arquivo_antigo_so_com_fixadas_carrega_sem_nada_autorizado() {
        let antigo = pasta_de_teste("antigo");
        std::fs::write(
            antigo.join(ARQUIVO_FIXADAS),
            br#"{"fixadas": {"claude": "conta-a"}}"#,
        )
        .unwrap();
        let lida = carregar_de(&antigo);
        assert_eq!(lida.conta_de("claude"), Some("conta-a"));
        assert!(lida.configuradas_do("claude").is_empty());
        assert!(lida.config_de("conta-a").is_none());
    }

    #[test]
    fn capacidade_desconhecida_e_entrada_vazia_nao_autorizam_nada() {
        let dir = pasta_de_teste("vazia");
        std::fs::write(
            dir.join(ARQUIVO_FIXADAS),
            br#"{"fixadas": {"claude": "  ", "codex": "conta-b"},
                 "contas": {"conta-a": {"agente": "claude", "autorizada": true, "capacidades": ["texto", "invento"]},
                            "  ": {"agente": "claude", "autorizada": true, "capacidades": ["texto"]},
                            "conta-c": {"agente": " ", "autorizada": true, "capacidades": ["texto"]}}}"#,
        )
        .unwrap();
        let lida = carregar_de(&dir);
        assert_eq!(lida.conta_de("claude"), None);
        assert_eq!(lida.conta_de("codex"), Some("conta-b"));
        // Só `texto` passa; a capacidade inventada sai.
        let a = lida.config_de("conta-a").unwrap();
        assert_eq!(a.capacidades, vec!["texto".to_string()]);
        assert!(lida.config_de("  ").is_none());
        assert!(lida.config_de("conta-c").is_none());
    }

    #[test]
    fn com_nao_muda_o_original() {
        let original = Fixadas::default();
        let nova = original.com("grok", Some("conta-c"));
        assert_eq!(original.conta_de("grok"), None);
        assert_eq!(nova.conta_de("grok"), Some("conta-c"));
        let config = original.com_config("conta-c", texto_autorizada("grok"));
        assert!(original.config_de("conta-c").is_none());
        assert!(config.config_de("conta-c").is_some());
    }
}
