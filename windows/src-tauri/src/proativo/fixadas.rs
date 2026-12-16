// AP05d · Conta fixada por agente (ou automático).
//
// A preferência do dono: para cada agente (a chave do provedor, `claude`, `codex`, `antigravity`,
// `grok`), a conta que ele quer usar, ou nenhuma (automático). Guarda só o nome do agente e o id
// opaco da conta; nunca token, texto de conversa ou caminho. O núcleo (`escolha.rs`) recebe a conta
// fixada como entrada e não troca de conta quando ela está fixada.
//
// Persistência no mesmo padrão de `silencio.rs`: JSON na pasta do pró-ativo (`estado::dir()`), gravado
// por `tasks::store::write_atomic`. Arquivo ausente, corrompido ou de formato errado vira automático
// (nenhuma conta fixada). Falha de gravação não muda o estado em memória e não derruba o app.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, PoisonError};

use serde::{Deserialize, Serialize};

const ARQUIVO_FIXADAS: &str = "escolha.json";

/// Formato do arquivo. Campo ausente vira o padrão, então um arquivo sem `fixadas` carrega como automático.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ArquivoFixadas {
    fixadas: BTreeMap<String, String>,
}

/// Contas fixadas, por agente. Ausente = automático.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Fixadas {
    por_agente: BTreeMap<String, String>,
}

impl Fixadas {
    /// A conta fixada do agente, se houver.
    pub fn conta_de(&self, agente: &str) -> Option<&str> {
        self.por_agente.get(agente).map(String::as_str)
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
}

/// Pasta da preferência: a mesma do resto do pró-ativo.
pub fn dir() -> PathBuf {
    super::estado::dir()
}

/// Grava por um temporário e uma troca. Só o que `ArquivoFixadas` declara vai ao arquivo.
pub fn salvar_em(dir: &Path, fixadas: &Fixadas) -> bool {
    let arquivo = ArquivoFixadas {
        fixadas: fixadas.por_agente.clone(),
    };
    serde_json::to_vec(&arquivo)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join(ARQUIVO_FIXADAS), &bytes))
        .is_ok()
}

/// Lê a preferência. Arquivo ausente, ilegível ou de formato errado vira automático. Entradas com
/// agente ou conta vazios são descartadas, para uma linha torta não fixar nada por engano.
pub fn carregar_de(dir: &Path) -> Fixadas {
    let lido: ArquivoFixadas = std::fs::read(dir.join(ARQUIVO_FIXADAS))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    Fixadas {
        por_agente: lido
            .fixadas
            .into_iter()
            .filter(|(agente, conta)| !agente.trim().is_empty() && !conta.trim().is_empty())
            .collect(),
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
        crate::log::line("proativo: não foi possível gravar a conta fixada");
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
    fn arquivo_ausente_ou_corrompido_vira_automatico() {
        let ausente = pasta_de_teste("ausente");
        assert_eq!(carregar_de(&ausente), Fixadas::default());

        let corrompido = pasta_de_teste("corrompido");
        std::fs::write(corrompido.join(ARQUIVO_FIXADAS), b"{ isto nao e json").unwrap();
        assert_eq!(carregar_de(&corrompido), Fixadas::default());

        // Formato errado (tipo trocado) também cai no automático, nunca numa conta inventada.
        let errado = pasta_de_teste("formato");
        std::fs::write(errado.join(ARQUIVO_FIXADAS), br#"{"fixadas": ["conta-a"]}"#).unwrap();
        assert_eq!(carregar_de(&errado), Fixadas::default());
    }

    #[test]
    fn entrada_vazia_no_arquivo_nao_fixa_nada() {
        let dir = pasta_de_teste("vazia");
        std::fs::write(
            dir.join(ARQUIVO_FIXADAS),
            br#"{"fixadas": {"claude": "  ", "codex": "conta-b"}}"#,
        )
        .unwrap();
        let lida = carregar_de(&dir);
        assert_eq!(lida.conta_de("claude"), None);
        assert_eq!(lida.conta_de("codex"), Some("conta-b"));
    }

    #[test]
    fn com_nao_muda_o_original() {
        let original = Fixadas::default();
        let nova = original.com("grok", Some("conta-c"));
        assert_eq!(original.conta_de("grok"), None);
        assert_eq!(nova.conta_de("grok"), Some("conta-c"));
    }
}
