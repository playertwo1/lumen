//! Edge e Chrome já abertos do dono: o Lumen age no navegador que o dono usa (com as abas e os logins dele).
//! Desde o Chrome 144 (e o Edge, pela mesma base) o dono liga a depuração UMA vez em
//! `edge://inspect/#remote-debugging` (ou `chrome://inspect/#remote-debugging`), e o próprio navegador escreve
//! a porta em `DevToolsActivePort`, no diretório de dados do perfil: a linha 1 é a porta e a linha 2 o caminho
//! do websocket. O Lumen só lê esse arquivo e confere se a porta responde em 127.0.0.1. Nunca pede porta nem
//! caminho ao dono, nunca abre o navegador com a opção de porta de depuração e nunca liga nada sozinho.
//!
//! Sem o arquivo, ou com a porta que não responde, a leitura é recusada com a instrução de uma vez só.

use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::adaptador::{ErroNavegador, PORTA_DEPURACAO};
use super::autorizacao::Navegador;

/// O arquivo que o navegador escreve no diretório de dados do perfil enquanto a depuração está ligada.
pub const ARQUIVO: &str = "DevToolsActivePort";
/// Porta abaixo de 1024 é privilegiada: o navegador não a usa para depuração, então o arquivo com ela é recusado.
const PORTA_MINIMA: u16 = 1024;
/// Quanto esperar pela resposta da porta (só uma conexão local curta, sem dados).
const PRAZO_SONDA: Duration = Duration::from_millis(400);

/// O que o arquivo diz: a porta e o caminho do websocket do navegador (`/devtools/...`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ativa {
    pub porta: u16,
    pub caminho: String,
}

/// O conteúdo de `DevToolsActivePort`, conferido: só porta de dígitos entre 1024 e 65535, e um caminho que
/// começa com `/devtools/` e não tem espaço nem controle. Qualquer outra coisa é `None`.
pub fn ler_devtools_active_port(conteudo: &str) -> Option<Ativa> {
    let mut linhas = conteudo.lines();
    let linha_porta = linhas.next()?.trim();
    if linha_porta.is_empty() || !linha_porta.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let porta: u16 = linha_porta.parse().ok()?;
    if !(PORTA_MINIMA..=u16::MAX).contains(&porta) {
        return None;
    }
    let caminho = linhas.next()?.trim();
    let caminho_ok = caminho.starts_with("/devtools/")
        && caminho.len() <= 300
        && caminho.bytes().all(|b| b.is_ascii_graphic());
    if !caminho_ok {
        return None;
    }
    Some(Ativa {
        porta,
        caminho: caminho.to_string(),
    })
}

/// O diretório de dados do perfil padrão de cada navegador dentro de `%LOCALAPPDATA%`. A janela própria do
/// Lumen e o Firefox (que fala pela extensão, não pela depuração) não têm arquivo desses: `None`.
pub fn pasta_de_dados(navegador: Navegador, local_appdata: &Path) -> Option<PathBuf> {
    match navegador {
        Navegador::Edge => Some(
            local_appdata
                .join("Microsoft")
                .join("Edge")
                .join("User Data"),
        ),
        Navegador::Chrome => Some(
            local_appdata
                .join("Google")
                .join("Chrome")
                .join("User Data"),
        ),
        Navegador::JanelaPropria | Navegador::Firefox => None,
    }
}

/// O endereço da sonda e da conexão: sempre o laço local IPv4, nunca outro computador.
pub fn endereco_local(porta: u16) -> SocketAddr {
    SocketAddr::from((Ipv4Addr::LOCALHOST, porta))
}

/// Só tenta uma conexão local curta à porta; não manda nenhum dado.
pub fn responde(porta: u16) -> bool {
    TcpStream::connect_timeout(&endereco_local(porta), PRAZO_SONDA).is_ok()
}

/// A página de inspeção de cada navegador, para o botão do Hub (abre o próprio navegador com essa URL).
pub fn url_de_inspecao(navegador: Navegador) -> Option<&'static str> {
    match navegador {
        Navegador::Edge => Some("edge://inspect/#remote-debugging"),
        Navegador::Chrome => Some("chrome://inspect/#remote-debugging"),
        Navegador::JanelaPropria | Navegador::Firefox => None,
    }
}

/// A porta que a leitura usa, a partir do conteúdo lido (pura, para teste). A janela própria usa a porta
/// 9222 de sempre, sem olhar disco nem rede. Edge e Chrome precisam do arquivo válido e de porta que responde.
pub fn porta_escolhida(
    navegador: Navegador,
    conteudo: Option<&str>,
    responde: &dyn Fn(u16) -> bool,
) -> Result<u16, ErroNavegador> {
    if navegador == Navegador::JanelaPropria {
        return Ok(PORTA_DEPURACAO);
    }
    conteudo
        .and_then(ler_devtools_active_port)
        .filter(|a| responde(a.porta))
        .map(|a| a.porta)
        .ok_or(ErroNavegador::DepuracaoDesligada(navegador))
}

/// O caminho do arquivo `DevToolsActivePort` do navegador escolhido neste computador.
pub fn arquivo_do_navegador(navegador: Navegador) -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from)?;
    pasta_de_dados(navegador, &local).map(|p| p.join(ARQUIVO))
}

/// A porta do navegador escolhido agora: lê o arquivo do disco e confere a resposta da porta.
pub fn porta_do_dono(navegador: Navegador) -> Result<u16, ErroNavegador> {
    let conteudo = arquivo_do_navegador(navegador).and_then(|p| std::fs::read_to_string(p).ok());
    porta_escolhida(navegador, conteudo.as_deref(), &responde)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn le_a_porta_e_o_caminho_de_um_arquivo_valido() {
        let a = ler_devtools_active_port("9222\n/devtools/browser/0f3c-aa11\n").unwrap();
        assert_eq!(a.porta, 9222);
        assert_eq!(a.caminho, "/devtools/browser/0f3c-aa11");
        // Com fim de linha do Windows, o mesmo resultado.
        let b = ler_devtools_active_port("51234\r\n/devtools/browser/x-1\r\n").unwrap();
        assert_eq!(
            (b.porta, b.caminho.as_str()),
            (51234, "/devtools/browser/x-1")
        );
    }

    #[test]
    fn recusa_arquivo_invalido_porta_fora_da_faixa_e_caminho_ruim() {
        for ruim in [
            "",
            "\n/devtools/browser/x",
            "abc\n/devtools/browser/x",
            "+9222\n/devtools/browser/x",
            "-1\n/devtools/browser/x",
            "0\n/devtools/browser/x",
            "80\n/devtools/browser/x",
            "1023\n/devtools/browser/x",
            "65536\n/devtools/browser/x",
            "99999999999\n/devtools/browser/x",
            "9222\n",
            "9222\nsem-barra\n",
            "9222\n/outra/coisa\n",
            "9222\n/devtools/browser/x y\n",
            "9222\n/devtools/browser/\u{7}\n",
        ] {
            assert_eq!(ler_devtools_active_port(ruim), None, "{ruim:?}");
        }
    }

    #[test]
    fn so_conecta_no_laco_local_ipv4() {
        let e = endereco_local(9222);
        assert_eq!(e, SocketAddr::from(([127, 0, 0, 1], 9222)));
        assert!(e.ip().is_loopback());
        // A sonda e a conexão do adaptador vêm só daqui: nenhum endereço de rede é montado em outro lugar.
        let src = include_str!("depuracao.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(!src.contains("0.0.0.0") && !src.contains("[::]"));
    }

    #[test]
    fn o_diretorio_de_dados_e_o_padrao_de_cada_navegador() {
        let la = Path::new("C:/Users/x/AppData/Local");
        let edge = pasta_de_dados(Navegador::Edge, la).unwrap();
        assert!(edge.ends_with("Microsoft/Edge/User Data"));
        let chrome = pasta_de_dados(Navegador::Chrome, la).unwrap();
        assert!(chrome.ends_with("Google/Chrome/User Data"));
        assert_eq!(pasta_de_dados(Navegador::JanelaPropria, la), None);
    }

    #[test]
    fn a_janela_propria_usa_a_porta_de_sempre_sem_olhar_nada() {
        let nunca = |_: u16| -> bool { panic!("não pode sondar a porta") };
        assert_eq!(
            porta_escolhida(Navegador::JanelaPropria, None, &nunca),
            Ok(PORTA_DEPURACAO)
        );
    }

    #[test]
    fn sem_arquivo_ou_com_porta_que_nao_responde_recusa_com_a_instrucao() {
        let sim = |_: u16| true;
        let nao = |_: u16| false;
        let valido = "51234\n/devtools/browser/x-1\n";
        assert_eq!(
            porta_escolhida(Navegador::Edge, Some(valido), &sim),
            Ok(51234)
        );
        // Sem o arquivo: recusa com a mensagem exata do Edge.
        let sem = porta_escolhida(Navegador::Edge, None, &sim).unwrap_err();
        assert_eq!(
            sem.explicacao(),
            "Ligue a depuração no seu navegador: abra edge://inspect/#remote-debugging e ative a opção uma vez"
        );
        // Arquivo antigo, com a porta fechada: recusa do mesmo jeito.
        assert_eq!(
            porta_escolhida(Navegador::Edge, Some(valido), &nao),
            Err(ErroNavegador::DepuracaoDesligada(Navegador::Edge))
        );
        // Chrome: a mesma instrução, na página do Chrome.
        let chrome = porta_escolhida(Navegador::Chrome, None, &sim).unwrap_err();
        assert!(chrome
            .explicacao()
            .contains("chrome://inspect/#remote-debugging"));
        assert!(chrome
            .explicacao()
            .starts_with("Ligue a depuração no seu navegador"));
    }

    #[test]
    fn a_pagina_de_inspecao_nunca_leva_a_porta_de_depuracao() {
        assert_eq!(
            url_de_inspecao(Navegador::Edge),
            Some("edge://inspect/#remote-debugging")
        );
        assert_eq!(
            url_de_inspecao(Navegador::Chrome),
            Some("chrome://inspect/#remote-debugging")
        );
        assert_eq!(url_de_inspecao(Navegador::JanelaPropria), None);
        // Nenhum texto deste módulo abre o navegador com a porta de depuração (isso fica só na janela própria).
        let src = include_str!("depuracao.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(!src.contains("remote-debugging-port"));
    }
}
