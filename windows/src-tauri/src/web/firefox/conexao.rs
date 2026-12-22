//! Ligar o Firefox ao Lumen (NW-A.8): o canal com o host nativo, o token e a ativação dos pedidos.
//!
//! Uma ligação só: `ligar` com o canal vivo devolve os pedidos dele, então clicar duas vezes não cria dois canais.
//! Um canal que parou sai da guarda quando o Hub pergunta (`vivo`); nada vigia isso em segundo plano (sem timer).
//! A partida (`ligar_na_partida`) liga o canal sem UI, só se o navegador escolhido é o Firefox e o host já está
//! registrado. Não grava nada, não abre nada e não usa rede.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tokio::sync::Mutex;

use super::canal::{nome_do_pipe, Canal};
use super::pedidos::Pedidos;
use super::{registro, token};
use crate::web::autorizacao::{self, Navegador};

/// Nome do host, como o Lumen o instala ao lado do `lumen.exe` (o mesmo do pacote, em `tauri.conf.json`).
pub const NOME_DO_HOST: &str = "lumen-firefox-host.exe";

/// O canal deste processo. Os comandos do Hub e a partida usam esta guarda; os testes usam a sua própria.
pub static LIGACAO: Mutex<Option<Canal>> = Mutex::const_new(None);

/// O caminho do host dado a pasta do `lumen.exe` (puro, para teste).
pub fn caminho_do_host(pasta_do_exe: &Path) -> PathBuf {
    pasta_do_exe.join(NOME_DO_HOST)
}

/// O host instalado com o Lumen. `Err` se o arquivo não veio com este programa (ex.: build de desenvolvimento).
pub fn host_instalado() -> Result<PathBuf, String> {
    let pasta = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .ok_or_else(|| "não achei a pasta do Lumen".to_string())?;
    let host = caminho_do_host(&pasta);
    if host.is_file() {
        Ok(host)
    } else {
        Err("o host do Firefox não veio com este Lumen".to_string())
    }
}

/// Liga o canal na guarda, se ele não estiver vivo. Devolve os pedidos do canal que roda (o novo ou o que já
/// existia). Com a guarda travada, dois cliques seguidos se revezam: o segundo acha o canal do primeiro.
pub async fn ligar(
    guarda: &Mutex<Option<Canal>>,
    nome: &str,
    token: String,
) -> Result<Arc<Pedidos>, String> {
    let mut atual = guarda.lock().await;
    if let Some(canal) = atual.as_ref().filter(|c| !c.concluido()) {
        return Ok(canal.pedidos());
    }
    let canal = Canal::iniciar(nome, token).await?;
    let pedidos = canal.pedidos();
    *atual = Some(canal);
    Ok(pedidos)
}

/// Os pedidos do canal vivo, se houver. Um canal que já parou sai da guarda: o Hub perguntou, então é a hora.
pub async fn vivo(guarda: &Mutex<Option<Canal>>) -> Option<Arc<Pedidos>> {
    let mut atual = guarda.lock().await;
    let pedidos = atual
        .as_ref()
        .filter(|canal| !canal.concluido())
        .map(|canal| canal.pedidos());
    if pedidos.is_none() {
        *atual = None;
    }
    pedidos
}

/// Na partida do Lumen: se o navegador escolhido é o Firefox e o host já está registrado, liga o canal sem UI.
/// Sem token guardado, não liga: o token só nasce no clique "Conectar ao Firefox".
pub async fn ligar_na_partida() {
    let config = autorizacao::carregar_de(&autorizacao::arquivo());
    if config.navegador != Navegador::Firefox || !registro::registrado() {
        return;
    }
    let Some(token) = tokio::task::spawn_blocking(token::ler).await.ok().flatten() else {
        return;
    };
    let Some(nome) = nome_do_pipe() else {
        return;
    };
    if let Ok(pedidos) = ligar(&LIGACAO, &nome, token).await {
        super::ativar(pedidos);
    }
}

#[cfg(test)]
mod testes {
    use super::*;
    use std::time::{Instant, SystemTime, UNIX_EPOCH};

    /// Token falso: nunca é o do Credential Manager real.
    const TOKEN: &str = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

    /// Um nome de pipe exclusivo deste teste.
    fn nome_de_teste(rotulo: &str) -> String {
        let agora = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        format!(
            r"\\.\pipe\lumen-web-teste-conexao-{rotulo}-{}-{agora}",
            std::process::id()
        )
    }

    #[test]
    fn o_host_fica_ao_lado_do_lumen_com_o_nome_do_pacote() {
        let caminho = caminho_do_host(Path::new("C:/Lumen"));
        assert_eq!(caminho.file_name().unwrap(), NOME_DO_HOST);
        assert!(caminho.starts_with("C:/Lumen"));
    }

    #[test]
    fn ligar_duas_vezes_devolve_o_mesmo_canal_e_nao_cria_outro() {
        let guarda = Mutex::new(None);
        let nome = nome_de_teste("dois-cliques");
        let (a, b) = tauri::async_runtime::block_on(async {
            let a = ligar(&guarda, &nome, TOKEN.to_string()).await.unwrap();
            // Com o nome já em uso, um segundo servidor falharia: a volta com Ok prova que nada foi criado.
            let b = ligar(&guarda, &nome, TOKEN.to_string()).await.unwrap();
            (a, b)
        });
        assert!(Arc::ptr_eq(&a, &b));
        let parado = tauri::async_runtime::block_on(async { guarda.lock().await.take() });
        parado.unwrap().parar();
    }

    #[test]
    fn vivo_mostra_o_canal_ligado_e_nada_sem_ele() {
        let guarda = Mutex::new(None);
        let nome = nome_de_teste("vivo");
        tauri::async_runtime::block_on(async {
            assert!(vivo(&guarda).await.is_none());
            let ligado = ligar(&guarda, &nome, TOKEN.to_string()).await.unwrap();
            let visto = vivo(&guarda).await.unwrap();
            assert!(Arc::ptr_eq(&ligado, &visto));
        });
        let parado = tauri::async_runtime::block_on(async { guarda.lock().await.take() });
        parado.unwrap().parar();
    }

    #[test]
    fn canal_que_parou_sai_da_guarda_e_uma_nova_ligacao_cria_outro() {
        let guarda = Mutex::new(None);
        let nome = nome_de_teste("parou");
        let primeiro =
            tauri::async_runtime::block_on(ligar(&guarda, &nome, TOKEN.to_string())).unwrap();
        // Para o canal e espera a tarefa terminar (até 5 s, só no teste).
        tauri::async_runtime::block_on(async {
            guarda.lock().await.as_ref().unwrap().parar();
            let fim = Instant::now() + std::time::Duration::from_secs(5);
            while !guarda.lock().await.as_ref().unwrap().concluido() {
                assert!(Instant::now() < fim, "o canal não parou");
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        });
        // O Hub pergunta: o canal parado sai da guarda e não há pedidos vivos.
        assert!(tauri::async_runtime::block_on(vivo(&guarda)).is_none());
        assert!(tauri::async_runtime::block_on(async {
            guarda.lock().await.is_none()
        }));
        // Uma nova ligação cria um canal novo (outros pedidos).
        let segundo =
            tauri::async_runtime::block_on(ligar(&guarda, &nome, TOKEN.to_string())).unwrap();
        assert!(!Arc::ptr_eq(&primeiro, &segundo));
        let parado = tauri::async_runtime::block_on(async { guarda.lock().await.take() });
        parado.unwrap().parar();
    }
}
