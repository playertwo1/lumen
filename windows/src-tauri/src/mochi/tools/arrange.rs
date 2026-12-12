//! Ferramenta `janelas` (M2.4): lista as janelas abertas e move, redimensiona, minimiza ou põe duas lado a lado.
//!
//! `alvo` é o número que `listar` devolveu, nunca um HWND vindo do modelo: antes de agir, a janela é conferida
//! (ainda existe e é do mesmo processo). `desfazer` volta ao estado salvo na última organização.

use std::time::Duration;

use serde_json::{json, Value};

use crate::mochi::registry::{
    Availability, ExecutionContext, RiskLevel, ToolContext, ToolDefinition, ToolError, ToolFuture,
};
use crate::mochi::sanitize::sanitize_external_text;

const SEM_DISPLAY: &str = "nenhum monitor ou janela de usuário disponível";
const ID_DESCONHECIDO: &str = "janela desconhecida; liste as janelas antes de agir";
const SUMIU: &str = "janela não existe mais; liste as janelas de novo";
const ADMIN: &str = "esta janela é de administrador; o Lumen não pode movê-la";
const NADA_DESFAZER: &str = "não há organização de janelas para desfazer";
const NAO_CONFIRMADO: &str = "a janela não ficou como o pedido";
const MESMA_JANELA: &str = "escolha duas janelas diferentes";
const MAX_LISTA: usize = 50;
const MAX_TITULO: usize = 60;
const MAX_ID: i64 = 100_000;
/// O DWM arredonda a borda: até 2 px de diferença entre o pedido e o retângulo lido.
const TOLERANCIA: i64 = 2;

/// Retângulo em pixels físicos, com os nomes do `RECT` do Windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    fn de(left: i32, top: i32, largura: i32, altura: i32) -> Self {
        Self {
            left,
            top,
            right: left + largura,
            bottom: top + altura,
        }
    }

    fn largura(self) -> i32 {
        self.right - self.left
    }

    fn altura(self) -> i32 {
        self.bottom - self.top
    }

    fn area_com(self, outro: Rect) -> i64 {
        let w = i64::from(self.right.min(outro.right) - self.left.max(outro.left)).max(0);
        let h = i64::from(self.bottom.min(outro.bottom) - self.top.max(outro.top)).max(0);
        w * h
    }
}

/// WINDOWPLACEMENT como 11 inteiros de 32 bits, na ordem do struct: [length, flags, showCmd, minX, minY,
/// maxX, maxY, normal.left, normal.top, normal.right, normal.bottom]. Assim o tipo não depende do crate `windows`.
pub(crate) type Placement = [i32; 11];

/// Janela como o sistema a mostra agora: título cru, retângulo visível e se está minimizada.
#[derive(Debug, Clone)]
pub(crate) struct Janela {
    hwnd: isize,
    pid: u32,
    titulo: String,
    minimizada: bool,
    rect: Rect,
}

/// Por que o sistema recusou a ação. Só o Windows produz as duas; fora dele o atributo evita o aviso de código morto.
#[cfg_attr(not(all(windows, not(test))), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Falha {
    Acesso,
    Sistema(String),
}

/// Janelas e monitores do sistema. Os testes usam um falso; o real só existe no Windows fora de `cfg(test)`.
pub(crate) trait WindowBackend {
    /// Janelas de usuário visíveis, com título, sem as do próprio Lumen nem a área de trabalho.
    fn janelas(&self) -> Vec<Janela>;
    /// A janela com esse HWND, ou `None` quando ela não existe mais.
    fn janela(&self, hwnd: isize) -> Option<Janela>;
    /// Área de trabalho (`rcWork`) de cada monitor, na ordem da enumeração.
    fn monitores(&self) -> Vec<Rect>;
    fn placement(&self, hwnd: isize) -> Option<Placement>;
    fn aplicar(&self, hwnd: isize, placement: &Placement) -> Result<(), Falha>;
    fn restaurar(&self, hwnd: isize);
    fn mover(&self, hwnd: isize, destino: Rect) -> Result<(), Falha>;
    fn minimizar(&self, hwnd: isize);
}

/// Operação já validada: é o que `run_with` leva às janelas.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Op {
    Listar,
    Mover {
        alvo: usize,
        x: i32,
        y: i32,
    },
    Redimensionar {
        alvo: usize,
        largura: i32,
        altura: i32,
    },
    Minimizar {
        alvo: usize,
    },
    /// 2 ou 3 janelas diferentes, da esquerda para a direita.
    LadoALado {
        alvos: Vec<usize>,
    },
    Desfazer,
}

#[derive(Debug, Clone, Copy)]
struct Ref {
    hwnd: isize,
    pid: u32,
}

struct Salvo {
    alvo: usize,
    hwnd: isize,
    pid: u32,
    placement: Placement,
}

/// Memória da ferramenta: os alvos da última listagem e o estado salvo da última organização.
#[derive(Default)]
pub(crate) struct Memoria {
    listagem: Vec<Ref>,
    desfazer: Vec<Salvo>,
}

pub fn tool() -> ToolDefinition {
    ToolDefinition {
        id: "janelas",
        description: "Lista janelas abertas; move, redimensiona, minimiza ou põe duas ou três lado a lado (alvos da esquerda para a direita); desfaz a última organização. \"Organizar as janelas para programar\": abra Codex, Claude Code e Antigravity com a ferramenta apps, liste as janelas e ponha as três lado a lado, nessa ordem.",
        input_schema: json!({
            "type": "object",
            "properties": {
                "acao": { "type": "string", "enum": ["listar", "mover", "redimensionar", "minimizar", "lado_a_lado", "desfazer"] },
                "alvo": { "type": "integer", "minimum": 0, "maximum": MAX_ID },
                "alvos": {
                    "type": "array",
                    "minItems": 2,
                    "maxItems": 3,
                    "items": { "type": "integer", "minimum": 0, "maximum": MAX_ID }
                },
                "x": { "type": "integer", "minimum": -10000, "maximum": 10000 },
                "y": { "type": "integer", "minimum": -10000, "maximum": 10000 },
                "largura": { "type": "integer", "minimum": 100, "maximum": 10000 },
                "altura": { "type": "integer", "minimum": 100, "maximum": 10000 }
            },
            "required": ["acao"],
            "additionalProperties": false
        }),
        risk: RiskLevel::Low,
        timeout: Duration::from_secs(5),
        check_availability,
        dry_run,
        execute,
        verify,
        audit_summary,
    }
}

fn check_availability(ctx: &ToolContext) -> Availability {
    if ctx.has_capability("display") {
        Availability::Available
    } else {
        Availability::Unavailable {
            reason: SEM_DISPLAY.to_string(),
        }
    }
}

/// Um inteiro do pedido dentro da faixa; fora dela, ou ausente, é recusado.
fn faixa(valor: Option<&Value>, campo: &str, min: i64, max: i64) -> Result<i64, ToolError> {
    valor
        .and_then(Value::as_i64)
        .filter(|n| (min..=max).contains(n))
        .ok_or_else(|| ToolError::InvalidInput(format!("{campo} fora da faixa de {min} a {max}")))
}

fn plano(args: &Value) -> Result<Op, ToolError> {
    let acao = args.get("acao").and_then(Value::as_str).unwrap_or_default();
    let esperados: &[&str] = match acao {
        "listar" | "desfazer" => &[],
        "mover" => &["alvo", "x", "y"],
        "redimensionar" => &["alvo", "largura", "altura"],
        "minimizar" => &["alvo"],
        "lado_a_lado" => &["alvos"],
        _ => {
            return Err(ToolError::InvalidInput(
                "ação de janelas desconhecida".into(),
            ))
        }
    };
    // Campo que falta: recusado antes de qualquer janela ser tocada. Campo de outra ação é
    // ignorado (a ação só lê os seus); recusar fazia o ChatGPT repetir o erro até o limite de passos.
    if !esperados.iter().all(|c| args.get(*c).is_some()) {
        return Err(ToolError::InvalidInput(format!(
            "{acao} aceita só estes campos: {esperados:?}"
        )));
    }
    let id = |campo: &str| faixa(args.get(campo), campo, 0, MAX_ID).map(|n| n as usize);
    let coord = |campo: &str| faixa(args.get(campo), campo, -10000, 10000).map(|n| n as i32);
    let tamanho = |campo: &str| faixa(args.get(campo), campo, 100, 10000).map(|n| n as i32);
    match acao {
        "listar" => Ok(Op::Listar),
        "desfazer" => Ok(Op::Desfazer),
        "mover" => Ok(Op::Mover {
            alvo: id("alvo")?,
            x: coord("x")?,
            y: coord("y")?,
        }),
        "redimensionar" => Ok(Op::Redimensionar {
            alvo: id("alvo")?,
            largura: tamanho("largura")?,
            altura: tamanho("altura")?,
        }),
        "minimizar" => Ok(Op::Minimizar { alvo: id("alvo")? }),
        _ => {
            let lista = args["alvos"]
                .as_array()
                .filter(|a| (2..=3).contains(&a.len()))
                .ok_or_else(|| ToolError::InvalidInput("alvos exige 2 ou 3 janelas".into()))?;
            let alvos = lista
                .iter()
                .map(|v| faixa(Some(v), "alvos", 0, MAX_ID).map(|n| n as usize))
                .collect::<Result<Vec<_>, _>>()?;
            if alvos
                .iter()
                .enumerate()
                .any(|(i, a)| alvos[..i].contains(a))
            {
                return Err(ToolError::InvalidInput(MESMA_JANELA.into()));
            }
            Ok(Op::LadoALado { alvos })
        }
    }
}

fn dry_run(args: &Value) -> Result<String, ToolError> {
    Ok(match plano(args)? {
        Op::Listar => "Listar as janelas abertas.".to_string(),
        Op::Mover { alvo, x, y } => format!("Mover a janela {alvo} para ({x}, {y})."),
        Op::Redimensionar {
            alvo,
            largura,
            altura,
        } => {
            format!("Redimensionar a janela {alvo} para {largura} por {altura}.")
        }
        Op::Minimizar { alvo } => format!("Minimizar a janela {alvo}."),
        Op::LadoALado { alvos } => {
            let nomes: Vec<String> = alvos.iter().map(usize::to_string).collect();
            let (ultima, resto) = nomes.split_last().expect("plano garante 2 ou 3 alvos");
            format!(
                "Pôr as janelas {} e {ultima} lado a lado.",
                resto.join(", ")
            )
        }
        Op::Desfazer => "Desfazer a última organização de janelas.".to_string(),
    })
}

/// `n` colunas iguais do monitor, da esquerda para a direita; a última leva os pixels que sobram da divisão.
fn colunas(trabalho: Rect, n: usize) -> Vec<Rect> {
    let n = n as i32;
    let largura = trabalho.largura() / n;
    (0..n)
        .map(|i| Rect {
            left: trabalho.left + i * largura,
            right: if i == n - 1 {
                trabalho.right
            } else {
                trabalho.left + (i + 1) * largura
            },
            ..trabalho
        })
        .collect()
}

/// Índice do monitor com maior área de interseção. Janela fora de todos cai no primeiro.
fn monitor_de(monitores: &[Rect], janela: Rect) -> usize {
    let mut melhor = (0, 0);
    for (i, m) in monitores.iter().enumerate() {
        let area = m.area_com(janela);
        if area > melhor.1 {
            melhor = (i, area);
        }
    }
    melhor.0
}

/// Estado da janela no placement: normal, maximizada ou minimizada.
fn estado(p: &Placement) -> &'static str {
    match p[2] {
        2 => "minimizada",
        3 => "maximizada",
        _ => "normal",
    }
}

fn normal(p: &Placement) -> Rect {
    Rect {
        left: p[7],
        top: p[8],
        right: p[9],
        bottom: p[10],
    }
}

fn arr(r: Rect) -> Value {
    json!([r.left, r.top, r.right, r.bottom])
}

fn pos(r: Rect) -> Value {
    json!({ "x": r.left, "y": r.top, "largura": r.largura(), "altura": r.altura() })
}

fn erro(f: Falha) -> ToolError {
    match f {
        Falha::Acesso => ToolError::ExecutionFailed(ADMIN.into()),
        Falha::Sistema(motivo) => ToolError::ExecutionFailed(motivo),
    }
}

/// A janela com esse alvo na última listagem, se ela ainda existe e é do mesmo processo.
fn atual(b: &dyn WindowBackend, r: Ref) -> Result<Janela, ToolError> {
    b.janela(r.hwnd)
        .filter(|j| j.pid == r.pid)
        .ok_or_else(|| ToolError::ExecutionFailed(SUMIU.into()))
}

fn vigente(b: &dyn WindowBackend, m: &Memoria, alvo: usize) -> Result<Ref, ToolError> {
    let r = *m
        .listagem
        .get(alvo)
        .ok_or_else(|| ToolError::ExecutionFailed(ID_DESCONHECIDO.into()))?;
    atual(b, r)?;
    Ok(r)
}

/// Confere as janelas e guarda o estado de cada uma antes de qualquer toque: é o que `desfazer` restaura.
fn organizar(
    b: &dyn WindowBackend,
    m: &mut Memoria,
    alvos: &[usize],
) -> Result<Vec<Ref>, ToolError> {
    let mut refs = Vec::with_capacity(alvos.len());
    for &alvo in alvos {
        refs.push(vigente(b, m, alvo)?);
    }
    let mut salvos = Vec::with_capacity(alvos.len());
    for (&alvo, r) in alvos.iter().zip(&refs) {
        let placement = b
            .placement(r.hwnd)
            .ok_or_else(|| ToolError::ExecutionFailed(SUMIU.into()))?;
        salvos.push(Salvo {
            alvo,
            hwnd: r.hwnd,
            pid: r.pid,
            placement,
        });
    }
    m.desfazer = salvos;
    Ok(refs)
}

/// Sai de maximizada ou minimizada, para o retângulo lido ser o normal, e devolve a janela já lida.
fn preparar(b: &dyn WindowBackend, r: Ref) -> Result<Janela, ToolError> {
    b.restaurar(r.hwnd);
    atual(b, r)
}

fn resposta(acao: &str, alvos: &[usize], pedido: Value, observado: Value) -> Value {
    json!({ "acao": acao, "alvos": alvos, "resultado": "ok", "pedido": pedido, "observado": observado })
}

fn listar(b: &dyn WindowBackend, m: &mut Memoria) -> Value {
    let monitores = b.monitores();
    let janelas: Vec<Janela> = b.janelas().into_iter().take(MAX_LISTA).collect();
    m.listagem = janelas
        .iter()
        .map(|j| Ref {
            hwnd: j.hwnd,
            pid: j.pid,
        })
        .collect();
    let itens: Vec<Value> = janelas
        .iter()
        .enumerate()
        .map(|(alvo, j)| {
            json!({
                "alvo": alvo,
                "titulo": sanitize_external_text(&j.titulo, MAX_TITULO),
                "monitor": monitor_de(&monitores, j.rect) + 1,
                "minimizada": j.minimizada,
            })
        })
        .collect();
    json!({ "acao": "listar", "janelas": itens })
}

/// Age, relê as janelas e devolve o pedido ao lado do que o sistema mostra depois.
pub(crate) fn run_with(b: &dyn WindowBackend, op: Op, m: &mut Memoria) -> Result<Value, ToolError> {
    match op {
        Op::Listar => Ok(listar(b, m)),
        Op::Mover { alvo, x, y } => {
            let r = organizar(b, m, &[alvo])?[0];
            let antes = preparar(b, r)?.rect;
            b.mover(r.hwnd, Rect::de(x, y, antes.largura(), antes.altura()))
                .map_err(erro)?;
            let depois = atual(b, r)?.rect;
            Ok(resposta(
                "mover",
                &[alvo],
                json!([{ "x": x, "y": y }]),
                json!([pos(depois)]),
            ))
        }
        Op::Redimensionar {
            alvo,
            largura,
            altura,
        } => {
            let r = organizar(b, m, &[alvo])?[0];
            let antes = preparar(b, r)?.rect;
            b.mover(r.hwnd, Rect::de(antes.left, antes.top, largura, altura))
                .map_err(erro)?;
            let depois = atual(b, r)?.rect;
            Ok(resposta(
                "redimensionar",
                &[alvo],
                json!([{ "largura": largura, "altura": altura }]),
                json!([pos(depois)]),
            ))
        }
        Op::Minimizar { alvo } => {
            let r = organizar(b, m, &[alvo])?[0];
            b.minimizar(r.hwnd);
            let minimizada = atual(b, r)?.minimizada;
            Ok(resposta(
                "minimizar",
                &[alvo],
                json!([{ "minimizada": true }]),
                json!([{ "minimizada": minimizada }]),
            ))
        }
        Op::LadoALado { alvos } => {
            let refs = organizar(b, m, &alvos)?;
            // A primeira define o monitor: as janelas vão para colunas iguais da área de trabalho dele.
            let lida = preparar(b, refs[0])?;
            for r in &refs[1..] {
                preparar(b, *r)?;
            }
            let monitores = b.monitores();
            let trabalho = *monitores
                .get(monitor_de(&monitores, lida.rect))
                .ok_or_else(|| ToolError::ExecutionFailed(SEM_DISPLAY.into()))?;
            let destinos = colunas(trabalho, refs.len());
            for (r, destino) in refs.iter().zip(&destinos) {
                b.mover(r.hwnd, *destino).map_err(erro)?;
            }
            let mut observado = Vec::with_capacity(refs.len());
            for r in &refs {
                observado.push(pos(atual(b, *r)?.rect));
            }
            Ok(resposta(
                "lado_a_lado",
                &alvos,
                Value::Array(destinos.into_iter().map(pos).collect()),
                Value::Array(observado),
            ))
        }
        Op::Desfazer => {
            if m.desfazer.is_empty() {
                return Err(ToolError::ExecutionFailed(NADA_DESFAZER.into()));
            }
            // Confere todas antes de tocar em qualquer uma: uma janela que sumiu não deixa as outras pela metade.
            for s in &m.desfazer {
                atual(
                    b,
                    Ref {
                        hwnd: s.hwnd,
                        pid: s.pid,
                    },
                )?;
            }
            let mut pedido = Vec::with_capacity(m.desfazer.len());
            let mut observado = Vec::with_capacity(m.desfazer.len());
            let mut alvos = Vec::with_capacity(m.desfazer.len());
            for s in &m.desfazer {
                b.aplicar(s.hwnd, &s.placement).map_err(erro)?;
                let agora = b
                    .placement(s.hwnd)
                    .ok_or_else(|| ToolError::ExecutionFailed(SUMIU.into()))?;
                pedido.push(
                    json!({ "estado": estado(&s.placement), "normal": arr(normal(&s.placement)) }),
                );
                observado.push(json!({ "estado": estado(&agora), "normal": arr(normal(&agora)) }));
                alvos.push(s.alvo);
            }
            // Só limpa depois do último toque: se uma janela falhar no meio, o desfazer pode ser repetido.
            m.desfazer.clear();
            Ok(resposta(
                "desfazer",
                &alvos,
                Value::Array(pedido),
                Value::Array(observado),
            ))
        }
    }
}

fn execute(args: Value, ctx: ExecutionContext) -> ToolFuture {
    Box::pin(async move {
        let op = plano(&args)?;
        if ctx.is_cancelled() {
            return Err(ToolError::Cancelled);
        }
        // As janelas são tocadas na thread do bloqueio, fora do runtime assíncrono.
        tokio::task::spawn_blocking(move || run_os(op))
            .await
            .map_err(|e| ToolError::ExecutionFailed(e.to_string()))?
    })
}

#[cfg(all(windows, not(test)))]
fn run_os(op: Op) -> Result<Value, ToolError> {
    // Memória só para esta execução do Lumen: a listagem e a organização desfeita somem ao fechar.
    static MEMORIA: std::sync::Mutex<Memoria> = std::sync::Mutex::new(Memoria {
        listagem: Vec::new(),
        desfazer: Vec::new(),
    });
    let mut m = MEMORIA
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    run_with(&win::Os, op, &mut m)
}

#[cfg(not(all(windows, not(test))))]
fn run_os(op: Op) -> Result<Value, ToolError> {
    run_with(&SemJanelas, op, &mut Memoria::default())
}

/// Fora do Windows e nos testes: não há janela nem monitor, e nada é tocado.
#[cfg(not(all(windows, not(test))))]
struct SemJanelas;

#[cfg(not(all(windows, not(test))))]
impl WindowBackend for SemJanelas {
    fn janelas(&self) -> Vec<Janela> {
        Vec::new()
    }

    fn janela(&self, _hwnd: isize) -> Option<Janela> {
        None
    }

    fn monitores(&self) -> Vec<Rect> {
        Vec::new()
    }

    fn placement(&self, _hwnd: isize) -> Option<Placement> {
        None
    }

    fn aplicar(&self, _hwnd: isize, _placement: &Placement) -> Result<(), Falha> {
        Err(Falha::Sistema(SEM_DISPLAY.into()))
    }

    fn restaurar(&self, _hwnd: isize) {}

    fn mover(&self, _hwnd: isize, _destino: Rect) -> Result<(), Falha> {
        Err(Falha::Sistema(SEM_DISPLAY.into()))
    }

    fn minimizar(&self, _hwnd: isize) {}
}

/// Há monitor e janela de usuário? Sondagem para `host::context`; nunca roda nos testes.
#[cfg(all(windows, not(test)))]
pub(crate) fn display_present() -> bool {
    !win::Os.monitores().is_empty() && !win::Os.janelas().is_empty()
}

#[cfg(not(all(windows, not(test))))]
pub(crate) fn display_present() -> bool {
    false
}

/// Confere o que `execute` leu depois de agir. Listagem não age, então passa.
fn verify(_args: &Value, output: &Value) -> Result<(), ToolError> {
    let Some(pedido) = output.get("pedido").and_then(Value::as_array) else {
        return Ok(());
    };
    let observado = output["observado"]
        .as_array()
        .map_or(&[][..], Vec::as_slice);
    let confere = |p: &Value, o: &Value| {
        p.as_object()
            .is_some_and(|campos| campos.iter().all(|(k, v)| bate(v, &o[k.as_str()])))
    };
    if pedido.len() == observado.len() && pedido.iter().zip(observado).all(|(p, o)| confere(p, o)) {
        Ok(())
    } else {
        Err(ToolError::VerificationFailed(NAO_CONFIRMADO.into()))
    }
}

/// Número com tolerância de 2 px; lista compara item a item; o resto é igualdade exata.
fn bate(pedido: &Value, observado: &Value) -> bool {
    match (pedido, observado) {
        (Value::Number(a), Value::Number(b)) => {
            matches!((a.as_i64(), b.as_i64()), (Some(x), Some(y)) if (x - y).abs() <= TOLERANCIA)
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(x, y)| bate(x, y))
        }
        _ => pedido == observado,
    }
}

fn audit_summary(_args: &Value, result: &Result<Value, ToolError>) -> String {
    let Ok(out) = result else {
        return "falha no controle de janelas".to_string();
    };
    match out["acao"].as_str() {
        Some("listar") => format!(
            "listagem de janelas ({})",
            out["janelas"].as_array().map_or(0, Vec::len)
        ),
        Some("mover") => "janela movida".to_string(),
        Some("redimensionar") => "janela redimensionada".to_string(),
        Some("minimizar") => "janela minimizada".to_string(),
        Some("lado_a_lado") => "janelas organizadas lado a lado".to_string(),
        Some("desfazer") => "organização desfeita".to_string(),
        _ => "controle de janelas".to_string(),
    }
}

#[cfg(all(windows, not(test)))]
mod win {
    use std::ffi::c_void;
    use std::mem::size_of;

    use windows::core::BOOL;
    use windows::Win32::Foundation::{E_ACCESSDENIED, HWND, LPARAM, POINT, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
    use windows::Win32::Graphics::Gdi::{
        EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetWindowPlacement, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId,
        IsIconic, IsWindow, IsZoomed, SetWindowPlacement, SetWindowPos, ShowWindow, SWP_NOACTIVATE,
        SWP_NOZORDER, SW_MINIMIZE, SW_RESTORE, WINDOWPLACEMENT, WINDOWPLACEMENT_FLAGS,
    };

    use super::{Falha, Janela, Placement, Rect, WindowBackend};
    use crate::platform::top_windows;

    pub struct Os;

    fn hwnd_de(raw: isize) -> HWND {
        HWND(raw as *mut c_void)
    }

    fn neutro(r: RECT) -> Rect {
        Rect {
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
        }
    }

    fn falha(e: windows::core::Error) -> Falha {
        if e.code() == E_ACCESSDENIED {
            Falha::Acesso
        } else {
            Falha::Sistema(format!("erro do sistema {:#010x}", e.code().0))
        }
    }

    /// Retângulo sem a borda invisível (DWM). Sem DWM, cai no retângulo da janela.
    fn visivel(h: HWND) -> Rect {
        let mut r = RECT::default();
        let dwm = unsafe {
            DwmGetWindowAttribute(
                h,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                &mut r as *mut RECT as *mut c_void,
                size_of::<RECT>() as u32,
            )
        };
        if dwm.is_err() {
            let _ = unsafe { GetWindowRect(h, &mut r) };
        }
        neutro(r)
    }

    fn classe(h: HWND) -> String {
        let mut nome = [0u16; 64];
        let len = unsafe { GetClassNameW(h, &mut nome) };
        String::from_utf16_lossy(&nome[..len.max(0) as usize])
    }

    fn ler(h: HWND) -> Option<Janela> {
        unsafe {
            if !IsWindow(Some(h)).as_bool() {
                return None;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(h, Some(&mut pid as *mut u32));
            let mut texto = [0u16; 512];
            let len = GetWindowTextW(h, &mut texto);
            Some(Janela {
                hwnd: h.0 as isize,
                pid,
                titulo: String::from_utf16_lossy(&texto[..len.max(0) as usize]),
                minimizada: IsIconic(h).as_bool(),
                rect: visivel(h),
            })
        }
    }

    impl WindowBackend for Os {
        fn janelas(&self) -> Vec<Janela> {
            let eu = std::process::id();
            top_windows()
                .into_iter()
                .filter(|(_, pid, _)| *pid != eu)
                // A área de trabalho e o Progman também são janelas de título, mas não são do usuário.
                .filter(|(h, _, _)| !matches!(classe(hwnd_de(*h)).as_str(), "Progman" | "WorkerW"))
                .filter_map(|(h, _, _)| ler(hwnd_de(h)))
                .collect()
        }

        fn janela(&self, hwnd: isize) -> Option<Janela> {
            ler(hwnd_de(hwnd))
        }

        fn monitores(&self) -> Vec<Rect> {
            unsafe extern "system" fn coleta(
                monitor: HMONITOR,
                _: HDC,
                _: *mut RECT,
                lparam: LPARAM,
            ) -> BOOL {
                let lista = unsafe { &mut *(lparam.0 as *mut Vec<Rect>) };
                let mut info = MONITORINFO {
                    cbSize: size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                if unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
                    lista.push(neutro(info.rcWork));
                }
                true.into()
            }
            let mut lista: Vec<Rect> = Vec::new();
            unsafe {
                let _ = EnumDisplayMonitors(
                    None,
                    None,
                    Some(coleta),
                    LPARAM(&mut lista as *mut Vec<Rect> as isize),
                );
            }
            lista
        }

        fn placement(&self, hwnd: isize) -> Option<Placement> {
            let mut wp = WINDOWPLACEMENT {
                length: size_of::<WINDOWPLACEMENT>() as u32,
                ..Default::default()
            };
            unsafe { GetWindowPlacement(hwnd_de(hwnd), &mut wp) }.ok()?;
            let n = wp.rcNormalPosition;
            Some([
                wp.length as i32,
                wp.flags.0 as i32,
                wp.showCmd as i32,
                wp.ptMinPosition.x,
                wp.ptMinPosition.y,
                wp.ptMaxPosition.x,
                wp.ptMaxPosition.y,
                n.left,
                n.top,
                n.right,
                n.bottom,
            ])
        }

        fn aplicar(&self, hwnd: isize, p: &Placement) -> Result<(), Falha> {
            let wp = WINDOWPLACEMENT {
                length: size_of::<WINDOWPLACEMENT>() as u32,
                flags: WINDOWPLACEMENT_FLAGS(p[1] as u32),
                showCmd: p[2] as u32,
                ptMinPosition: POINT { x: p[3], y: p[4] },
                ptMaxPosition: POINT { x: p[5], y: p[6] },
                rcNormalPosition: RECT {
                    left: p[7],
                    top: p[8],
                    right: p[9],
                    bottom: p[10],
                },
            };
            unsafe { SetWindowPlacement(hwnd_de(hwnd), &wp) }.map_err(falha)
        }

        fn restaurar(&self, hwnd: isize) {
            let h = hwnd_de(hwnd);
            unsafe {
                if IsIconic(h).as_bool() || IsZoomed(h).as_bool() {
                    let _ = ShowWindow(h, SW_RESTORE);
                }
            }
        }

        fn mover(&self, hwnd: isize, destino: Rect) -> Result<(), Falha> {
            let h = hwnd_de(hwnd);
            let mut externo = RECT::default();
            unsafe { GetWindowRect(h, &mut externo) }.map_err(falha)?;
            let vis = visivel(h);
            // SetWindowPos posiciona a janela inteira, com a borda invisível: a diferença entre as duas vira margem.
            let (esq, topo) = (vis.left - externo.left, vis.top - externo.top);
            let (dir, base) = (externo.right - vis.right, externo.bottom - vis.bottom);
            unsafe {
                SetWindowPos(
                    h,
                    None,
                    destino.left - esq,
                    destino.top - topo,
                    destino.largura() + esq + dir,
                    destino.altura() + topo + base,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                )
            }
            .map_err(falha)
        }

        fn minimizar(&self, hwnd: isize) {
            unsafe {
                let _ = ShowWindow(hwnd_de(hwnd), SW_MINIMIZE);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;
    use crate::mochi::registry::{validate_schema, ToolRegistry};

    const TELA: Rect = Rect {
        left: 0,
        top: 0,
        right: 1920,
        bottom: 1040,
    };

    /// Janelas e monitores falsos. `negadas` são as de administrador. `toques` lista cada janela tocada.
    struct Falso {
        janelas: RefCell<Vec<(Janela, Placement)>>,
        monitores: Vec<Rect>,
        negadas: Vec<isize>,
        toques: RefCell<Vec<isize>>,
    }

    fn placement_de(r: Rect) -> Placement {
        [44, 0, 1, -1, -1, -1, -1, r.left, r.top, r.right, r.bottom]
    }

    fn falsa(hwnd: isize, pid: u32, titulo: &str, rect: Rect) -> (Janela, Placement) {
        let janela = Janela {
            hwnd,
            pid,
            titulo: titulo.into(),
            minimizada: false,
            rect,
        };
        (janela, placement_de(rect))
    }

    impl Falso {
        fn com(janelas: Vec<(Janela, Placement)>) -> Self {
            Self {
                janelas: RefCell::new(janelas),
                monitores: vec![TELA],
                negadas: Vec::new(),
                toques: RefCell::new(Vec::new()),
            }
        }

        fn rect(&self, hwnd: isize) -> Rect {
            self.janela(hwnd).unwrap().rect
        }

        fn ajusta(&self, hwnd: isize, f: impl FnOnce(&mut Janela, &mut Placement)) {
            if let Some((j, p)) = self
                .janelas
                .borrow_mut()
                .iter_mut()
                .find(|(j, _)| j.hwnd == hwnd)
            {
                f(j, p);
            }
        }
    }

    impl WindowBackend for Falso {
        fn janelas(&self) -> Vec<Janela> {
            self.janelas
                .borrow()
                .iter()
                .map(|(j, _)| j.clone())
                .collect()
        }

        fn janela(&self, hwnd: isize) -> Option<Janela> {
            self.janelas
                .borrow()
                .iter()
                .find(|(j, _)| j.hwnd == hwnd)
                .map(|(j, _)| j.clone())
        }

        fn monitores(&self) -> Vec<Rect> {
            self.monitores.clone()
        }

        fn placement(&self, hwnd: isize) -> Option<Placement> {
            self.janelas
                .borrow()
                .iter()
                .find(|(j, _)| j.hwnd == hwnd)
                .map(|(_, p)| *p)
        }

        fn aplicar(&self, hwnd: isize, placement: &Placement) -> Result<(), Falha> {
            self.toques.borrow_mut().push(hwnd);
            self.ajusta(hwnd, |j, p| {
                *p = *placement;
                j.rect = normal(placement);
            });
            Ok(())
        }

        fn restaurar(&self, _hwnd: isize) {}

        fn mover(&self, hwnd: isize, destino: Rect) -> Result<(), Falha> {
            self.toques.borrow_mut().push(hwnd);
            if self.negadas.contains(&hwnd) {
                return Err(Falha::Acesso);
            }
            self.ajusta(hwnd, |j, p| {
                j.rect = destino;
                *p = placement_de(destino);
            });
            Ok(())
        }

        fn minimizar(&self, hwnd: isize) {
            self.toques.borrow_mut().push(hwnd);
            self.ajusta(hwnd, |j, _| j.minimizada = true);
        }
    }

    fn listada(f: &Falso) -> Memoria {
        let mut m = Memoria::default();
        run_with(f, Op::Listar, &mut m).unwrap();
        m
    }

    fn duas_janelas() -> Falso {
        Falso::com(vec![
            falsa(1, 10, "Editor", Rect::de(100, 100, 400, 300)),
            falsa(2, 20, "Terminal", Rect::de(600, 100, 300, 400)),
        ])
    }

    #[test]
    fn metades_de_monitor_com_origem_negativa_e_deslocada() {
        let c = colunas(
            Rect {
                left: -1920,
                top: 0,
                right: 0,
                bottom: 1080,
            },
            2,
        );
        assert_eq!(
            c[0],
            Rect {
                left: -1920,
                top: 0,
                right: -960,
                bottom: 1080
            }
        );
        assert_eq!(
            c[1],
            Rect {
                left: -960,
                top: 0,
                right: 0,
                bottom: 1080
            }
        );

        let c = colunas(
            Rect {
                left: 1920,
                top: -200,
                right: 3840,
                bottom: 880,
            },
            2,
        );
        assert_eq!(
            c[0],
            Rect {
                left: 1920,
                top: -200,
                right: 2880,
                bottom: 880
            }
        );
        assert_eq!(
            c[1],
            Rect {
                left: 2880,
                top: -200,
                right: 3840,
                bottom: 880
            }
        );
    }

    #[test]
    fn largura_impar_da_o_pixel_extra_a_direita() {
        let c = colunas(
            Rect {
                left: 0,
                top: 0,
                right: 1921,
                bottom: 1080,
            },
            2,
        );
        assert_eq!(c[0].largura(), 960);
        assert_eq!(c[1].largura(), 961);
        assert_eq!(c[1].right, 1921);
    }

    #[test]
    fn tres_colunas_cobrem_o_monitor_sem_buraco() {
        let c = colunas(
            Rect {
                left: 100,
                top: 0,
                right: 2021,
                bottom: 1040,
            },
            3,
        );
        assert_eq!(
            c.iter().map(|r| r.largura()).collect::<Vec<_>>(),
            [640, 640, 641]
        );
        assert_eq!(
            (c[0].left, c[1].left, c[2].left, c[2].right),
            (100, 740, 1380, 2021)
        );
    }

    #[test]
    fn janela_cai_no_monitor_de_maior_interseccao() {
        let monitores = [
            TELA,
            Rect {
                left: 1920,
                top: -200,
                right: 3840,
                bottom: 880,
            },
        ];
        // Corta 120 px no primeiro e 280 no segundo: fica no segundo.
        assert_eq!(monitor_de(&monitores, Rect::de(1800, 100, 400, 200)), 1);
        assert_eq!(monitor_de(&monitores, Rect::de(100, 100, 400, 200)), 0);
        // Fora de todos: cai no primeiro.
        assert_eq!(monitor_de(&monitores, Rect::de(-5000, -5000, 100, 100)), 0);
    }

    #[test]
    fn schema_recusa_alvos_fora_do_par_e_valores_fora_da_faixa() {
        let s = tool().input_schema;
        for ok in [
            json!({"acao": "lado_a_lado", "alvos": [0, 1]}),
            json!({"acao": "lado_a_lado", "alvos": [0, 1, 2]}),
            json!({"acao": "mover", "alvo": 100000, "x": -10000, "y": 10000}),
            json!({"acao": "redimensionar", "alvo": 0, "largura": 100, "altura": 10000}),
        ] {
            assert!(validate_schema(&s, &ok).is_ok(), "{ok}");
        }
        for bad in [
            json!({"acao": "lado_a_lado", "alvos": [0]}),
            json!({"acao": "lado_a_lado", "alvos": [0, 1, 2, 3]}),
            json!({"acao": "minimizar", "alvo": 100001}),
            json!({"acao": "minimizar", "alvo": -1}),
            json!({"acao": "mover", "alvo": 0, "x": 10001, "y": 0}),
            json!({"acao": "redimensionar", "alvo": 0, "largura": 99, "altura": 100}),
            json!({"acao": "minimizar", "alvo": 0, "cmd": "whoami"}),
        ] {
            assert!(
                matches!(validate_schema(&s, &bad), Err(ToolError::InvalidInput(_))),
                "{bad}"
            );
        }
    }

    #[test]
    fn dry_run_exige_os_campos_da_acao_e_recusa_os_de_outra() {
        assert!(dry_run(&json!({"acao": "mover", "alvo": 0, "x": 1})).is_err());
        assert!(
            dry_run(&json!({"acao": "mover", "alvo": 0, "x": 1, "y": 2, "largura": 300})).is_ok()
        );
        assert!(dry_run(&json!({"acao": "listar", "alvo": 0})).is_ok());
        assert!(dry_run(&json!({"acao": "lado_a_lado", "alvos": [3, 3]})).is_err());
        assert!(dry_run(&json!({"acao": "lado_a_lado", "alvos": [3, 4, 3]})).is_err());
        assert_eq!(
            dry_run(&json!({"acao": "lado_a_lado", "alvos": [5, 3, 4]})).unwrap(),
            "Pôr as janelas 5, 3 e 4 lado a lado."
        );
        assert!(dry_run(&json!({"acao": "lado_a_lado", "alvos": [3, 4], "x": 0})).is_ok());
        assert_eq!(
            dry_run(&json!({"acao": "lado_a_lado", "alvos": [3, 4]})).unwrap(),
            "Pôr as janelas 3 e 4 lado a lado."
        );
        assert_eq!(
            dry_run(&json!({"acao": "desfazer"})).unwrap(),
            "Desfazer a última organização de janelas."
        );
    }

    #[test]
    fn id_desconhecido_ou_pid_trocado_erra_sem_tocar_nas_outras() {
        let f = duas_janelas();
        let mut m = listada(&f);
        assert_eq!(
            run_with(&f, Op::LadoALado { alvos: vec![0, 5] }, &mut m),
            Err(ToolError::ExecutionFailed(ID_DESCONHECIDO.into()))
        );

        // O HWND 1 foi reaproveitado por outro processo: o pid não bate mais.
        f.ajusta(1, |j, _| j.pid = 99);
        assert_eq!(
            run_with(&f, Op::LadoALado { alvos: vec![0, 1] }, &mut m),
            Err(ToolError::ExecutionFailed(SUMIU.into()))
        );
        assert!(f.toques.borrow().is_empty());
    }

    #[test]
    fn lado_a_lado_encaixa_as_duas_e_desfazer_restaura_o_placement() {
        let f = duas_janelas();
        let mut m = listada(&f);
        let out = run_with(&f, Op::LadoALado { alvos: vec![0, 1] }, &mut m).unwrap();
        assert_eq!(
            f.rect(1),
            Rect {
                left: 0,
                top: 0,
                right: 960,
                bottom: 1040
            }
        );
        assert_eq!(
            f.rect(2),
            Rect {
                left: 960,
                top: 0,
                right: 1920,
                bottom: 1040
            }
        );
        assert!(verify(&json!({}), &out).is_ok());

        let desfeito = run_with(&f, Op::Desfazer, &mut m).unwrap();
        assert_eq!(f.rect(1), Rect::de(100, 100, 400, 300));
        assert_eq!(f.rect(2), Rect::de(600, 100, 300, 400));
        assert!(verify(&json!({}), &desfeito).is_ok());

        assert_eq!(
            run_with(&f, Op::Desfazer, &mut m),
            Err(ToolError::ExecutionFailed(NADA_DESFAZER.into()))
        );
    }

    #[test]
    fn tres_janelas_viram_tres_colunas_na_ordem_pedida_e_desfazer_volta() {
        let f = Falso::com(vec![
            falsa(1, 10, "Codex", Rect::de(100, 100, 400, 300)),
            falsa(2, 20, "Claude", Rect::de(600, 100, 300, 400)),
            falsa(3, 30, "Antigravity", Rect::de(50, 50, 800, 600)),
        ]);
        let mut m = listada(&f);
        let out = run_with(
            &f,
            Op::LadoALado {
                alvos: vec![0, 1, 2],
            },
            &mut m,
        )
        .unwrap();
        assert_eq!(
            f.rect(1),
            Rect {
                left: 0,
                top: 0,
                right: 640,
                bottom: 1040
            }
        );
        assert_eq!(
            f.rect(2),
            Rect {
                left: 640,
                top: 0,
                right: 1280,
                bottom: 1040
            }
        );
        assert_eq!(
            f.rect(3),
            Rect {
                left: 1280,
                top: 0,
                right: 1920,
                bottom: 1040
            }
        );
        assert!(verify(&json!({}), &out).is_ok());

        run_with(&f, Op::Desfazer, &mut m).unwrap();
        assert_eq!(f.rect(3), Rect::de(50, 50, 800, 600));
    }

    #[test]
    fn desfazer_com_janela_que_sumiu_erra_sem_tocar_nas_outras() {
        let f = duas_janelas();
        let mut m = listada(&f);
        run_with(&f, Op::LadoALado { alvos: vec![0, 1] }, &mut m).unwrap();
        f.janelas.borrow_mut().retain(|(j, _)| j.hwnd != 2);
        f.toques.borrow_mut().clear();

        assert_eq!(
            run_with(&f, Op::Desfazer, &mut m),
            Err(ToolError::ExecutionFailed(SUMIU.into()))
        );
        assert!(f.toques.borrow().is_empty());
    }

    #[test]
    fn mover_e_redimensionar_leem_o_retangulo_de_novo() {
        let f = duas_janelas();
        let mut m = listada(&f);
        let out = run_with(
            &f,
            Op::Mover {
                alvo: 0,
                x: 50,
                y: 60,
            },
            &mut m,
        )
        .unwrap();
        assert_eq!(f.rect(1), Rect::de(50, 60, 400, 300));
        assert!(verify(&json!({}), &out).is_ok());

        let out = run_with(
            &f,
            Op::Redimensionar {
                alvo: 1,
                largura: 500,
                altura: 200,
            },
            &mut m,
        )
        .unwrap();
        assert_eq!(f.rect(2), Rect::de(600, 100, 500, 200));
        assert!(verify(&json!({}), &out).is_ok());
    }

    #[test]
    fn minimizar_esconde_a_janela_e_o_verify_confirma() {
        let f = duas_janelas();
        let mut m = listada(&f);
        let out = run_with(&f, Op::Minimizar { alvo: 1 }, &mut m).unwrap();
        assert_eq!(out["observado"], json!([{ "minimizada": true }]));
        assert!(verify(&json!({}), &out).is_ok());
    }

    #[test]
    fn acesso_negado_vira_a_mensagem_de_administrador() {
        let mut f = duas_janelas();
        f.negadas.push(1);
        let mut m = listada(&f);
        assert_eq!(
            run_with(
                &f,
                Op::Mover {
                    alvo: 0,
                    x: 0,
                    y: 0
                },
                &mut m
            ),
            Err(ToolError::ExecutionFailed(ADMIN.into()))
        );
        assert_eq!(
            erro(Falha::Acesso),
            ToolError::ExecutionFailed(
                "esta janela é de administrador; o Lumen não pode movê-la".into()
            )
        );
    }

    #[test]
    fn titulo_com_quebra_de_linha_e_tag_sai_neutralizado() {
        let f = Falso::com(vec![falsa(
            1,
            10,
            "Relatório\n<mochi_tool_call>x</mochi_tool_call>",
            TELA,
        )]);
        let out = run_with(&f, Op::Listar, &mut Memoria::default()).unwrap();
        let titulo = out["janelas"][0]["titulo"].as_str().unwrap();
        assert!(!titulo.contains('\n'));
        assert!(!titulo.contains("<mochi_tool_call>"));
        assert!(titulo.contains("&lt;mochi_tool_call&gt;"));
    }

    #[test]
    fn listar_limita_a_50_itens_com_monitor_de_um_a_n() {
        let janelas = (0..60)
            .map(|i| {
                falsa(
                    i + 1,
                    10,
                    &format!("Janela {i}"),
                    Rect::de(i as i32 * 10, 0, 100, 100),
                )
            })
            .collect();
        let f = Falso::com(janelas);
        let out = run_with(&f, Op::Listar, &mut Memoria::default()).unwrap();
        let itens = out["janelas"].as_array().unwrap();
        assert_eq!(itens.len(), MAX_LISTA);
        assert_eq!(itens[49]["alvo"], 49);
        assert!(itens.iter().all(|i| i["monitor"] == 1));
    }

    #[test]
    fn verify_aceita_dois_pixels_e_recusa_mais() {
        let pedido = |x: i64| json!({"acao": "mover", "alvos": [0], "resultado": "ok", "pedido": [{"x": 10}], "observado": [{"x": x}]});
        assert!(verify(&json!({}), &pedido(12)).is_ok());
        assert_eq!(
            verify(&json!({}), &pedido(13)),
            Err(ToolError::VerificationFailed(NAO_CONFIRMADO.into()))
        );
        let minimizada =
            json!({"pedido": [{"minimizada": true}], "observado": [{"minimizada": false}]});
        assert!(verify(&json!({}), &minimizada).is_err());
        assert!(verify(&json!({}), &json!({"janelas": []})).is_ok());
    }

    #[test]
    fn run_os_nos_testes_nunca_alcanca_o_sistema() {
        assert_eq!(
            run_os(Op::Listar).unwrap(),
            json!({"acao": "listar", "janelas": []})
        );
        assert_eq!(
            run_os(Op::Mover {
                alvo: 0,
                x: 0,
                y: 0
            })
            .unwrap_err(),
            ToolError::ExecutionFailed(ID_DESCONHECIDO.into())
        );
        assert!(!display_present());
    }

    #[test]
    fn audit_nunca_leva_o_titulo() {
        let f = Falso::com(vec![falsa(1, 10, "Segredo do projeto", TELA)]);
        let mut m = Memoria::default();
        let listagem = run_with(&f, Op::Listar, &mut m).unwrap();
        let resumo = audit_summary(&json!({}), &Ok(listagem));
        assert_eq!(resumo, "listagem de janelas (1)");
        assert!(!resumo.contains("Segredo"));

        let movida = run_with(
            &f,
            Op::Mover {
                alvo: 0,
                x: 0,
                y: 0,
            },
            &mut m,
        )
        .unwrap();
        assert_eq!(audit_summary(&json!({}), &Ok(movida)), "janela movida");
        assert_eq!(
            audit_summary(&json!({}), &Err(ToolError::ExecutionFailed(SUMIU.into()))),
            "falha no controle de janelas"
        );
    }

    #[test]
    fn disponibilidade_depende_da_capacidade_display() {
        let registry = ToolRegistry::with_default_tools();
        assert!(registry.is_enabled("janelas"));
        assert_eq!(
            registry
                .get_if_available("janelas", &ToolContext::new())
                .unwrap_err(),
            ToolError::PrerequisiteMissing(SEM_DISPLAY.into())
        );
        let ctx = ToolContext::new().with_capability("display");
        assert!(registry.get_if_available("janelas", &ctx).is_ok());
    }
}
