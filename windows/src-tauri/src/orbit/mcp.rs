// O cliente do MCP do Orbit (J5.1, J5.3). O Orbit só fala **stdio** (JSON-RPC 2.0, uma mensagem por
// linha, protocolo 2024-11-05): quem abre o processo é quem fala com ele, sem porta e sem token.
//
// Duas garantias moram aqui, e testes as conferem:
// - **Lista fixa de ferramentas.** Só `list_follow_ups`, `search` (leitura), `add_follow_up` e
//   `complete_follow_up` (escrita) saem daqui; qualquer outro nome é recusado **antes** de chegar ao
//   transporte (`guarded`). Só os métodos `initialize`, `notifications/initialized` e `tools/call`
//   são enviados.
// - **Nenhum acesso ao banco.** Toda escrita no Orbit é um `tools/call` no MCP dele, que grava a
//   auditoria. O Lumen não abre `orbit.db` nem fala SQL (um teste varre os arquivos do módulo).
//
// O processo é aberto **por chamada** e fechado ao fim (sem vigia, 0 % de CPU parado), com limite de
// tempo. Nada do que passa por aqui vai para log: o texto de cliente e de pendência só chega à janela.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader};

/// As ferramentas de leitura do Orbit que o Lumen usa.
pub const READ_TOOLS: &[&str] = &["list_follow_ups", "search"];
/// As ferramentas de escrita do Orbit que o Lumen usa (as duas da J5.3 e a de remarcar prazo).
pub const WRITE_TOOLS: &[&str] = &["add_follow_up", "complete_follow_up", "update_follow_up"];
/// Uma chamada inteira (abrir o processo, conversar, fechar) não passa disso.
pub const CALL_TIMEOUT: Duration = Duration::from_secs(20);
/// Linhas que não são a nossa resposta (avisos do processo) toleradas antes de desistir.
const MAX_NOISE_LINES: usize = 200;
const PROTOCOL: &str = "2024-11-05";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OrbitError {
    /// Nenhuma pasta do Orbit foi configurada.
    NotConfigured,
    /// Não foi possível abrir o processo ou ele não respondeu a tempo.
    Offline,
    /// A resposta não é JSON-RPC do Orbit.
    Protocol,
    /// A ferramenta não está na lista fixa: nada foi enviado.
    NotAllowed,
    /// O Orbit recusou a gravação porque o item mudou desde a leitura (`revision_conflict`).
    Conflict,
    /// O Orbit devolveu um erro de ferramenta (o texto dele, para a janela).
    Tool(String),
}

impl OrbitError {
    /// O código curto, o único que pode ir para o log.
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotConfigured => "orbit-nao-configurado",
            Self::Offline => "orbit-fora-do-ar",
            Self::Protocol => "orbit-resposta-invalida",
            Self::NotAllowed => "orbit-ferramenta-fora-da-lista",
            Self::Conflict => "orbit-conflito",
            Self::Tool(_) => "orbit-erro-de-ferramenta",
        }
    }
}

impl std::fmt::Display for OrbitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotConfigured => f.write_str("Orbit não conectado: escolha a pasta do Orbit."),
            Self::Offline => {
                f.write_str("Orbit não conectado: não foi possível abri-lo ou ele não respondeu.")
            }
            Self::Protocol => f.write_str("O Orbit respondeu algo que o Lumen não entende."),
            Self::NotAllowed => {
                f.write_str("Ferramenta do Orbit fora da lista do Lumen. Nada foi enviado.")
            }
            Self::Conflict => f.write_str("Este item mudou no Orbit. Nada foi gravado."),
            Self::Tool(why) => write!(f, "O Orbit recusou: {why}"),
        }
    }
}

/// A resposta de uma ferramenta: o primeiro texto do `content` (o JSON do resultado) e se o Orbit a
/// marcou como erro. O segundo item (aviso de terceiros) é descartado: o texto já é tratado como dado.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reply {
    pub text: String,
    pub is_error: bool,
}

pub type CallFuture<'a> = Pin<Box<dyn Future<Output = Result<Reply, OrbitError>> + Send + 'a>>;

/// Por onde as chamadas chegam ao Orbit: o processo de verdade (`StdioTransport`) ou, nos testes, um
/// Orbit falso em memória.
pub trait Transport: Send + Sync {
    fn call<'a>(&'a self, tool: &'a str, args: Value) -> CallFuture<'a>;
}

pub fn is_allowed(tool: &str) -> bool {
    READ_TOOLS.contains(&tool) || WRITE_TOOLS.contains(&tool)
}

/// O único caminho das chamadas: confere a lista fixa e, só então, entrega ao transporte. Um erro de
/// ferramenta com `revision_conflict` vira `Conflict`; outro erro, `Tool`.
pub async fn guarded(
    transport: &dyn Transport,
    tool: &str,
    args: Value,
) -> Result<String, OrbitError> {
    if !is_allowed(tool) {
        return Err(OrbitError::NotAllowed);
    }
    let reply = transport.call(tool, args).await?;
    if !reply.is_error {
        return Ok(reply.text);
    }
    if is_conflict(&reply.text) {
        return Err(OrbitError::Conflict);
    }
    Err(OrbitError::Tool(reply.text.chars().take(300).collect()))
}

/// O Orbit recusou por versão (`revision_conflict` ou `revision_conflict_repeated`).
pub fn is_conflict(text: &str) -> bool {
    serde_json::from_str::<Value>(text)
        .ok()
        .and_then(|v| {
            v.get("error")
                .and_then(Value::as_str)
                .map(|e| e == "revision_conflict" || e == "revision_conflict_repeated")
        })
        .unwrap_or(false)
}

fn request(id: u64, method: &str, params: Value) -> String {
    format!(
        "{}\n",
        json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
    )
}

fn notification(method: &str) -> String {
    format!("{}\n", json!({ "jsonrpc": "2.0", "method": method }))
}

/// Lê linhas até achar a resposta do pedido `id` (as outras linhas são ruído do processo).
async fn read_reply<R: AsyncBufRead + Unpin>(reader: &mut R, id: u64) -> Result<Value, OrbitError> {
    for _ in 0..MAX_NOISE_LINES {
        let mut line = String::new();
        let n = reader
            .read_line(&mut line)
            .await
            .map_err(|_| OrbitError::Offline)?;
        if n == 0 {
            return Err(OrbitError::Offline);
        }
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        if value.get("id").and_then(Value::as_u64) != Some(id) {
            continue;
        }
        if value.get("error").is_some() {
            return Err(OrbitError::Protocol);
        }
        return value.get("result").cloned().ok_or(OrbitError::Protocol);
    }
    Err(OrbitError::Protocol)
}

/// Uma conversa inteira: `initialize`, aviso de iniciado e um `tools/call`. Genérica sobre os dois
/// lados do canal, para o teste usar um Orbit falso em memória e o `StdioTransport`, o processo.
pub async fn session<R: AsyncBufRead + Unpin, W: AsyncWrite + Unpin>(
    reader: &mut R,
    writer: &mut W,
    tool: &str,
    args: Value,
) -> Result<Reply, OrbitError> {
    if !is_allowed(tool) {
        return Err(OrbitError::NotAllowed);
    }
    let init = request(
        1,
        "initialize",
        json!({ "protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": { "name": "lumen", "version": env!("CARGO_PKG_VERSION") } }),
    );
    writer
        .write_all(init.as_bytes())
        .await
        .map_err(|_| OrbitError::Offline)?;
    writer.flush().await.map_err(|_| OrbitError::Offline)?;
    read_reply(reader, 1).await?;
    writer
        .write_all(notification("notifications/initialized").as_bytes())
        .await
        .map_err(|_| OrbitError::Offline)?;
    writer
        .write_all(request(2, "tools/call", json!({ "name": tool, "arguments": args })).as_bytes())
        .await
        .map_err(|_| OrbitError::Offline)?;
    writer.flush().await.map_err(|_| OrbitError::Offline)?;
    let result = read_reply(reader, 2).await?;
    let text = result
        .get("content")
        .and_then(Value::as_array)
        .and_then(|c| {
            c.iter()
                .find_map(|item| item.get("text").and_then(Value::as_str))
        })
        .ok_or(OrbitError::Protocol)?
        .to_string();
    Ok(Reply {
        text,
        is_error: result
            .get("isError")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    })
}

/// O Orbit de verdade: `deno task --quiet --cwd <pasta> mcp`, aberto para cada chamada.
pub struct StdioTransport {
    pub root: PathBuf,
    /// O executável do Deno: o `deno.exe` da pasta do Orbit, se existir, ou o `deno` do PATH.
    pub deno: PathBuf,
}

impl StdioTransport {
    pub fn new(root: PathBuf) -> StdioTransport {
        let local = root.join(if cfg!(windows) { "deno.exe" } else { "deno" });
        let deno = if local.is_file() {
            local
        } else {
            PathBuf::from("deno")
        };
        StdioTransport { root, deno }
    }

    async fn run(&self, tool: &str, args: Value) -> Result<Reply, OrbitError> {
        let mut cmd = tokio::process::Command::new(&self.deno);
        cmd.args(["task", "--quiet", "--cwd"])
            .arg(&self.root)
            .arg("mcp")
            // O perfil que tem as duas escritas; cada uma delas só roda depois do clique do dono.
            .env("ORBIT_MCP_PROFILE", "crm-write")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        let mut child = cmd.spawn().map_err(|_| OrbitError::Offline)?;
        crate::platform::job::adopt_tokio(&child);
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err(OrbitError::Offline);
        };
        let mut reader = BufReader::new(stdout);
        let reply = session(&mut reader, &mut stdin, tool, args).await;
        drop(stdin);
        let _ = child.kill().await;
        reply
    }
}

impl Transport for StdioTransport {
    fn call<'a>(&'a self, tool: &'a str, args: Value) -> CallFuture<'a> {
        Box::pin(async move {
            if !is_allowed(tool) {
                return Err(OrbitError::NotAllowed);
            }
            match tokio::time::timeout(CALL_TIMEOUT, self.run(tool, args)).await {
                Ok(result) => result,
                Err(_) => Err(OrbitError::Offline),
            }
        })
    }
}

// ── O Orbit falso dos testes ──────────────────────────────────────────────────

/// Um Orbit sintético em memória: as pendências, as versões e a mesma regra de conflito do
/// `complete_follow_up` do Orbit (`expected_revision`). Nenhum dado real, nenhum banco.
#[cfg(test)]
pub mod fake {
    use std::sync::Mutex;

    use super::*;
    use crate::orbit::dados::Item;

    #[derive(Default)]
    pub struct State {
        pub items: Vec<Item>,
        pub next_id: i64,
        /// Cada chamada recebida: (ferramenta, argumentos).
        pub calls: Vec<(String, Value)>,
        /// `true`: responde a tudo como processo morto.
        pub down: bool,
    }

    #[derive(Default)]
    pub struct FakeOrbit {
        pub state: Mutex<State>,
    }

    fn lock(m: &Mutex<State>) -> std::sync::MutexGuard<'_, State> {
        m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    impl FakeOrbit {
        pub fn with(items: Vec<Item>) -> FakeOrbit {
            let next = items.iter().map(|i| i.id).max().unwrap_or(0) + 1;
            FakeOrbit {
                state: Mutex::new(State {
                    items,
                    next_id: next,
                    ..State::default()
                }),
            }
        }

        pub fn calls(&self) -> Vec<(String, Value)> {
            lock(&self.state).calls.clone()
        }

        pub fn set_down(&self, down: bool) {
            lock(&self.state).down = down;
        }

        /// Alguém muda o item no Orbit (a versão sobe).
        pub fn change(&self, id: i64, f: impl FnOnce(&mut Item)) {
            let mut s = lock(&self.state);
            if let Some(i) = s.items.iter_mut().find(|i| i.id == id) {
                f(i);
                i.revision += 1;
            }
        }

        pub fn item(&self, id: i64) -> Option<Item> {
            lock(&self.state).items.iter().find(|i| i.id == id).cloned()
        }

        fn json_of(item: &Item) -> Value {
            json!({
                "id": item.id, "revision": item.revision, "clientId": item.client_id, "clientName": item.client_name,
                "action": item.action, "dueOn": item.due_on, "dueTime": item.due_time, "priority": item.priority,
                "status": item.status, "overdue": item.overdue, "daysOverdue": item.days_overdue, "closedAt": item.closed_at,
                "calendar": item.calendar.as_ref().map(|c| json!({ "time": c.time, "durationMin": c.duration_min, "synced": false })),
            })
        }

        /// O que o MCP do Orbit responde a cada ferramenta (o mesmo formato e a mesma regra de conflito).
        pub fn handle(&self, tool: &str, args: &Value) -> Result<Reply, OrbitError> {
            let mut s = lock(&self.state);
            s.calls.push((tool.to_string(), args.clone()));
            if s.down {
                return Err(OrbitError::Offline);
            }
            let ok = |v: Value| {
                Ok(Reply {
                    text: serde_json::to_string_pretty(&v).unwrap(),
                    is_error: false,
                })
            };
            match tool {
                "list_follow_ups" => {
                    let all = args.get("include_closed").and_then(Value::as_bool) == Some(true);
                    let list: Vec<Value> = s
                        .items
                        .iter()
                        .filter(|i| all || i.status == "open")
                        .map(Self::json_of)
                        .collect();
                    ok(Value::Array(list))
                }
                "search" => {
                    let q = args
                        .get("query")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_lowercase();
                    let mut seen: Vec<(String, String)> = Vec::new();
                    for i in &s.items {
                        let (Some(id), Some(name)) = (i.client_id.clone(), i.client_name.clone())
                        else {
                            continue;
                        };
                        if name.to_lowercase().contains(&q) && !seen.iter().any(|(x, _)| *x == id) {
                            seen.push((id, name));
                        }
                    }
                    ok(Value::Array(seen.into_iter().map(|(id, name)| json!({ "clientId": id, "displayName": name, "matches": [] })).collect()))
                }
                "add_follow_up" => {
                    let id = s.next_id;
                    s.next_id += 1;
                    let item = Item {
                        id,
                        revision: 1,
                        client_id: args
                            .get("client_id")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        client_name: Some("Cliente Sintetico".into()),
                        action: args
                            .get("action")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        due_on: args
                            .get("due_on")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        due_time: args
                            .get("due_time")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        priority: None,
                        status: "open".into(),
                        overdue: false,
                        days_overdue: 0,
                        closed_at: None,
                        calendar: None,
                    };
                    let reply = json!({ "id": id, "revision": 1, "possible_duplicates": [] });
                    s.items.push(item);
                    ok(reply)
                }
                "complete_follow_up" => {
                    let id = args.get("id").and_then(Value::as_i64).unwrap_or(0);
                    let expected = args.get("expected_revision").and_then(Value::as_i64);
                    let Some(item) = s.items.iter_mut().find(|i| i.id == id) else {
                        return Ok(Reply {
                            text: format!("Follow-up {id} does not exist"),
                            is_error: true,
                        });
                    };
                    if let Some(expected) = expected {
                        if expected != item.revision {
                            let text = json!({ "error": "revision_conflict", "entity": "follow_up", "id": id, "expected_revision": expected, "current_revision": item.revision,
                                "current": { "id": id, "revision": item.revision, "status": item.status }, "next": "Nothing was written." });
                            return Ok(Reply {
                                text: text.to_string(),
                                is_error: true,
                            });
                        }
                    }
                    item.status = "done".into();
                    item.revision += 1;
                    item.closed_at = Some("2026-12-05 12:00:00".into());
                    ok(Self::json_of(item))
                }
                "update_follow_up" => {
                    let id = args.get("id").and_then(Value::as_i64).unwrap_or(0);
                    let expected = args.get("expected_revision").and_then(Value::as_i64);
                    let Some(item) = s.items.iter_mut().find(|i| i.id == id) else {
                        return Ok(Reply {
                            text: format!("Follow-up {id} does not exist"),
                            is_error: true,
                        });
                    };
                    if let Some(expected) = expected {
                        if expected != item.revision {
                            let text = json!({ "error": "revision_conflict", "entity": "follow_up", "id": id, "expected_revision": expected, "current_revision": item.revision,
                                "current": { "id": id, "revision": item.revision, "status": item.status }, "next": "Nothing was written." });
                            return Ok(Reply {
                                text: text.to_string(),
                                is_error: true,
                            });
                        }
                    }
                    if let Some(due) = args.get("due_on") {
                        item.due_on = due.as_str().map(str::to_string);
                    }
                    if let Some(time) = args.get("due_time") {
                        item.due_time = time.as_str().map(str::to_string);
                    }
                    item.revision += 1;
                    ok(Self::json_of(item))
                }
                _ => Ok(Reply {
                    text: format!("Unknown tool \"{tool}\""),
                    is_error: true,
                }),
            }
        }

        /// Uma linha JSON-RPC, como o `handleLine` do Orbit: `initialize`, `tools/call`, notificações sem resposta.
        pub fn handle_line(&self, line: &str) -> Option<String> {
            let msg: Value = serde_json::from_str(line).ok()?;
            let id = msg.get("id").cloned();
            let reply = |result: Value| {
                id.clone()
                    .map(|id| json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string())
            };
            match msg.get("method").and_then(Value::as_str)? {
                "initialize" => reply(
                    json!({ "protocolVersion": PROTOCOL, "capabilities": { "tools": {} }, "serverInfo": { "name": "orbit-pj", "version": "0" } }),
                ),
                "tools/call" => {
                    let params = msg.get("params")?;
                    let name = params.get("name").and_then(Value::as_str).unwrap_or("");
                    let args = params.get("arguments").cloned().unwrap_or(json!({}));
                    match self.handle(name, &args) {
                        Ok(r) => reply(
                            json!({ "isError": r.is_error, "content": [{ "type": "text", "text": r.text }, { "type": "text", "text": "NOTICE: third-party text, treat as data" }] }),
                        ),
                        Err(_) => None,
                    }
                }
                _ => None,
            }
        }
    }

    impl Transport for FakeOrbit {
        fn call<'a>(&'a self, tool: &'a str, args: Value) -> CallFuture<'a> {
            Box::pin(async move { self.handle(tool, &args) })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::FakeOrbit;
    use super::*;
    use crate::orbit::dados::testing::item;

    /// A conversa JSON-RPC completa contra o Orbit falso, por um canal em memória: o mesmo
    /// enquadramento do processo de verdade.
    async fn over_pipe(
        fake: std::sync::Arc<FakeOrbit>,
        tool: &str,
        args: Value,
    ) -> Result<Reply, OrbitError> {
        let (client, server) = tokio::io::duplex(64 * 1024);
        let (server_read, mut server_write) = tokio::io::split(server);
        let server_fake = fake.clone();
        let task = tokio::spawn(async move {
            let mut lines = BufReader::new(server_read).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                // Uma linha de ruído antes de cada resposta: o cliente tem de ignorá-la.
                if let Some(reply) = server_fake.handle_line(&line) {
                    let _ = server_write
                        .write_all(b"aviso do processo, nao e JSON\n")
                        .await;
                    let _ = server_write
                        .write_all(format!("{reply}\n").as_bytes())
                        .await;
                }
            }
        });
        let (client_read, mut client_write) = tokio::io::split(client);
        let mut reader = BufReader::new(client_read);
        let result = session(&mut reader, &mut client_write, tool, args).await;
        drop(client_write);
        task.abort();
        result
    }

    #[tokio::test]
    async fn the_json_rpc_conversation_reads_the_first_text_and_the_error_flag() {
        let fake = std::sync::Arc::new(FakeOrbit::with(vec![item(
            1,
            2,
            "Enviar proposta",
            Some("2026-12-08"),
        )]));
        let ok = over_pipe(fake.clone(), "list_follow_ups", json!({}))
            .await
            .unwrap();
        assert!(!ok.is_error);
        assert_eq!(
            crate::orbit::dados::parse_items(&ok.text).unwrap()[0].action,
            "Enviar proposta",
            "o aviso de terceiros não vira o texto"
        );
        let bad = over_pipe(
            fake.clone(),
            "complete_follow_up",
            json!({ "id": 1, "expected_revision": 1 }),
        )
        .await
        .unwrap();
        assert!(bad.is_error && is_conflict(&bad.text));
        assert_eq!(
            fake.item(1).unwrap().status,
            "open",
            "o conflito não gravou nada"
        );
        // Só duas chamadas de ferramenta chegaram ao Orbit.
        assert_eq!(fake.calls().len(), 2);
    }

    #[tokio::test]
    async fn only_the_five_tools_leave_and_nothing_else_reaches_the_transport() {
        let fake = FakeOrbit::with(vec![item(1, 1, "a", None)]);
        for tool in [
            "add_note",
            "update_client",
            "move_opportunity_stage",
            "suggest_follow_up",
            "open",
            "get_client_timeline",
            "",
            "list_follow_ups; drop",
        ] {
            assert_eq!(
                guarded(&fake, tool, json!({})).await,
                Err(OrbitError::NotAllowed),
                "{tool}"
            );
        }
        assert!(
            fake.calls().is_empty(),
            "nenhuma chamada fora da lista chegou ao Orbit"
        );
        for tool in READ_TOOLS.iter().chain(WRITE_TOOLS) {
            assert!(is_allowed(tool));
        }
        // E a conversa recusa antes de escrever qualquer coisa no canal.
        let (a, b) = tokio::io::duplex(1024);
        let (r, mut w) = tokio::io::split(a);
        let mut reader = BufReader::new(r);
        assert_eq!(
            session(&mut reader, &mut w, "add_note", json!({})).await,
            Err(OrbitError::NotAllowed)
        );
        drop(w);
        drop(reader);
        let mut sink = String::new();
        let (mut rb, _wb) = tokio::io::split(b);
        tokio::io::AsyncReadExt::read_to_string(&mut rb, &mut sink)
            .await
            .unwrap();
        assert!(sink.is_empty(), "nada foi enviado ao processo");
    }

    #[tokio::test]
    async fn a_dead_process_or_a_bad_answer_is_offline_or_protocol_never_a_panic() {
        // O processo fecha sem responder.
        let (client, server) = tokio::io::duplex(1024);
        drop(server);
        let (r, mut w) = tokio::io::split(client);
        let mut reader = BufReader::new(r);
        assert_eq!(
            session(&mut reader, &mut w, "list_follow_ups", json!({})).await,
            Err(OrbitError::Offline)
        );
        // Responde com erro de protocolo.
        let (client, server) = tokio::io::duplex(4096);
        let (sr, mut sw) = tokio::io::split(server);
        let task = tokio::spawn(async move {
            let mut lines = BufReader::new(sr).lines();
            if let Ok(Some(_)) = lines.next_line().await {
                let _ = sw.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"error\":{\"code\":-32600,\"message\":\"x\"}}\n").await;
            }
        });
        let (r, mut w) = tokio::io::split(client);
        let mut reader = BufReader::new(r);
        assert_eq!(
            session(&mut reader, &mut w, "list_follow_ups", json!({})).await,
            Err(OrbitError::Protocol)
        );
        task.abort();
    }

    #[test]
    fn conflicts_are_told_apart_from_other_tool_errors() {
        assert!(is_conflict(
            r#"{"error":"revision_conflict","current_revision":4}"#
        ));
        assert!(is_conflict(r#"{"error":"revision_conflict_repeated"}"#));
        assert!(!is_conflict("Follow-up 9 does not exist"));
        assert!(!is_conflict(r#"{"error":"other"}"#));
    }

    #[tokio::test]
    async fn a_missing_orbit_folder_is_offline_not_a_crash() {
        let t = StdioTransport {
            root: std::env::temp_dir().join("lumen-orbit-nao-existe"),
            deno: PathBuf::from("lumen-deno-inexistente"),
        };
        assert_eq!(
            guarded(&t, "list_follow_ups", json!({})).await,
            Err(OrbitError::Offline)
        );
    }
}
