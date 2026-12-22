//! M5.7: o que o Lumen nunca toca, mesmo com a chave ligada e o aplicativo na lista: campo de senha,
//! diálogo de credenciais, janela de elevação (UAC, `consent.exe`, a área de trabalho segura), janela de
//! administrador (processo elevado) e o conteúdo do cofre de segredos digitado em qualquer campo.
//! Cada recusa tem um motivo em português. Só funções puras: os testes usam dados sintéticos.

use serde_json::Value;

use super::leitura::protegido;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Bloqueio {
    CampoDeSenha,
    Credenciais,
    Elevacao,
    Administrador,
    Cofre,
}

impl Bloqueio {
    pub fn motivo(self) -> &'static str {
        match self {
            Bloqueio::CampoDeSenha => "é um campo de senha; o Lumen nunca clica nem digita em campo de senha",
            Bloqueio::Credenciais => "é um diálogo de credenciais; o Lumen não preenche nem aprova pedidos de login",
            Bloqueio::Elevacao => "é uma janela de elevação do Windows (controle de conta de usuário); só o dono responde a ela",
            Bloqueio::Administrador => "é uma janela de administrador (processo elevado); o Lumen não age nela",
            Bloqueio::Cofre => "o texto é conteúdo do cofre de segredos do Lumen; o Lumen nunca o digita em campo nenhum",
        }
    }
}

/// Programas que são, por natureza, elevação ou credencial. Compara o nome do app sem `.exe`.
const APPS_BLOQUEADOS: &[(&str, Bloqueio)] = &[
    ("consent", Bloqueio::Elevacao),
    ("consent.exe", Bloqueio::Elevacao),
    ("credentialuibroker", Bloqueio::Credenciais),
    ("credentialuibroker.exe", Bloqueio::Credenciais),
    ("credwiz", Bloqueio::Credenciais),
    ("credwiz.exe", Bloqueio::Credenciais),
    ("logonui", Bloqueio::Credenciais),
    ("logonui.exe", Bloqueio::Credenciais),
    ("winlogon", Bloqueio::Elevacao),
    ("winlogon.exe", Bloqueio::Elevacao),
    ("lockapp", Bloqueio::Credenciais),
    ("lockapp.exe", Bloqueio::Credenciais),
    ("securityhealthsystray", Bloqueio::Credenciais),
    ("windows security", Bloqueio::Credenciais),
    ("segurança do windows", Bloqueio::Credenciais),
];

pub fn app_bloqueado(app: &str) -> Option<Bloqueio> {
    let a = app.trim().to_lowercase();
    APPS_BLOQUEADOS
        .iter()
        .find(|(n, _)| *n == a)
        .map(|(_, b)| *b)
}

/// Pedaços de título de janela que mostram elevação ou pedido de credencial.
const TITULOS_DE_ELEVACAO: &[&str] = &[
    "controle de conta de usuário",
    "user account control",
    "secure desktop",
    "área de trabalho segura",
];
const TITULOS_DE_CREDENCIAL: &[&str] = &[
    "credenciais",
    "credentials",
    "gerenciador de credenciais",
    "credential manager",
    "segurança do windows",
    "windows security",
    "windows hello",
    "insira o pin",
    "enter your pin",
    "digite sua senha",
    "enter your password",
    "entrar na conta",
];

pub fn titulo_bloqueado(titulo: &str) -> Option<Bloqueio> {
    let t = titulo.to_lowercase();
    if TITULOS_DE_ELEVACAO.iter().any(|p| t.contains(p)) {
        return Some(Bloqueio::Elevacao);
    }
    if TITULOS_DE_CREDENCIAL.iter().any(|p| t.contains(p)) {
        return Some(Bloqueio::Credenciais);
    }
    None
}

/// Uma janela cuja raiz é diálogo (ou alerta) e que tem um campo protegido dentro é pedido de credencial.
pub fn arvore_pede_credenciais(raiz: &Value) -> bool {
    fn tem_protegido(no: &Value, fundo: usize) -> bool {
        if fundo > 40 || !no.is_object() {
            return false;
        }
        protegido(no)
            || no
                .get("children")
                .and_then(Value::as_array)
                .is_some_and(|f| f.iter().any(|c| tem_protegido(c, fundo + 1)))
    }
    let papel = raiz
        .get("role")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_lowercase();
    matches!(papel.as_str(), "dialog" | "alert" | "alertdialog" | "sheet") && tem_protegido(raiz, 0)
}

/// Do que a janela diz de si mesma (nome do app, título e elevação informada pelo programa).
pub fn janela_bloqueada(app: &str, titulo: &str, elevada: bool) -> Option<Bloqueio> {
    app_bloqueado(app)
        .or_else(|| titulo_bloqueado(titulo))
        .or(elevada.then_some(Bloqueio::Administrador))
}

/// Menor tamanho de um segredo para valer a comparação por trecho (abaixo disso só o valor inteiro).
const MIN_TRECHO: usize = 8;
const MIN_SEGREDO: usize = 4;

/// O texto contém um valor do cofre, é um valor do cofre ou é um trecho longo dele? Vazios e curtíssimos
/// não contam (uma palavra comum como "ok" não pode virar recusa).
pub fn texto_do_cofre(texto: &str, valores: &[String]) -> bool {
    let t = texto.trim();
    if t.chars().count() < MIN_SEGREDO {
        return false;
    }
    valores
        .iter()
        .map(|v| v.trim())
        .filter(|v| v.chars().count() >= MIN_SEGREDO)
        .any(|v| {
            t == v
                || (v.chars().count() >= MIN_TRECHO && t.contains(v))
                || (t.chars().count() >= MIN_TRECHO && v.contains(t))
        })
}

/// De onde vêm os valores do cofre: injetado, para os testes não abrirem o Credential Manager.
pub trait Cofre {
    fn valores(&self) -> Vec<String>;
}

/// Os segredos do próprio Lumen no Credential Manager (chaves de API, tokens, chave do armazenamento).
pub struct CofreReal;

impl Cofre for CofreReal {
    fn valores(&self) -> Vec<String> {
        use crate::secrets;
        let mut out: Vec<String> = secrets::KNOWN_KEYS
            .iter()
            .filter_map(|k| secrets::get(k))
            .collect();
        for lista in [
            secrets::INTERNAL_KEYS,
            secrets::GOOGLE_INTERNAL_KEYS,
            secrets::PESSOAL_INTERNAL_KEYS,
            secrets::CHAT_PROPRIO_INTERNAL_KEYS,
            secrets::PROATIVO_INTERNAL_KEYS,
            secrets::CHAT_THREADS_INTERNAL_KEYS,
        ] {
            out.extend(lista.iter().filter_map(|k| secrets::get_internal(k)));
        }
        out
    }
}

/// Nome de controle que já diz "senha": recusado antes mesmo de ler a tela.
pub fn nome_de_senha(nome: &str) -> bool {
    let n = nome.to_lowercase();
    [
        "senha",
        "password",
        "passcode",
        "passphrase",
        "palavra-passe",
        "credencia",
    ]
    .iter()
    .any(|p| n.contains(p))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn apps_de_elevacao_e_credencial_sao_recusados_sem_diferenciar_maiusculas() {
        assert_eq!(app_bloqueado("consent.exe"), Some(Bloqueio::Elevacao));
        assert_eq!(app_bloqueado("  Consent "), Some(Bloqueio::Elevacao));
        assert_eq!(
            app_bloqueado("CredentialUIBroker"),
            Some(Bloqueio::Credenciais)
        );
        assert_eq!(
            app_bloqueado("Windows Security"),
            Some(Bloqueio::Credenciais)
        );
        assert_eq!(app_bloqueado("Notepad"), None);
    }

    #[test]
    fn titulo_de_uac_e_de_credencial_e_recusado() {
        assert_eq!(
            titulo_bloqueado("Controle de Conta de Usuário"),
            Some(Bloqueio::Elevacao)
        );
        assert_eq!(
            titulo_bloqueado("User Account Control"),
            Some(Bloqueio::Elevacao)
        );
        assert_eq!(
            titulo_bloqueado("Segurança do Windows"),
            Some(Bloqueio::Credenciais)
        );
        assert_eq!(
            titulo_bloqueado("Gerenciador de Credenciais"),
            Some(Bloqueio::Credenciais)
        );
        assert_eq!(titulo_bloqueado("Sem título - Bloco de Notas"), None);
    }

    #[test]
    fn janela_de_administrador_e_recusada_pela_elevacao_informada() {
        assert_eq!(
            janela_bloqueada("Notepad", "a", true),
            Some(Bloqueio::Administrador)
        );
        assert_eq!(janela_bloqueada("Notepad", "a", false), None);
        // A elevação do próprio UAC vale mais do que "administrador".
        assert_eq!(
            janela_bloqueada("consent", "a", true),
            Some(Bloqueio::Elevacao)
        );
    }

    #[test]
    fn dialogo_com_campo_de_senha_pede_credenciais_mas_uma_pagina_comum_nao() {
        let dialogo = json!({"role": "dialog", "children": [{"role": "textfield", "name": "Usuário"}, {"role": "textfield", "name": "Senha", "states": ["password"]}]});
        assert!(arvore_pede_credenciais(&dialogo));
        let janela_normal = json!({"role": "window", "children": [{"role": "textfield", "name": "Senha", "states": ["password"]}]});
        assert!(
            !arvore_pede_credenciais(&janela_normal),
            "a janela comum só recusa o campo de senha, não a janela inteira"
        );
        let dialogo_sem_senha =
            json!({"role": "dialog", "children": [{"role": "button", "name": "OK"}]});
        assert!(!arvore_pede_credenciais(&dialogo_sem_senha));
    }

    #[test]
    fn o_conteudo_do_cofre_nunca_e_digitado() {
        let cofre = vec![
            "sk-SINTETICO-0123456789".to_string(),
            "1234".to_string(),
            "".to_string(),
        ];
        assert!(
            texto_do_cofre("sk-SINTETICO-0123456789", &cofre),
            "o valor inteiro"
        );
        assert!(
            texto_do_cofre("a chave é sk-SINTETICO-0123456789, ok?", &cofre),
            "dentro de uma frase"
        );
        assert!(
            texto_do_cofre("SINTETICO-0123", &cofre),
            "um trecho longo do valor"
        );
        assert!(
            texto_do_cofre(" 1234 ", &cofre),
            "um segredo curto, só inteiro"
        );
        assert!(
            !texto_do_cofre("o código 12345 chegou", &cofre),
            "um segredo curto não vale dentro de outro número"
        );
        assert!(!texto_do_cofre("ola", &cofre) && !texto_do_cofre("", &cofre));
        assert!(!texto_do_cofre("texto qualquer longo", &cofre));
    }

    #[test]
    fn nomes_de_senha_sao_reconhecidos() {
        assert!(
            nome_de_senha("Senha")
                && nome_de_senha("Confirm Password")
                && nome_de_senha("Credenciais do banco")
        );
        assert!(!nome_de_senha("Editor") && !nome_de_senha("Salvar"));
    }

    #[test]
    fn todo_bloqueio_tem_motivo_em_portugues() {
        for b in [
            Bloqueio::CampoDeSenha,
            Bloqueio::Credenciais,
            Bloqueio::Elevacao,
            Bloqueio::Administrador,
            Bloqueio::Cofre,
        ] {
            assert!(b.motivo().len() > 20);
        }
    }
}
