//! Canal autenticado entre o host do Firefox e o Lumen (NW-A.2).
//!
//! Um pipe nomeado do usuário (`\\.\pipe\lumen-web-<SID>`), com a ACL privada de `create_private_pipe`
//! (SYSTEM, Administradores e o usuário atual). O servidor só aceita um cliente do mesmo usuário
//! (`pipe_client_is_same_user`) e só fala depois que o primeiro quadro traz o token certo, comparado em tempo
//! constante. Token errado, ausente ou quadro antes do token: o pipe fecha sem resposta.
//!
//! O servidor fica de pé até `parar`: atende um cliente por vez e, quando ele sai (ou é recusado), volta a
//! esperar outro. A próxima instância do pipe é criada antes de atender o cliente atual, então um segundo
//! host espera conectado em vez de falhar. Nada de laço com timer: o servidor só bloqueia em `connect`.
//!
//! Quadros: 4 bytes little-endian com o tamanho, seguidos de JSON (o mesmo formato do Native Messaging).
//! Depois do token: `ping` (sem `id`) responde `pong`; quadro com `id` é resposta a um pedido do Lumen
//! (`pedidos::Pedidos`), entregue a quem pediu; o resto responde erro de tipo desconhecido.
//! Com o cliente conectado, o Lumen também manda pedidos (`{"id":N,"tipo":...}`): a leitura e a escrita
//! correm em paralelo, então um pedido sai mesmo enquanto o cliente espera outro.
//!
//! Quem chama `Canal::iniciar` é `conexao` (NW-A.8): o clique "Conectar ao Firefox" no Hub e a partida do Lumen, com o
//! Firefox escolhido e o host registrado.

use std::io;
use std::os::windows::io::AsRawHandle;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::windows::named_pipe::NamedPipeServer;
use tokio::sync::mpsc::unbounded_channel;

use super::pedidos::Pedidos;
use crate::platform;

/// Maior quadro aceito (o mesmo limite do Native Messaging, 1 MB).
pub const LIMITE: usize = 1024 * 1024;
/// Prazo para o primeiro quadro (com o token) chegar. Sem ele, o cliente é descartado.
const PRAZO_TOKEN: Duration = Duration::from_secs(5);

/// O pipe do usuário: `\\.\pipe\lumen-web-<SID>`. O host deriva o mesmo nome do próprio SID.
pub fn nome_do_pipe() -> Option<String> {
    platform::current_user_sid().map(|sid| format!(r"\\.\pipe\lumen-web-{sid}"))
}

/// Um servidor do canal. `parar` aborta a espera ou o cliente em curso.
pub struct Canal {
    #[cfg(test)]
    tarefa: tauri::async_runtime::JoinHandle<()>,
    concluido: Arc<AtomicBool>,
    pedidos: Arc<Pedidos>,
}

/// Marca `concluido` quando a tarefa termina, por fim normal ou por `parar` (o future é descartado).
struct Marca(Arc<AtomicBool>);

impl Drop for Marca {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

impl Canal {
    /// Cria o pipe (primeira instância, com a ACL privada) e põe o servidor a esperar clientes em segundo plano.
    /// Erro se o nome já pertence a outro processo. É `async` porque o pipe do Tokio precisa do reator de rede:
    /// chame de dentro do runtime do Tauri.
    pub async fn iniciar(nome: &str, token: String) -> Result<Canal, String> {
        let servidor = platform::create_private_pipe(nome, true)
            .map_err(|e| format!("não foi possível abrir o canal do Firefox: {e}"))?;
        let concluido = Arc::new(AtomicBool::new(false));
        let marca = Marca(concluido.clone());
        let nome = nome.to_string();
        let pedidos = Arc::new(Pedidos::new());
        let do_laco = pedidos.clone();
        let _tarefa = tauri::async_runtime::spawn(async move {
            let _marca = marca;
            laco(servidor, nome, token, do_laco).await;
        });
        Ok(Canal {
            #[cfg(test)]
            tarefa: _tarefa,
            concluido,
            pedidos,
        })
    }

    /// Os pedidos do Lumen à extensão deste canal (`pedir`). Sem cliente conectado, `pedir` falha na hora.
    pub fn pedidos(&self) -> Arc<Pedidos> {
        self.pedidos.clone()
    }

    /// Fecha o canal: a espera termina, um cliente conectado perde o pipe e o nome fica livre.
    /// Nenhuma saída do Lumen fecha o canal ainda (o processo acaba junto); só os testes chamam.
    #[cfg(test)]
    pub fn parar(&self) {
        self.tarefa.abort();
    }

    /// Verdadeiro quando o servidor parou (`parar`, ou falha ao abrir a próxima instância do pipe).
    pub fn concluido(&self) -> bool {
        self.concluido.load(Ordering::SeqCst)
    }
}

/// Atende clientes um de cada vez, para sempre, até ser parado. Cada volta: espera um cliente na instância
/// atual, abre a próxima instância (antes de atender) e atende o cliente que chegou.
async fn laco(mut servidor: NamedPipeServer, nome: String, token: String, pedidos: Arc<Pedidos>) {
    loop {
        if servidor.connect().await.is_err() {
            // Uma instância que falhou nunca mais conecta (#853): espera numa nova.
            match platform::create_private_pipe(&nome, false) {
                Ok(nova) => servidor = nova,
                // Sem log: nenhum arquivo da web escreve no registro.
                Err(_) => return,
            }
            continue;
        }
        let proxima = match platform::create_private_pipe(&nome, false) {
            Ok(nova) => nova,
            Err(_) => return,
        };
        let atual = std::mem::replace(&mut servidor, proxima);
        servir(atual, &token, &pedidos).await;
    }
}

/// Atende um cliente. Termina quando ele sai ou é recusado (outro usuário, token errado, prazo).
async fn servir(mut servidor: NamedPipeServer, token: &str, pedidos: &Pedidos) {
    // Antes de qualquer quadro: o cliente tem de rodar com o mesmo SID.
    if !platform::pipe_client_is_same_user(servidor.as_raw_handle()) {
        return;
    }
    // O primeiro quadro precisa trazer o token. Qualquer outra coisa fecha sem resposta.
    let primeiro = match tokio::time::timeout(PRAZO_TOKEN, ler_quadro(&mut servidor)).await {
        Ok(Ok(Some(quadro))) => quadro,
        _ => return,
    };
    if !token_confere(&primeiro, token) {
        return;
    }
    // Leitura e escrita em paralelo: o Lumen pode mandar um pedido enquanto o cliente manda outro quadro.
    let (saida, mut fila) = unbounded_channel::<Value>();
    pedidos.cliente_entrou(saida.clone());
    let (mut entrada, mut escritor) = tokio::io::split(servidor);
    let escrita = async {
        while let Some(quadro) = fila.recv().await {
            if escrever_quadro(&mut escritor, &quadro).await.is_err() {
                break;
            }
        }
    };
    let leitura = async {
        while let Ok(Some(quadro)) = ler_quadro(&mut entrada).await {
            if quadro.get("id").is_some() {
                pedidos.receber(&quadro);
            } else {
                let _ = saida.send(responder(&quadro));
            }
        }
    };
    tokio::select! {
        () = leitura => {}
        () = escrita => {}
    }
    pedidos.cliente_saiu();
}

/// O primeiro quadro tem de ter `token` como texto igual ao esperado. O valor nunca vai para log nem resposta.
fn token_confere(quadro: &Value, esperado: &str) -> bool {
    quadro
        .get("token")
        .and_then(Value::as_str)
        .is_some_and(|recebido| iguais_em_tempo_constante(recebido.as_bytes(), esperado.as_bytes()))
}

/// Compara sem parar no primeiro byte diferente: o tempo não revela onde o token começa a errar.
/// Tamanhos diferentes já são diferentes (o tamanho do token é fixo e público).
fn iguais_em_tempo_constante(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diferenca = 0u8;
    for (x, y) in a.iter().zip(b) {
        diferenca |= x ^ y;
    }
    diferenca == 0
}

fn responder(pedido: &Value) -> Value {
    match pedido.get("tipo").and_then(Value::as_str) {
        Some("ping") => json!({"tipo": "pong"}),
        _ => json!({"ok": false, "erro": "tipo desconhecido"}),
    }
}

/// Lê um quadro. `Ok(None)` quando o cliente sai entre dois quadros.
async fn ler_quadro<R: AsyncRead + Unpin>(entrada: &mut R) -> io::Result<Option<Value>> {
    let mut cabecalho = [0u8; 4];
    match entrada.read_exact(&mut cabecalho).await {
        Ok(_) => {}
        Err(erro) if erro.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(erro) => return Err(erro),
    }
    let tamanho = u32::from_le_bytes(cabecalho) as usize;
    if tamanho > LIMITE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "quadro acima de 1 MB",
        ));
    }
    let mut corpo = vec![0u8; tamanho];
    entrada.read_exact(&mut corpo).await?;
    serde_json::from_slice(&corpo)
        .map(Some)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "quadro com JSON inválido"))
}

async fn escrever_quadro<W: AsyncWrite + Unpin>(saida: &mut W, valor: &Value) -> io::Result<()> {
    let corpo = serde_json::to_vec(valor)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "quadro com JSON inválido"))?;
    if corpo.len() > LIMITE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "quadro acima de 1 MB",
        ));
    }
    saida.write_all(&(corpo.len() as u32).to_le_bytes()).await?;
    saida.write_all(&corpo).await?;
    saida.flush().await
}

#[cfg(test)]
mod testes {
    use super::*;
    use std::fs::{File, OpenOptions};
    use std::io::{Read, Write};
    use std::time::{Instant, SystemTime, UNIX_EPOCH};

    /// Token falso: nunca é o do Credential Manager real.
    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    /// Um nome de pipe exclusivo deste teste.
    fn nome_de_teste(rotulo: &str) -> String {
        let agora = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        format!(
            r"\\.\pipe\lumen-web-teste-{rotulo}-{}-{agora}",
            std::process::id()
        )
    }

    /// Cliente falso e síncrono, com o mesmo codec do servidor.
    fn enviar(pipe: &mut File, valor: &Value) -> io::Result<()> {
        let corpo = serde_json::to_vec(valor).unwrap();
        pipe.write_all(&(corpo.len() as u32).to_le_bytes())?;
        pipe.write_all(&corpo)?;
        pipe.flush()
    }

    /// `None` quando o servidor fechou o pipe (sem resposta).
    fn receber(pipe: &mut File) -> Option<Value> {
        let mut cabecalho = [0u8; 4];
        pipe.read_exact(&mut cabecalho).ok()?;
        let mut corpo = vec![0u8; u32::from_le_bytes(cabecalho) as usize];
        pipe.read_exact(&mut corpo).ok()?;
        serde_json::from_slice(&corpo).ok()
    }

    /// Manda o token certo e um `ping`; devolve a resposta (`None` se o servidor fechou).
    fn conversar(pipe: &mut File) -> Option<Value> {
        enviar(pipe, &json!({"token": TOKEN})).ok()?;
        enviar(pipe, &json!({"tipo": "ping"})).ok()?;
        receber(pipe)
    }

    fn abrir(nome: &str) -> File {
        OpenOptions::new()
            .read(true)
            .write(true)
            .open(nome)
            .unwrap()
    }

    /// Liga o canal no runtime do Tauri, como o Hub fará (NW-A.8).
    fn iniciar_teste(nome: &str) -> Canal {
        tauri::async_runtime::block_on(Canal::iniciar(nome, TOKEN.to_string())).unwrap()
    }

    /// Espera o servidor parar, até 5 s (só no teste).
    fn esperar_fim(canal: &Canal) -> bool {
        let fim = Instant::now() + Duration::from_secs(5);
        while Instant::now() < fim {
            if canal.concluido() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    }

    #[test]
    fn comparacao_em_tempo_constante_iguais_diferentes_e_tamanhos() {
        assert!(iguais_em_tempo_constante(b"abc", b"abc"));
        assert!(iguais_em_tempo_constante(b"", b""));
        assert!(!iguais_em_tempo_constante(b"abc", b"abd"));
        assert!(!iguais_em_tempo_constante(b"abc", b"ab"));
        assert!(!iguais_em_tempo_constante(b"ab", b"abc"));
        assert!(!iguais_em_tempo_constante(b"", b"x"));
    }

    #[test]
    fn token_errado_fecha_sem_resposta_e_o_servidor_segue() {
        let nome = nome_de_teste("errado");
        let canal = iniciar_teste(&nome);
        let mut cliente = abrir(&nome);
        let _ = enviar(&mut cliente, &json!({"token": "errado"}));
        assert!(receber(&mut cliente).is_none());
        drop(cliente);
        assert!(!canal.concluido());
        canal.parar();
        assert!(esperar_fim(&canal));
    }

    #[test]
    fn token_ausente_fecha_sem_resposta_e_o_servidor_segue() {
        let nome = nome_de_teste("ausente");
        let canal = iniciar_teste(&nome);
        let mut cliente = abrir(&nome);
        let _ = enviar(&mut cliente, &json!({"outro": "campo"}));
        assert!(receber(&mut cliente).is_none());
        drop(cliente);
        assert!(!canal.concluido());
        canal.parar();
        assert!(esperar_fim(&canal));
    }

    #[test]
    fn quadro_antes_do_token_e_recusado() {
        // Um `ping` sem token antes de tudo: nada de pong, o pipe fecha.
        let nome = nome_de_teste("antes");
        let canal = iniciar_teste(&nome);
        let mut cliente = abrir(&nome);
        let _ = enviar(&mut cliente, &json!({"tipo": "ping"}));
        assert!(receber(&mut cliente).is_none());
        drop(cliente);
        canal.parar();
        assert!(esperar_fim(&canal));
    }

    #[test]
    fn token_certo_troca_ping_e_pong_e_o_servidor_segue_depois_do_cliente_sair() {
        let nome = nome_de_teste("certo");
        let canal = iniciar_teste(&nome);
        let mut cliente = abrir(&nome);
        assert_eq!(conversar(&mut cliente), Some(json!({"tipo": "pong"})));
        assert!(!canal.concluido());
        drop(cliente);
        assert!(!canal.concluido());
        canal.parar();
        assert!(esperar_fim(&canal));
    }

    #[test]
    fn dois_clientes_seguidos_com_token_certo_trocam_ping_e_pong() {
        let nome = nome_de_teste("dois");
        let canal = iniciar_teste(&nome);
        let mut primeiro = abrir(&nome);
        assert_eq!(conversar(&mut primeiro), Some(json!({"tipo": "pong"})));
        drop(primeiro);
        // O segundo host chega depois que o primeiro saiu: o servidor já espera de novo.
        let mut segundo = abrir(&nome);
        assert_eq!(conversar(&mut segundo), Some(json!({"tipo": "pong"})));
        drop(segundo);
        canal.parar();
        assert!(esperar_fim(&canal));
    }

    #[test]
    fn token_errado_seguido_de_token_certo_e_o_certo_e_atendido() {
        let nome = nome_de_teste("errado-certo");
        let canal = iniciar_teste(&nome);
        let mut errado = abrir(&nome);
        let _ = enviar(&mut errado, &json!({"token": "errado"}));
        assert!(receber(&mut errado).is_none());
        drop(errado);
        let mut certo = abrir(&nome);
        assert_eq!(conversar(&mut certo), Some(json!({"tipo": "pong"})));
        drop(certo);
        canal.parar();
        assert!(esperar_fim(&canal));
    }

    #[test]
    fn parar_com_cliente_conectado_encerra() {
        let nome = nome_de_teste("parar");
        let canal = iniciar_teste(&nome);
        let mut cliente = abrir(&nome);
        assert_eq!(conversar(&mut cliente), Some(json!({"tipo": "pong"})));
        canal.parar();
        assert!(esperar_fim(&canal));
        // O cliente perdeu o pipe, e o nome volta a ficar livre para outro servidor.
        assert!(receber(&mut cliente).is_none());
        drop(cliente);
        let segundo = iniciar_teste(&nome);
        segundo.parar();
        assert!(esperar_fim(&segundo));
    }

    #[test]
    fn parar_encerra_a_espera_sem_cliente() {
        let nome = nome_de_teste("espera");
        let canal = iniciar_teste(&nome);
        canal.parar();
        assert!(esperar_fim(&canal));
        // Depois de parar, o nome volta a ficar livre para outro servidor.
        let segundo = iniciar_teste(&nome);
        segundo.parar();
        assert!(esperar_fim(&segundo));
    }

    #[test]
    fn pedido_do_lumen_vai_ao_cliente_e_so_a_resposta_do_mesmo_id_fecha_o_pedido() {
        let nome = nome_de_teste("pedido");
        let canal = iniciar_teste(&nome);
        let mut cliente = abrir(&nome);
        assert_eq!(conversar(&mut cliente), Some(json!({"tipo": "pong"})));
        let pedidos = canal.pedidos();
        let quem_pede = std::thread::spawn(move || {
            pedidos.pedir(
                "abrir",
                json!({"url": "https://exemplo.com/"}),
                Duration::from_secs(10),
            )
        });
        let pedido = receber(&mut cliente).unwrap();
        assert_eq!(pedido["tipo"], "abrir");
        let id = pedido["id"].as_u64().unwrap();
        // Um id que ninguém espera é ignorado; a resposta com o id certo chega depois.
        enviar(&mut cliente, &json!({"id": id + 1, "ok": true})).unwrap();
        enviar(&mut cliente, &json!({"id": id, "ok": true, "aba": 7})).unwrap();
        assert_eq!(
            quem_pede.join().unwrap(),
            Ok(json!({"id": id, "ok": true, "aba": 7}))
        );
        // Depois do pedido, o ping segue respondido com pong.
        enviar(&mut cliente, &json!({"tipo": "ping"})).unwrap();
        assert_eq!(receber(&mut cliente), Some(json!({"tipo": "pong"})));
        drop(cliente);
        canal.parar();
        assert!(esperar_fim(&canal));
    }

    #[test]
    fn cliente_que_sai_com_pedido_em_curso_derruba_o_pedido_na_hora() {
        use super::super::pedidos::ErroPedido;
        let nome = nome_de_teste("sai");
        let canal = iniciar_teste(&nome);
        let mut cliente = abrir(&nome);
        assert_eq!(conversar(&mut cliente), Some(json!({"tipo": "pong"})));
        let pedidos = canal.pedidos();
        let quem_pede = std::thread::spawn(move || {
            pedidos.pedir("snapshot", json!({"aba": 1}), Duration::from_secs(30))
        });
        receber(&mut cliente).unwrap();
        let inicio = Instant::now();
        drop(cliente);
        assert_eq!(quem_pede.join().unwrap(), Err(ErroPedido::Desconectou));
        assert!(inicio.elapsed() < Duration::from_secs(10));
        canal.parar();
        assert!(esperar_fim(&canal));
    }

    #[test]
    fn nome_do_pipe_segue_o_padrao_do_usuario() {
        let nome = nome_do_pipe().unwrap();
        assert!(nome.starts_with(r"\\.\pipe\lumen-web-S-1-"));
    }
}
