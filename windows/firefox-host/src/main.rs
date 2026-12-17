//! lumen-firefox-host: o host de Native Messaging que o Firefox inicia para a extensão do Lumen.
//!
//! NW-A.2: abre o canal autenticado com o Lumen (pipe do usuário, token do Credential Manager como primeiro
//! quadro) e repassa os quadros entre a extensão (stdin/stdout) e o Lumen. Sem Lumen aberto, responde
//! `lumen fechado` e sai. Sem rede, sem arquivos, sem log do conteúdo.
//!
//! Como o `coucou-hook`, é um programa de console (sem `windows_subsystem`): o Firefox entrega os
//! stdio pelos pipes dele, e o processo não tem janela.

mod pipe;
mod quadro;

use std::io;

use quadro::escrever_quadro;

fn main() {
    let mut entrada = io::stdin().lock();
    match pipe::abrir() {
        Some(canal) => pipe::ponte(&mut entrada, canal),
        None => {
            let _ = escrever_quadro(&mut io::stdout(), &pipe::lumen_fechado());
        }
    }
}
