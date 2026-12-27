// AP05b.4: permissões por canal e ação. Diz quais canais podem aprovar e quais podem recusar um aviso
// de aprovação de missão. Ficam em `permissoes.json`, por gravação atômica (o mesmo padrão de
// `silencio.json`). Arquivo ausente ou inválido vira o padrão seguro, nunca "tudo liberado":
// só a ilha e o Hub aprovam e recusam; Windows e chat próprio só recusam (o restante abre o PC);
// voz e Segunda Mente não aprovam nem recusam. Só o Hub muda a tabela (`proativo_permitir_canal`);
// a ilha e o Hub leem (`proativo_permissoes`). Não guarda texto, só flags por canal e ação.

use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use super::canais::{Canal, Permissoes};
use super::estado;
use crate::i18n::t;
use crate::tasks::store::write_atomic;

const ARQUIVO_PERMISSOES: &str = "permissoes.json";
const VERSAO: u32 = 1;

/// Ação de um canal sobre um aviso de aprovação de missão.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Acao {
    Aprovar,
    Recusar,
}

impl Acao {
    fn de_nome(nome: &str) -> Option<Self> {
        match nome {
            "aprovar" => Some(Self::Aprovar),
            "recusar" => Some(Self::Recusar),
            _ => None,
        }
    }
}

/// Ações de um canal. Quem aprova também recusa: `aprovar` sem `recusar` é inválido.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Acoes {
    pub aprovar: bool,
    pub recusar: bool,
}

/// A tabela inteira, como vai ao disco. Todo campo é obrigatório: arquivo incompleto é inválido.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Tabela {
    pub versao: u32,
    pub ilha: Acoes,
    pub hub: Acoes,
    pub windows: Acoes,
    pub chat_proprio: Acoes,
}

/// Padrão seguro: vale quando o arquivo está ausente ou é inválido.
pub const PADRAO: Tabela = Tabela {
    versao: VERSAO,
    ilha: Acoes {
        aprovar: true,
        recusar: true,
    },
    hub: Acoes {
        aprovar: true,
        recusar: true,
    },
    windows: Acoes {
        aprovar: false,
        recusar: true,
    },
    chat_proprio: Acoes {
        aprovar: false,
        recusar: true,
    },
};

/// Canais com linha na tabela, com o nome que a ilha e o Hub usam. Voz e Segunda Mente ficam de fora.
const CANAIS: [(&str, Canal); 4] = [
    ("ilha", Canal::Ilha),
    ("hub", Canal::Hub),
    ("windows", Canal::Windows),
    ("chatProprio", Canal::WhatsAppProprio),
];

/// Só a ilha e o Hub aprovam. Nenhum outro canal aprova, mesmo que a tabela diga o contrário.
fn pode_aprovar(canal: Canal) -> bool {
    matches!(canal, Canal::Ilha | Canal::Hub)
}

fn canal_de_nome(nome: &str) -> Option<Canal> {
    CANAIS
        .iter()
        .find(|(n, _)| *n == nome)
        .map(|(_, canal)| *canal)
}

/// Linha de um canal como a ilha e o Hub a recebem. Não leva texto.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissaoCanal {
    pub canal: &'static str,
    pub aprovar: bool,
    pub recusar: bool,
    pub pode_aprovar: bool,
}

impl Tabela {
    fn acoes(&self, canal: Canal) -> Option<Acoes> {
        match canal {
            Canal::Ilha => Some(self.ilha),
            Canal::Hub => Some(self.hub),
            Canal::Windows => Some(self.windows),
            Canal::WhatsAppProprio => Some(self.chat_proprio),
            #[cfg(test)]
            Canal::Voz | Canal::SegundaMente => None,
        }
    }

    fn acoes_mut(&mut self, canal: Canal) -> Option<&mut Acoes> {
        match canal {
            Canal::Ilha => Some(&mut self.ilha),
            Canal::Hub => Some(&mut self.hub),
            Canal::Windows => Some(&mut self.windows),
            Canal::WhatsAppProprio => Some(&mut self.chat_proprio),
            #[cfg(test)]
            Canal::Voz | Canal::SegundaMente => None,
        }
    }

    /// Válida quando a versão é conhecida e nenhum canal aprova sem poder aprovar ou sem poder recusar.
    fn valida(&self) -> bool {
        self.versao == VERSAO
            && CANAIS.iter().all(|(_, canal)| {
                self.acoes(*canal)
                    .is_some_and(|a| !a.aprovar || (pode_aprovar(*canal) && a.recusar))
            })
    }

    /// As permissões do núcleo. Voz e Segunda Mente nunca entram: não há resposta por eles.
    pub fn permissoes(&self) -> Permissoes {
        let mut autorizados = Vec::new();
        let mut aprovam = Vec::new();
        for (_, canal) in CANAIS {
            if let Some(a) = self.acoes(canal) {
                if a.recusar || a.aprovar {
                    autorizados.push(canal);
                }
                if a.aprovar {
                    aprovam.push(canal);
                }
            }
        }
        Permissoes {
            canais_autorizados: autorizados,
            aprovacao_habilitada: aprovam,
            voz_autorizada: false,
        }
    }

    /// Liga ou desliga uma ação. Aprovar só liga em ilha e Hub, e ligar aprovar liga recusar.
    /// Desligar recusar desliga aprovar. Canal fora da tabela é recusado.
    pub fn permitir(&mut self, canal: Canal, acao: Acao, ativo: bool) -> Result<(), String> {
        if acao == Acao::Aprovar && ativo && !pode_aprovar(canal) {
            return Err(t("Only the island and the Hub can approve."));
        }
        let Some(acoes) = self.acoes_mut(canal) else {
            return Err(t("Unknown channel for permission."));
        };
        match acao {
            Acao::Aprovar => {
                acoes.aprovar = ativo;
                acoes.recusar |= ativo;
            }
            Acao::Recusar => {
                acoes.recusar = ativo;
                acoes.aprovar &= ativo;
            }
        }
        Ok(())
    }

    pub fn visao(&self) -> Vec<PermissaoCanal> {
        CANAIS
            .iter()
            .filter_map(|&(nome, canal)| {
                let a = self.acoes(canal)?;
                Some(PermissaoCanal {
                    canal: nome,
                    aprovar: a.aprovar,
                    recusar: a.recusar,
                    pode_aprovar: pode_aprovar(canal),
                })
            })
            .collect()
    }
}

/// Lê a tabela. Arquivo ausente, ilegível, de outra versão ou com campo a mais ou a menos vira o padrão.
pub fn carregar_de(dir: &Path) -> Tabela {
    std::fs::read(dir.join(ARQUIVO_PERMISSOES))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Tabela>(&bytes).ok())
        .filter(Tabela::valida)
        .unwrap_or(PADRAO)
}

/// Grava por um temporário e uma troca. Falha devolve `false` e o arquivo anterior fica intacto.
pub fn salvar_em(dir: &Path, tabela: &Tabela) -> bool {
    serde_json::to_vec(tabela)
        .map_err(|e| e.to_string())
        .and_then(|bytes| write_atomic(&dir.join(ARQUIVO_PERMISSOES), &bytes))
        .is_ok()
}

fn dir() -> PathBuf {
    estado::dir()
}

/// Tabela viva. Trava folha: nunca se toma outra trava com ela segura.
static PERMISSOES: LazyLock<Mutex<Tabela>> = LazyLock::new(|| Mutex::new(carregar_de(&dir())));

fn trancar() -> MutexGuard<'static, Tabela> {
    PERMISSOES.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Permissões que valem agora para responder a um aviso de missão.
pub(crate) fn permissoes_atuais() -> Permissoes {
    trancar().permissoes()
}

/// Tabela de permissões por canal. Leitura para a ilha e o Hub.
#[tauri::command]
pub fn proativo_permissoes(window: WebviewWindow) -> Result<Vec<PermissaoCanal>, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    Ok(trancar().visao())
}

/// Liga ou desliga uma ação de um canal. Só o Hub. Grava antes de trocar a tabela viva: se a gravação
/// falhar, nada muda. Devolve a tabela depois da mudança.
#[tauri::command]
pub fn proativo_permitir_canal(
    window: WebviewWindow,
    canal: String,
    acao: String,
    ativo: bool,
) -> Result<Vec<PermissaoCanal>, String> {
    crate::window_guard::only_hub(&window)?;
    let canal = canal_de_nome(canal.trim()).ok_or_else(|| t("Unknown channel for permission."))?;
    let acao = Acao::de_nome(acao.trim()).ok_or_else(|| t("Unknown action for permission."))?;
    let mut atual = trancar();
    let mut nova = *atual;
    nova.permitir(canal, acao, ativo)?;
    if !salvar_em(&dir(), &nova) {
        return Err(t("Could not save the permission."));
    }
    *atual = nova;
    Ok(atual.visao())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pasta(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("lumen-permissoes-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn padroes_seguros_aprovam_so_ilha_e_hub() {
        let p = PADRAO.permissoes();
        assert_eq!(p.aprovacao_habilitada, vec![Canal::Ilha, Canal::Hub]);
        assert_eq!(
            p.canais_autorizados,
            vec![
                Canal::Ilha,
                Canal::Hub,
                Canal::Windows,
                Canal::WhatsAppProprio
            ]
        );
        assert!(!p.voz_autorizada);
    }

    #[test]
    fn arquivo_ausente_vira_padrao() {
        assert_eq!(carregar_de(&pasta("ausente")), PADRAO);
    }

    #[test]
    fn arquivo_invalido_vira_padrao() {
        let dir = pasta("invalido");
        let caminho = dir.join(ARQUIVO_PERMISSOES);
        // Ilegível.
        std::fs::write(&caminho, b"nao e json").unwrap();
        assert_eq!(carregar_de(&dir), PADRAO);
        // Campo a menos.
        std::fs::write(
            &caminho,
            br#"{"versao":1,"ilha":{"aprovar":true,"recusar":true}}"#,
        )
        .unwrap();
        assert_eq!(carregar_de(&dir), PADRAO);
        // Campo a mais.
        let mut extra = serde_json::to_value(PADRAO).unwrap();
        extra["surpresa"] = serde_json::json!(true);
        std::fs::write(&caminho, serde_json::to_vec(&extra).unwrap()).unwrap();
        assert_eq!(carregar_de(&dir), PADRAO);
        // Outra versão.
        let mut outra = PADRAO;
        outra.versao = 99;
        assert!(salvar_em(&dir, &outra));
        assert_eq!(carregar_de(&dir), PADRAO);
        // Canal externo com aprovação gravada à mão.
        let mut externo = PADRAO;
        externo.windows.aprovar = true;
        assert!(salvar_em(&dir, &externo));
        assert_eq!(carregar_de(&dir), PADRAO);
        let mut sem_recusa = PADRAO;
        sem_recusa.ilha.recusar = false;
        assert!(salvar_em(&dir, &sem_recusa));
        assert_eq!(carregar_de(&dir), PADRAO);
    }

    #[test]
    fn canal_externo_nunca_aprova() {
        let mut t = PADRAO;
        for canal in [
            Canal::WhatsAppProprio,
            Canal::Windows,
            Canal::Voz,
            Canal::SegundaMente,
        ] {
            assert!(t.permitir(canal, Acao::Aprovar, true).is_err());
        }
        // Nada mudou, e voz ou Segunda Mente nem entram nas permissões.
        assert_eq!(t, PADRAO);
        let p = t.permissoes();
        assert!(!p.canais_autorizados.contains(&Canal::Voz));
        assert!(!p.canais_autorizados.contains(&Canal::SegundaMente));
        assert!(!p.aprovacao_habilitada.contains(&Canal::Windows));
        assert!(!p.aprovacao_habilitada.contains(&Canal::WhatsAppProprio));
        // Canal fora da tabela não recebe nem recusa.
        assert!(t.permitir(Canal::Voz, Acao::Recusar, true).is_err());
    }

    #[test]
    fn nomes_so_os_conhecidos() {
        assert_eq!(canal_de_nome("ilha"), Some(Canal::Ilha));
        assert_eq!(canal_de_nome("hub"), Some(Canal::Hub));
        assert_eq!(canal_de_nome("chatProprio"), Some(Canal::WhatsAppProprio));
        assert_eq!(canal_de_nome("voz"), None);
        assert_eq!(canal_de_nome(""), None);
        assert_eq!(Acao::de_nome("aprovar"), Some(Acao::Aprovar));
        assert_eq!(Acao::de_nome("pagar"), None);
    }

    #[test]
    fn desligar_recusar_desliga_aprovar_e_ligar_aprovar_liga_recusar() {
        let mut t = PADRAO;
        t.permitir(Canal::Hub, Acao::Recusar, false).unwrap();
        assert_eq!(
            t.visao()
                .iter()
                .find(|l| l.canal == "hub")
                .map(|l| (l.aprovar, l.recusar)),
            Some((false, false))
        );
        t.permitir(Canal::Ilha, Acao::Recusar, false).unwrap();
        t.permitir(Canal::Ilha, Acao::Aprovar, true).unwrap();
        assert!(t.ilha.recusar && t.ilha.aprovar);
        assert!(t.valida());
    }

    #[test]
    fn mudanca_persiste_e_volta_igual() {
        let dir = pasta("persiste");
        let mut t = PADRAO;
        t.permitir(Canal::Hub, Acao::Recusar, false).unwrap();
        assert!(salvar_em(&dir, &t));
        assert_eq!(carregar_de(&dir), t);
    }

    #[test]
    fn salvar_substitui_sem_deixar_temporario() {
        let dir = pasta("atomica");
        assert!(salvar_em(&dir, &PADRAO));
        let mut t = PADRAO;
        t.permitir(Canal::Windows, Acao::Recusar, false).unwrap();
        assert!(salvar_em(&dir, &t));
        assert_eq!(carregar_de(&dir), t);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
    }

    #[test]
    fn visao_tem_uma_linha_por_canal_e_so_a_ilha_e_o_hub_podem_aprovar() {
        let linhas = PADRAO.visao();
        assert_eq!(linhas.len(), 4);
        for linha in linhas {
            assert_eq!(
                linha.pode_aprovar,
                matches!(linha.canal, "ilha" | "hub"),
                "{}",
                linha.canal
            );
        }
    }

    #[test]
    fn comando_de_mudanca_so_do_hub_e_leitura_da_ilha_e_do_hub() {
        // Não há janela de teste: a guarda é conferida no código-fonte, com CRLF normalizado.
        let codigo = include_str!("permissoes.rs").replace("\r\n", "\n");
        let codigo = codigo.split("#[cfg(test)]\nmod tests {").next().unwrap();
        let (_, leitura) = codigo.split_once("pub fn proativo_permissoes(").unwrap();
        let leitura = leitura.split("\n}\n").next().unwrap();
        assert!(leitura.contains(
            "crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;"
        ));
        assert!(!leitura.contains("only_hub"));
        let (_, mudanca) = codigo
            .split_once("pub fn proativo_permitir_canal(")
            .unwrap();
        let mudanca = mudanca.split("\n}\n").next().unwrap();
        assert!(mudanca.contains("crate::window_guard::only_hub(&window)?;"));
        assert!(!mudanca.contains("only_any"));
    }
}
