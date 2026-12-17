//! Canal autenticado entre o host do Firefox e o Lumen (NW-A.2).
//!
//! Um pipe nomeado do usuário (`\\.\pipe\lumen-web-<SID>`), com a ACL privada de `create_private_pipe`
//! (SYSTEM, Administradores e o usuário atual). O servidor só aceita um cliente do mesmo usuário
//! (`pipe_client_is_same_user`) e só fala depois que o primeiro quadro traz o token certo, comparado em tempo
//! constante. Token errado, ausente ou quadro antes do token: o pipe fecha sem resposta. Um cliente por vez:
//! quando ele sai, a tarefa do servidor termina e nada fica preso.
//!
//! Quadros: 4 bytes little-endian com o tamanho, seguidos de JSON (o mesmo formato do Native Messaging).
//! Depois do token: `ping` responde `pong`; o resto responde erro de tipo desconhecido.
//!
//! Nada liga o canal no arranque do app: quem chama `Canal::iniciar` é o Hub, na NW-A.8, com o Firefox escolhido.

use std::io;
use std::os::windows::io::AsRawHandle;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::windows::named_pipe::NamedPipeServer;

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
    tarefa: tauri::async_runtime::JoinHandle<()>,
    concluido: Arc<AtomicBool>,
}

/// Marca `concluido` quando a tarefa termina, por fim normal ou por `parar` (o future é descartado).
struct Marca(Arc<AtomicBool>);

impl Drop for Marca {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

impl Canal {
    /// Cria o pipe (primeira instância, com a ACL privada) e espera um cliente em segundo plano, sem laço nem
    /// timer: o servidor bloqueia em `ConnectNamedPipe`. Erro se o nome já pertence a outro processo.
    /// É `async` porque o pipe do Tokio precisa do reator de rede: chame de dentro do runtime do Tauri.
    pub async fn iniciar(nome: &str, token: String) -> Result<Canal, String> {
        let servidor = platform::create_private_pipe(nome, true)
            .map_err(|e| format!("não foi possível abrir o canal do Firefox: {e}"))?;
        let concluido = Arc::new(AtomicBool::new(false));
        let marca = Marca(concluido.clone());
        let tarefa = tauri::async_runtime::spawn(async move {
            let _marca = marca;
            servir(servidor, token).await;
        });
        Ok(Canal { tarefa, concluido })
    }

    /// Fecha o canal: a espera termina e um cliente conectado perde o pipe.
    pub fn parar(&self) {
        self.tarefa.abort();
    }

    /// Verdadeiro quando a tarefa já terminou (cliente saiu, recusado ou parado).
    pub fn concluido(&self) -> bool {
        self.concluido.load(Ordering::SeqCst)
    }
}

async fn servir(mut servidor: NamedPipeServer, token: String) {
    if servidor.connect().await.is_err() {
        return;
    }
    // Antes de qualquer quadro: o cliente tem de rodar com o mesmo SID.
    if !platform::pipe_client_is_same_user(servidor.as_raw_handle()) {
        return;
    }
    // O primeiro quadro precisa trazer o token. Qualquer outra coisa fecha sem resposta.
    let primeiro = match tokio::time::timeout(PRAZO_TOKEN, ler_quadro(&mut servidor)).await {
        Ok(Ok(Some(quadro))) => quadro,
        _ => return,
    };
    if !token_confere(&primeiro, &token) {
        return;
    }
    while let Ok(Some(pedido)) = ler_quadro(&mut servidor).await {
        if escrever_quadro(&mut servidor, &responder(&pedido))
            .await
            .is_err()
        {
            return;
        }
    }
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

    fn abrir(nome: &str) -> File {
        OpenOptions::new()
            .read(true)
            .write(true)
            .open(nome)
            .unwrap()
    }

    /// Espera a tarefa terminar, até 5 s (só no teste).
    /// Liga o canal no runtime do Tauri, como o Hub fará (NW-A.8).
    fn iniciar_teste(nome: &str) -> Canal {
        tauri::async_runtime::block_on(Canal::iniciar(nome, TOKEN.to_string())).unwrap()
    }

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
    fn token_errado_fecha_sem_resposta() {
        let nome = nome_de_teste("errado");
        let canal = iniciar_teste(&nome);
        let mut cliente = abrir(&nome);
        let _ = enviar(&mut cliente, &json!({"token": "errado"}));
        assert!(receber(&mut cliente).is_none());
        assert!(esperar_fim(&canal));
    }

    #[test]
    fn token_ausente_fecha_sem_resposta() {
        let nome = nome_de_teste("ausente");
        let canal = iniciar_teste(&nome);
        let mut cliente = abrir(&nome);
        let _ = enviar(&mut cliente, &json!({"outro": "campo"}));
        assert!(receber(&mut cliente).is_none());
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
        assert!(esperar_fim(&canal));
    }

    #[test]
    fn token_certo_troca_ping_e_pong_e_a_tarefa_termina_quando_o_cliente_sai() {
        let nome = nome_de_teste("certo");
        let canal = iniciar_teste(&nome);
        let mut cliente = abrir(&nome);
        enviar(&mut cliente, &json!({"token": TOKEN})).unwrap();
        enviar(&mut cliente, &json!({"tipo": "ping"})).unwrap();
        assert_eq!(receber(&mut cliente), Some(json!({"tipo": "pong"})));
        assert!(!canal.concluido());
        drop(cliente);
        assert!(esperar_fim(&canal));
    }

    #[test]
    fn parar_encerra_a_espera_sem_cliente() {
        let nome = nome_de_teste("parar");
        let canal = iniciar_teste(&nome);
        canal.parar();
        assert!(esperar_fim(&canal));
        // Depois de parar, o nome volta a ficar livre para outro servidor.
        let segundo = iniciar_teste(&nome);
        segundo.parar();
    }

    #[test]
    fn nome_do_pipe_segue_o_padrao_do_usuario() {
        let nome = nome_do_pipe().unwrap();
        assert!(nome.starts_with(r"\\.\pipe\lumen-web-S-1-"));
    }
}
