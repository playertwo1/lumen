//! J15.0b e M5.3: a chave geral "Pode controlar este PC" (desligada por padrão) e a lista de aplicativos
//! autorizados (vazia por padrão). Sem a chave ligada, ou com o app fora da lista, nada é lido nem tocado.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const MAX_APPS: usize = 20;
pub const MAX_NOME: usize = 64;
const ARQUIVO: &str = "computador.json";

/// Quanto o dono quer aprovar antes de o Lumen agir na tela. O padrão de uma instalação nova é o mais seguro.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Aprovacao {
    /// Um cartão a cada sequência de passos (o comportamento de sempre).
    #[default]
    CadaPasso,
    /// O dono aprova o plano uma vez e as ações seguintes da mesma tarefa seguem sem novo cartão.
    UmaVez,
    /// Executa direto, sem cartão; Esc (ou "Parar") interrompe entre os passos.
    Nunca,
}

/// Como o agente de voz começa e termina de ouvir pela tecla dele.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModoAgente {
    /// Segura a tecla para falar; soltar manda o pedido (o comportamento de sempre).
    #[default]
    Segurar,
    /// Um toque começa a ouvir, outro toque termina; Esc cancela.
    Alternar,
}

/// O atalho do agente quando o arquivo não tem um: o Shift direito, como antes desta opção.
pub const ATALHO_PADRAO: &str = "ShiftRight";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub ligado: bool,
    pub apps: Vec<String>,
    /// Qualquer aplicativo vale, não só os da lista. Os bloqueios de `bloqueio.rs` continuam valendo.
    pub todos_apps: bool,
    pub aprovacao: Aprovacao,
    /// Liga ou desliga a tecla do agente (o nome é de quando a tecla era só o Shift direito).
    pub shift_direito: bool,
    /// As teclas do agente (KeyboardEvent.code). Ausente ou inválido = o Shift direito.
    pub atalho_agente: Vec<String>,
    /// Segurar para falar (padrão) ou tocar para começar e parar.
    pub modo_agente: ModoAgente,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            ligado: false,
            apps: Vec::new(),
            todos_apps: false,
            aprovacao: Aprovacao::default(),
            shift_direito: false,
            atalho_agente: vec![ATALHO_PADRAO.to_string()],
            modo_agente: ModoAgente::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Recusa {
    Desligado,
    ForaDaLista(String),
}

impl Recusa {
    pub fn explicacao(&self) -> String {
        match self {
            Recusa::Desligado => "o dono não ligou \"Pode controlar este PC\" nos Ajustes".into(),
            Recusa::ForaDaLista(app) => format!(
                "o aplicativo \"{app}\" não está na lista de aplicativos autorizados nos Ajustes; só o dono pode acrescentá-lo"
            ),
        }
    }
}

/// O nome de um aplicativo como a lista guarda: sem espaços nas pontas e sem controles, até 64 caracteres.
pub fn normalizar_app(bruto: &str) -> Option<String> {
    let t = bruto.trim();
    if t.is_empty()
        || t.chars().count() > MAX_NOME
        || t.chars().any(char::is_control)
        || t.starts_with('-')
    {
        return None;
    }
    Some(t.to_string())
}

/// A lista aceita: nomes válidos, sem repetição (sem diferenciar maiúsculas), no máximo `MAX_APPS`.
pub fn filtrar_apps(lista: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for bruto in lista {
        let Some(n) = normalizar_app(bruto) else {
            continue;
        };
        if out.iter().any(|x| x.eq_ignore_ascii_case(&n)) {
            continue;
        }
        out.push(n);
        if out.len() >= MAX_APPS {
            break;
        }
    }
    out
}

/// Chave canônica do aplicativo para comparação e aliases conhecidos no Windows em pt-BR
/// (por exemplo, `"Bloco de Notas"` ↔ `"Notepad"` / `"Notepad.exe"`).
pub fn chave_app(app: &str) -> String {
    let base = app.trim().to_lowercase();
    let sem_exe = base.strip_suffix(".exe").unwrap_or(&base).trim();
    match sem_exe {
        "bloco de notas" | "notepad" => "notepad".to_string(),
        outro => outro.to_string(),
    }
}

/// Dois nomes de aplicativo se referem ao mesmo programa (sem diferenciar caixa, `.exe` nem aliases)?
pub fn mesmo_app(a: &str, b: &str) -> bool {
    let ca = chave_app(a);
    !ca.is_empty() && ca == chave_app(b)
}

/// Nome enviado ao Agent Desktop (`--app`): traduz aliases pt-BR conhecidos para o nome de processo/app
/// que o Agent Desktop reconhece no Windows.
pub fn nome_para_adaptador(app: &str) -> String {
    if chave_app(app) == "notepad" {
        "Notepad".to_string()
    } else {
        app.trim().to_string()
    }
}

impl Config {
    pub fn autoriza(&self, app: &str) -> Result<(), Recusa> {
        if !self.ligado {
            return Err(Recusa::Desligado);
        }
        let alvo = app.trim();
        if self.todos_apps && normalizar_app(alvo).is_some() {
            return Ok(());
        }
        if alvo.is_empty() || !self.apps.iter().any(|a| mesmo_app(a, alvo)) {
            return Err(Recusa::ForaDaLista(
                alvo.chars()
                    .take(MAX_NOME)
                    .filter(|c| !c.is_control())
                    .collect(),
            ));
        }
        Ok(())
    }
}

/// Executa sem cartão? Só com "Nunca"; "Aprovar o plano uma vez" depende de uma aprovação recente (`acao.rs`).
#[allow(dead_code)]
pub fn aprova_sempre(c: &Config) -> bool {
    c.ligado && c.aprovacao == Aprovacao::Nunca
}

pub fn arquivo() -> PathBuf {
    crate::platform::config_dir().join(ARQUIVO)
}

/// Arquivo ausente ou ilegível é tudo desligado e lista vazia.
pub fn carregar_de(path: &Path) -> Config {
    let c: Config = std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    Config {
        apps: filtrar_apps(&c.apps),
        atalho_agente: normalizar_atalho(&c.atalho_agente)
            .unwrap_or_else(|_| Config::default().atalho_agente),
        ..c
    }
}

/// Um atalho do agente como fica gravado: de 1 a `MAX_COMBO` teclas conhecidas, sem repetição.
/// O erro é a razão para o Hub mostrar (ou `None` quando a lista está vazia ou tem tecla inválida).
pub fn normalizar_atalho(codes: &[String]) -> Result<Vec<String>, &'static str> {
    let mut out: Vec<String> = Vec::new();
    for c in codes {
        if !crate::flow::logic::known_code(c) {
            return Err("tecla desconhecida");
        }
        if !out.contains(c) {
            out.push(c.clone());
        }
    }
    if out.is_empty() {
        return Err("sem teclas");
    }
    if out.len() > crate::flow::logic::MAX_COMBO {
        return Err("teclas demais");
    }
    Ok(out)
}

pub fn salvar_em(path: &Path, c: &Config) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        crate::platform::ensure_private_dir(dir).map_err(|e| e.to_string())?;
    }
    let bytes = serde_json::to_vec(c).map_err(|e| e.to_string())?;
    crate::tasks::store::write_atomic(path, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn por_padrao_tudo_desligado_e_lista_vazia() {
        let c = Config::default();
        assert!(!c.ligado && c.apps.is_empty());
        assert_eq!(c.autoriza("Notepad"), Err(Recusa::Desligado));
        assert_eq!(
            carregar_de(Path::new("C:\\nao\\existe\\x.json")),
            Config::default()
        );
    }

    #[test]
    fn ligado_mas_fora_da_lista_recusa_com_explicacao() {
        let c = Config {
            ligado: true,
            apps: vec![],
            ..Default::default()
        };
        let r = c.autoriza("Notepad").unwrap_err();
        assert_eq!(r, Recusa::ForaDaLista("Notepad".into()));
        assert!(r.explicacao().contains("não está na lista"));
    }

    #[test]
    fn app_da_lista_vale_sem_diferenciar_maiusculas() {
        let c = Config {
            ligado: true,
            apps: vec!["Notepad".into()],
            ..Default::default()
        };
        assert_eq!(c.autoriza("notepad"), Ok(()));
        assert_eq!(c.autoriza("Bloco de Notas"), Ok(()));
        assert_eq!(c.autoriza("Notepad.exe"), Ok(()));
        assert!(c.autoriza("Notepad2").is_err());
        assert!(c.autoriza("  ").is_err());

        let pt = Config {
            ligado: true,
            apps: vec!["Bloco de Notas".into()],
            ..Default::default()
        };
        assert_eq!(pt.autoriza("Notepad"), Ok(()));
        assert_eq!(pt.autoriza("notepad.exe"), Ok(()));
        assert_eq!(nome_para_adaptador("Bloco de Notas"), "Notepad");
        assert_eq!(nome_para_adaptador("Notepad.exe"), "Notepad");
        assert_eq!(nome_para_adaptador("Calculadora"), "Calculadora");
    }

    #[test]
    fn a_lista_descarta_nomes_invalidos_repetidos_e_o_excesso() {
        let mut l: Vec<String> = vec![
            "Calc".into(),
            "calc".into(),
            "".into(),
            "-x".into(),
            "a\nb".into(),
            "x".repeat(65),
        ];
        l.extend((0..40).map(|i| format!("App{i}")));
        let f = filtrar_apps(&l);
        assert_eq!(f.len(), MAX_APPS);
        assert_eq!(f[0], "Calc");
        assert!(!f.iter().any(|a| a.eq_ignore_ascii_case("-x")));
    }

    #[test]
    fn arquivo_antigo_continua_valido_e_os_campos_novos_vem_no_padrao_mais_seguro() {
        let dir = std::env::temp_dir().join(format!("lumen-cu-antigo-{}", std::process::id()));
        let p = dir.join("computador.json");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&p, br#"{"ligado":true,"apps":["Calc"]}"#).unwrap();
        let c = carregar_de(&p);
        assert!(c.ligado && c.apps == vec!["Calc".to_string()]);
        assert!(!c.todos_apps && !c.shift_direito);
        assert_eq!(c.aprovacao, Aprovacao::CadaPasso);
        // Arquivo sem os campos do atalho: o Shift direito e segurar para falar, como antes.
        assert_eq!(c.atalho_agente, vec!["ShiftRight".to_string()]);
        assert_eq!(c.modo_agente, ModoAgente::Segurar);
        // Uma instalação nova (sem arquivo) é tudo desligado, lista e um cartão por passo.
        let novo = carregar_de(&dir.join("nao-existe.json"));
        assert_eq!(novo, Config::default());
        assert!(!novo.todos_apps && !novo.shift_direito && novo.aprovacao == Aprovacao::CadaPasso);
        // Um valor desconhecido não solta a aprovação: o arquivo inteiro é lido como padrão.
        std::fs::write(
            &p,
            br#"{"ligado":true,"apps":["Calc"],"aprovacao":"talvez"}"#,
        )
        .unwrap();
        assert_eq!(carregar_de(&p), Config::default());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn as_escolhas_novas_ficam_gravadas_no_arquivo() {
        let dir = std::env::temp_dir().join(format!("lumen-cu-novo-{}", std::process::id()));
        let p = dir.join("computador.json");
        let c = Config {
            ligado: true,
            apps: vec![],
            todos_apps: true,
            aprovacao: Aprovacao::Nunca,
            shift_direito: true,
            atalho_agente: vec!["ControlRight".into(), "KeyF".into()],
            modo_agente: ModoAgente::Alternar,
        };
        salvar_em(&p, &c).unwrap();
        let texto = std::fs::read_to_string(&p).unwrap();
        for campo in [
            "\"todosApps\":true",
            "\"aprovacao\":\"nunca\"",
            "\"shiftDireito\":true",
            "\"atalhoAgente\":[\"ControlRight\",\"KeyF\"]",
            "\"modoAgente\":\"alternar\"",
        ] {
            assert!(texto.contains(campo), "{campo} em {texto}");
        }
        assert_eq!(carregar_de(&p), c);
        std::fs::write(&p, br#"{"ligado":true,"aprovacao":"umaVez"}"#).unwrap();
        assert_eq!(carregar_de(&p).aprovacao, Aprovacao::UmaVez);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn todos_os_aplicativos_aceita_app_fora_da_lista_mas_nao_a_chave_desligada_nem_nome_ruim() {
        let todos = Config {
            ligado: true,
            todos_apps: true,
            ..Default::default()
        };
        assert_eq!(todos.autoriza("Firefox"), Ok(()));
        assert_eq!(todos.autoriza("  qualquer app "), Ok(()));
        assert!(todos.autoriza("   ").is_err());
        assert!(
            todos.autoriza("-x").is_err(),
            "um nome que a lista recusaria também não vale"
        );
        assert!(todos
            .autoriza(
                "a
b"
            )
            .is_err());
        let desligado = Config {
            ligado: false,
            todos_apps: true,
            ..Default::default()
        };
        assert_eq!(desligado.autoriza("Firefox"), Err(Recusa::Desligado));
        // Sem "Todos" a lista continua mandando.
        let lista = Config {
            ligado: true,
            ..Default::default()
        };
        assert!(lista.autoriza("Firefox").is_err());
    }

    #[test]
    fn so_nunca_dispensa_o_cartao_e_so_com_a_chave_ligada() {
        let nunca = Config {
            ligado: true,
            aprovacao: Aprovacao::Nunca,
            ..Default::default()
        };
        assert!(aprova_sempre(&nunca));
        assert!(!aprova_sempre(&Config {
            ligado: false,
            ..nunca.clone()
        }));
        for a in [Aprovacao::CadaPasso, Aprovacao::UmaVez] {
            assert!(!aprova_sempre(&Config {
                aprovacao: a,
                ..nunca.clone()
            }));
        }
    }

    #[test]
    fn o_atalho_do_agente_vem_do_arquivo_ou_cai_no_shift_direito() {
        let dir = std::env::temp_dir().join(format!("lumen-cu-atalho-{}", std::process::id()));
        let p = dir.join("computador.json");
        std::fs::create_dir_all(&dir).unwrap();
        // Customizado: é o que fica vigiado.
        std::fs::write(
            &p,
            br#"{"ligado":true,"shiftDireito":true,"atalhoAgente":["AltRight","F9"],"modoAgente":"alternar"}"#,
        )
        .unwrap();
        let c = carregar_de(&p);
        assert_eq!(c.atalho_agente, vec!["AltRight".to_string(), "F9".into()]);
        assert_eq!(c.modo_agente, ModoAgente::Alternar);
        // Lista vazia, tecla desconhecida ou excesso: volta ao padrão, sem travar o arquivo inteiro.
        for ruim in [
            r#"{"ligado":true,"atalhoAgente":[]}"#,
            r#"{"ligado":true,"atalhoAgente":["Hyper"]}"#,
            r#"{"ligado":true,"atalhoAgente":["KeyA","KeyB","KeyC","KeyD","KeyE"]}"#,
        ] {
            std::fs::write(&p, ruim.as_bytes()).unwrap();
            let c = carregar_de(&p);
            assert_eq!(c.atalho_agente, vec!["ShiftRight".to_string()], "{ruim}");
            assert!(c.ligado);
        }
        // Teclas repetidas contam uma vez só.
        assert_eq!(
            normalizar_atalho(&["KeyF".into(), "KeyF".into()]),
            Ok(vec!["KeyF".to_string()])
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn grava_e_le_de_volta_revalidando() {
        let dir = std::env::temp_dir().join(format!("lumen-cu-{}", std::process::id()));
        let p = dir.join("computador.json");
        salvar_em(
            &p,
            &Config {
                ligado: true,
                apps: vec!["Notepad".into()],
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            carregar_de(&p),
            Config {
                ligado: true,
                apps: vec!["Notepad".into()],
                ..Default::default()
            }
        );
        std::fs::write(&p, br#"{"ligado":true,"apps":["-ruim","Calc"]}"#).unwrap();
        assert_eq!(carregar_de(&p).apps, vec!["Calc".to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
