// AP02 · Interesses do radar no Hub: persistência e comandos (`vigia_interesses` e
// `vigia_interesse_acao`). Liga a parte pura de `vigia::radar` (`Interesse`, `EstadoRadar`) ao disco e
// ao Hub. Não lê página, não chama rede nem modelo e não está ligada ao tick do vigia (isso fica para a
// fatia seguinte, junto com a leitura por navegador).
//
// Regras:
// - só o que o dono aceitou vira ativo: `aceitar` é a única saída de sugerido;
// - pausar e remover valem só para o que está ativo ou pausado; pausar ou remover tira da fila os avisos
//   retidos do tema, para que um tema pausado ou removido não saia depois;
// - cada interesse tem um id opaco (hash do tema sem acento e em minúsculas), e as ações mandam só o id;
// - o arquivo `proativo/radar.json` guarda o tema que o dono escreveu, as escolhas, datas e as chaves
//   em hash de `EstadoRadar`. Nenhum endereço, trecho de página ou texto de fonte vai ao disco;
// - ausente ou corrompido vira vazio; falha de gravação só registra log, sem conteúdo;
// - os comandos aceitam só a janela do Hub.

#![allow(dead_code)] // AP02: `propor_sugerido` e `adicionar_do_dono` entram com o gerador de sugestões

use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use crate::proativo::dose::{Clock, SystemClock};
use crate::proativo::estado::hash_id;
use crate::proativo::silencio::{id_do_assunto, Aviso, Prioridade};
use crate::tasks::model::fold_pt;
use crate::vigia::radar::{EstadoRadar, Interesse, MAX_VISTAS};

const ARQUIVO_RADAR: &str = "radar.json";
/// Quantos interesses o radar guarda, no máximo.
pub const MAX_INTERESSES: usize = 50;
/// Tamanho máximo de um tema, em caracteres.
pub const MAX_TEMA: usize = 80;

/// Um interesse guardado com o que o Hub mostra. O id não vai ao arquivo: sai do tema, sempre igual.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Registro {
    pub id: String,
    /// Desde quando o estado atual vale: o aceite, a pausa, a retomada ou a sugestão.
    pub desde_ms: i64,
    pub interesse: Interesse,
}

/// Os interesses e o estado do radar que a ligação guarda entre ciclos.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Radar {
    pub registros: Vec<Registro>,
    pub estado: EstadoRadar,
}

/// O id opaco de um interesse: o tema sem acento e em minúsculas, em hash.
pub fn id_do_interesse(tema: &str) -> String {
    hash_id("int", &fold_pt(tema))
}

fn tema_limpo(raw: &str) -> Result<String, String> {
    let tema = raw.trim();
    if tema.is_empty() {
        return Err("Escreva o tema que o radar deve acompanhar.".into());
    }
    if tema.chars().count() > MAX_TEMA {
        return Err(format!("O tema passa de {MAX_TEMA} caracteres."));
    }
    Ok(tema.to_string())
}

/// Quem escreveu ou sugeriu o interesse. Sugerido pelo Lumen e aceito conta como Lumen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Fonte {
    Dono,
    Lumen,
}

/// Estado de um interesse na lista do Hub.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Estado {
    Ativo,
    Pausado,
    Sugerido,
}

/// Um interesse como o Hub recebe: tema, fonte, estado e desde quando. Sem nenhum texto de página.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InteressePublico {
    pub id: String,
    pub tema: String,
    pub fonte: Fonte,
    pub estado: Estado,
    pub desde_ms: i64,
}

/// A lista que o Hub mostra. `ativos` traz também os pausados (com `estado: pausado`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListaInteresses {
    pub ativos: Vec<InteressePublico>,
    pub sugeridos: Vec<InteressePublico>,
}

/// Ação que o Hub pede sobre um interesse. `aceitar` só vale para sugerido; `pausar` e `retomar`
/// só para o que é do dono ou já foi aceito.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Acao {
    Aceitar,
    Pausar,
    Retomar,
    Remover,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PedidoInteresse {
    pub id: String,
    pub acao: Acao,
}

/// Só o que o interesse pede para ser ativo: escrito pelo dono, ou sugerido e já aceito.
fn ativo_do_dono_ou_aceito(i: &Interesse) -> bool {
    !i.sugerido || i.aceito
}

impl Radar {
    /// Interesse que o próprio dono escreveu: ativo desde `agora_ms`. Repetido (sem acento e minúsculas)
    /// devolve o id que já existe.
    pub fn adicionar_do_dono(&mut self, tema: &str, agora_ms: i64) -> Result<String, String> {
        let tema = tema_limpo(tema)?;
        self.inserir(Interesse::do_dono(&tema), agora_ms)
    }

    /// Interesse sugerido pelo Lumen: inativo até o aceite do dono.
    pub fn propor_sugerido(&mut self, tema: &str, agora_ms: i64) -> Result<String, String> {
        let tema = tema_limpo(tema)?;
        self.inserir(Interesse::sugerido(&tema), agora_ms)
    }

    fn inserir(&mut self, interesse: Interesse, agora_ms: i64) -> Result<String, String> {
        let id = id_do_interesse(&interesse.tema);
        if self.registros.iter().any(|r| r.id == id) {
            return Ok(id);
        }
        if self.registros.len() >= MAX_INTERESSES {
            return Err(
                "O radar já tem o máximo de interesses. Remova um para acrescentar outro.".into(),
            );
        }
        self.registros.push(Registro {
            id: id.clone(),
            desde_ms: agora_ms,
            interesse,
        });
        Ok(id)
    }

    /// Aplica a ação pedida. Um id que não existe, ou uma ação que o estado não permite, é recusado.
    pub fn agir(&mut self, pedido: &PedidoInteresse, agora_ms: i64) -> Result<(), String> {
        let i = self
            .registros
            .iter()
            .position(|r| r.id == pedido.id)
            .ok_or("Este interesse não existe mais.")?;
        match pedido.acao {
            Acao::Aceitar => {
                let interesse = &mut self.registros[i].interesse;
                if !interesse.sugerido || interesse.aceito {
                    return Err("Só um interesse sugerido pode ser aceito.".into());
                }
                interesse.aceitar();
                self.registros[i].desde_ms = agora_ms;
            }
            Acao::Pausar => {
                if !ativo_do_dono_ou_aceito(&self.registros[i].interesse)
                    || self.registros[i].interesse.ignorado
                {
                    return Err("Só um interesse ativo pode ser pausado.".into());
                }
                self.registros[i].interesse.ignorado = true;
                self.registros[i].desde_ms = agora_ms;
                let assunto = id_do_assunto(&self.registros[i].interesse.tema);
                self.estado.fila.retain(|a| a.assunto != assunto);
            }
            Acao::Retomar => {
                let interesse = &mut self.registros[i].interesse;
                if !interesse.ignorado || !ativo_do_dono_ou_aceito(interesse) {
                    return Err("Este interesse não está pausado.".into());
                }
                interesse.ignorado = false;
                self.registros[i].desde_ms = agora_ms;
            }
            Acao::Remover => {
                let removido = self.registros.remove(i);
                let assunto = id_do_assunto(&removido.interesse.tema);
                self.estado.fila.retain(|a| a.assunto != assunto);
            }
        }
        Ok(())
    }

    /// A visão do Hub: ativos (com os pausados) e sugeridos ainda não aceitos. Sem texto de página.
    pub fn publico(&self) -> ListaInteresses {
        let mut lista = ListaInteresses::default();
        for r in &self.registros {
            let i = &r.interesse;
            let fonte = if i.sugerido {
                Fonte::Lumen
            } else {
                Fonte::Dono
            };
            let estado = if i.sugerido && !i.aceito {
                Estado::Sugerido
            } else if i.ignorado {
                Estado::Pausado
            } else {
                Estado::Ativo
            };
            let item = InteressePublico {
                id: r.id.clone(),
                tema: i.tema.clone(),
                fonte,
                estado,
                desde_ms: r.desde_ms,
            };
            if estado == Estado::Sugerido {
                lista.sugeridos.push(item);
            } else {
                lista.ativos.push(item);
            }
        }
        lista
    }
}

// ── Disco ────────────────────────────────────────────────────────────────────

/// Interesse como vai ao disco: o tema que o dono escreveu, as escolhas e a data.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InteresseGuardado {
    tema: String,
    sugerido: bool,
    aceito: bool,
    ignorado: bool,
    desde_ms: i64,
}

/// Aviso retido como vai ao disco: só o id opaco do assunto, nunca o texto.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AvisoGuardado {
    id: String,
    assunto_id: String,
    prioridade: Prioridade,
    e_pedido_de_aprovacao: bool,
    vence_ms: Option<i64>,
    resolvido: bool,
    criado_ms: i64,
}

/// Formato do arquivo. Campo ausente vira o padrão, então um arquivo mais antigo ainda carrega.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ArquivoRadar {
    interesses: Vec<InteresseGuardado>,
    vistas: Vec<String>,
    fila: Vec<AvisoGuardado>,
}

fn aviso_guardado(a: &Aviso) -> AvisoGuardado {
    AvisoGuardado {
        id: a.id.clone(),
        // Já é o id opaco: regravar não aplica o hash outra vez, então o id fica estável.
        assunto_id: a.assunto.clone(),
        prioridade: a.prioridade,
        e_pedido_de_aprovacao: a.e_pedido_de_aprovacao,
        vence_ms: a.vence_ms,
        resolvido: a.resolvido,
        criado_ms: a.criado_ms,
    }
}

fn aviso_do_arquivo(g: AvisoGuardado) -> Aviso {
    Aviso {
        id: g.id,
        assunto: g.assunto_id,
        prioridade: g.prioridade,
        e_pedido_de_aprovacao: g.e_pedido_de_aprovacao,
        vence_ms: g.vence_ms,
        resolvido: g.resolvido,
        criado_ms: g.criado_ms,
    }
}

/// Pasta do radar: a mesma do resto do pró-ativo.
pub fn dir() -> PathBuf {
    crate::proativo::estado::dir()
}

/// Grava por um temporário e uma troca. Falha deixa o arquivo anterior intacto.
pub fn salvar_em(dir: &Path, radar: &Radar) -> bool {
    let arquivo = ArquivoRadar {
        interesses: radar
            .registros
            .iter()
            .map(|r| InteresseGuardado {
                tema: r.interesse.tema.clone(),
                sugerido: r.interesse.sugerido,
                aceito: r.interesse.aceito,
                ignorado: r.interesse.ignorado,
                desde_ms: r.desde_ms,
            })
            .collect(),
        vistas: radar.estado.vistas.clone(),
        fila: radar.estado.fila.iter().map(aviso_guardado).collect(),
    };
    serde_json::to_vec(&arquivo)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join(ARQUIVO_RADAR), &bytes))
        .is_ok()
}

/// Lê o radar. Ausente ou corrompido vira vazio. Um tema vazio, repetido ou além do limite sai na carga.
pub fn carregar_de(dir: &Path) -> Radar {
    let lido: ArquivoRadar = std::fs::read(dir.join(ARQUIVO_RADAR))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let mut registros: Vec<Registro> = Vec::new();
    for g in lido.interesses {
        let tema = g.tema.trim().to_string();
        if tema.is_empty() || tema.chars().count() > MAX_TEMA || registros.len() >= MAX_INTERESSES {
            continue;
        }
        let id = id_do_interesse(&tema);
        if registros.iter().any(|r| r.id == id) {
            continue;
        }
        registros.push(Registro {
            id,
            desde_ms: g.desde_ms,
            interesse: Interesse {
                tema,
                sugerido: g.sugerido,
                aceito: g.aceito,
                ignorado: g.ignorado,
            },
        });
    }
    let mut vistas = lido.vistas;
    if vistas.len() > MAX_VISTAS {
        let excedente = vistas.len() - MAX_VISTAS;
        vistas.drain(..excedente);
    }
    Radar {
        registros,
        estado: EstadoRadar {
            vistas,
            fila: lido.fila.into_iter().map(aviso_do_arquivo).collect(),
        },
    }
}

// ── Ligação ao app ───────────────────────────────────────────────────────────
//
// O radar muda só por `agir`, dentro da trava. Cada mudança gera uma foto, que vai a um gravador
// único: uma thread que escreve na ordem de chegada, então a última mudança é a que fica no disco.

/// O que vai ao disco: a foto do radar no instante da mudança.
#[derive(Debug)]
struct Foto {
    dir: PathBuf,
    radar: Radar,
}

/// Gravador único. Se a thread não puder subir, `GRAVADOR` fica vazio e cada foto vira registro de
/// falha, sem afetar o resto do app.
static GRAVADOR: LazyLock<Option<Sender<Foto>>> = LazyLock::new(|| {
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new()
        .name("proativo-radar".into())
        .spawn(move || laco_de_gravacao(rx))
        .ok()
        .map(|_| tx)
});

fn laco_de_gravacao(rx: Receiver<Foto>) {
    for foto in rx {
        if !salvar_em(&foto.dir, &foto.radar) {
            registrar_falha();
        }
    }
}

fn registrar_falha() {
    crate::log::line("vigia: não foi possível gravar os interesses do radar");
}

fn enviar_para_gravacao(foto: Foto) {
    let enviada = GRAVADOR.as_ref().is_some_and(|tx| tx.send(foto).is_ok());
    if !enviada {
        registrar_falha();
    }
}

/// Estado do radar no app. A trava é folha: nunca se toma outra trava com ela segura.
static RADAR: LazyLock<Mutex<Radar>> = LazyLock::new(|| Mutex::new(carregar_de(&dir())));

fn trancar() -> MutexGuard<'static, Radar> {
    RADAR.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Carrega os interesses salvos. Chamado uma vez na partida (`setup` do app), antes de qualquer pedido.
pub fn carregar_na_partida() {
    LazyLock::force(&RADAR);
}

/// Lista de interesses para o Hub. Só o Hub chega aqui.
#[tauri::command]
pub fn vigia_interesses(window: WebviewWindow) -> Result<ListaInteresses, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(trancar().publico())
}

/// Aceita, pausa, retoma ou remove um interesse. Devolve a lista depois da mudança.
#[tauri::command]
pub fn vigia_interesse_acao(
    window: WebviewWindow,
    pedido: PedidoInteresse,
) -> Result<ListaInteresses, String> {
    crate::window_guard::only_hub(&window)?;
    let agora = SystemClock.now_ms();
    let mut radar = trancar();
    radar.agir(&pedido, agora)?;
    // A foto vai ao gravador com a trava ainda segura: a última mudança é a que fica no disco.
    enviar_para_gravacao(Foto {
        dir: dir(),
        radar: radar.clone(),
    });
    Ok(radar.publico())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEMA: &str = "Lançamento do Parser";
    const AGORA: i64 = 1_800_000_000_000;

    fn pasta(nome: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-radar-interesses-{nome}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn pedido(id: &str, acao: Acao) -> PedidoInteresse {
        PedidoInteresse {
            id: id.into(),
            acao,
        }
    }

    fn aviso_do_tema(id: &str, tema: &str) -> Aviso {
        Aviso {
            id: id.into(),
            assunto: id_do_assunto(tema),
            prioridade: Prioridade::Media,
            e_pedido_de_aprovacao: false,
            vence_ms: None,
            resolvido: false,
            criado_ms: AGORA,
        }
    }

    #[test]
    fn ida_e_volta_preserva_interesses_escolhas_vistas_e_fila() {
        let dir = pasta("ida-volta");
        let mut r = Radar::default();
        let dono = r.adicionar_do_dono(TEMA, AGORA).unwrap();
        let sugerido = r
            .propor_sugerido("Versão nova do Parser", AGORA + 1)
            .unwrap();
        r.agir(&pedido(&dono, Acao::Pausar), AGORA + 2).unwrap();
        r.agir(&pedido(&sugerido, Acao::Aceitar), AGORA + 3)
            .unwrap();
        r.estado.vistas.push(hash_id("rad", "troca-1"));
        r.estado
            .fila
            .push(aviso_do_tema(&hash_id("rad", "troca-1"), TEMA));
        assert!(salvar_em(&dir, &r));
        let volta = carregar_de(&dir);
        assert_eq!(volta, r);
        assert_eq!(volta.publico(), r.publico());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn arquivo_ausente_ou_corrompido_vira_vazio() {
        let dir = pasta("ausente");
        assert_eq!(carregar_de(&dir), Radar::default());
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(ARQUIVO_RADAR), b"{ isto nao e json").unwrap();
        assert_eq!(carregar_de(&dir), Radar::default());
        // Formato de outro tipo também vira vazio, sem derrubar a carga.
        std::fs::write(dir.join(ARQUIVO_RADAR), br#"{"interesses":"nao-e-lista"}"#).unwrap();
        assert_eq!(carregar_de(&dir), Radar::default());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn carga_descarta_tema_vazio_repetido_e_grande_demais() {
        let dir = pasta("carga-ruim");
        std::fs::create_dir_all(&dir).unwrap();
        let grande = "x".repeat(MAX_TEMA + 1);
        let arquivo = format!(
            r#"{{"interesses":[
                {{"tema":"   ","sugerido":false,"aceito":true,"ignorado":false,"desdeMs":1}},
                {{"tema":"{grande}","sugerido":false,"aceito":true,"ignorado":false,"desdeMs":1}},
                {{"tema":"Lançamento do Parser","sugerido":false,"aceito":true,"ignorado":false,"desdeMs":1}},
                {{"tema":"lancamento do parser","sugerido":false,"aceito":true,"ignorado":false,"desdeMs":2}}
            ]}}"#
        );
        std::fs::write(dir.join(ARQUIVO_RADAR), arquivo).unwrap();
        let r = carregar_de(&dir);
        assert_eq!(r.registros.len(), 1);
        assert_eq!(r.registros[0].desde_ms, 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn aceitar_muda_sugerido_para_ativo_e_nao_repete() {
        let mut r = Radar::default();
        let id = r.propor_sugerido("Versão nova do Parser", AGORA).unwrap();
        let antes = r.publico();
        assert!(antes.ativos.is_empty());
        assert_eq!(antes.sugeridos.len(), 1);
        assert_eq!(antes.sugeridos[0].estado, Estado::Sugerido);
        assert_eq!(antes.sugeridos[0].fonte, Fonte::Lumen);
        // Sugerido não ativa sem o aceite, e não pode ser pausado.
        assert!(!r.registros[0].interesse.ativo());
        assert!(r.agir(&pedido(&id, Acao::Pausar), AGORA + 1).is_err());

        r.agir(&pedido(&id, Acao::Aceitar), AGORA + 2).unwrap();
        let depois = r.publico();
        assert!(depois.sugeridos.is_empty());
        assert_eq!(depois.ativos.len(), 1);
        assert_eq!(depois.ativos[0].estado, Estado::Ativo);
        assert_eq!(depois.ativos[0].fonte, Fonte::Lumen);
        assert_eq!(depois.ativos[0].desde_ms, AGORA + 2);
        assert!(r.registros[0].interesse.ativo());
        // Aceitar de novo, ou aceitar o que já é do dono, é recusado.
        assert!(r.agir(&pedido(&id, Acao::Aceitar), AGORA + 3).is_err());
        let dono = r.adicionar_do_dono("Outro tema", AGORA).unwrap();
        assert!(r.agir(&pedido(&dono, Acao::Aceitar), AGORA).is_err());
    }

    #[test]
    fn pausar_tira_da_fila_e_retomar_volta_a_ativo() {
        let mut r = Radar::default();
        let id = r.adicionar_do_dono(TEMA, AGORA).unwrap();
        let outro = r.adicionar_do_dono("Outro tema", AGORA).unwrap();
        r.estado.fila.push(aviso_do_tema("rad-a", TEMA));
        r.estado.fila.push(aviso_do_tema("rad-b", "Outro tema"));

        r.agir(&pedido(&id, Acao::Pausar), AGORA + 5).unwrap();
        let lista = r.publico();
        assert_eq!(lista.ativos.len(), 2);
        let pausado = lista.ativos.iter().find(|i| i.id == id).unwrap();
        assert_eq!(pausado.estado, Estado::Pausado);
        assert_eq!(pausado.desde_ms, AGORA + 5);
        assert!(!r.registros[0].interesse.ativo());
        // Só o aviso do tema pausado sai da fila.
        assert_eq!(r.estado.fila.len(), 1);
        assert_eq!(r.estado.fila[0].id, "rad-b");

        // Pausar de novo, ou retomar o que não está pausado, é recusado.
        assert!(r.agir(&pedido(&id, Acao::Pausar), AGORA + 6).is_err());
        assert!(r.agir(&pedido(&outro, Acao::Retomar), AGORA + 6).is_err());

        r.agir(&pedido(&id, Acao::Retomar), AGORA + 7).unwrap();
        let volta = r.publico();
        let retomado = volta.ativos.iter().find(|i| i.id == id).unwrap();
        assert_eq!(retomado.estado, Estado::Ativo);
        assert!(r.registros[0].interesse.ativo());
    }

    #[test]
    fn remover_some_da_lista_e_tira_os_avisos_do_tema() {
        let mut r = Radar::default();
        let id = r.adicionar_do_dono(TEMA, AGORA).unwrap();
        let outro = r.adicionar_do_dono("Outro tema", AGORA).unwrap();
        r.estado.fila.push(aviso_do_tema("rad-a", TEMA));
        r.estado.fila.push(aviso_do_tema("rad-b", "Outro tema"));

        r.agir(&pedido(&id, Acao::Remover), AGORA + 1).unwrap();
        let lista = r.publico();
        assert_eq!(lista.ativos.len(), 1);
        assert_eq!(lista.ativos[0].id, outro);
        assert_eq!(r.estado.fila.len(), 1);
        // Id que já não existe: recusado, sem mexer no resto.
        assert_eq!(
            r.agir(&pedido(&id, Acao::Remover), AGORA + 2),
            Err("Este interesse não existe mais.".into())
        );
        assert_eq!(r.registros.len(), 1);
    }

    #[test]
    fn tema_repetido_sem_acento_reusa_o_mesmo_id_e_tema_invalido_e_recusado() {
        let mut r = Radar::default();
        let a = r.adicionar_do_dono("Lançamento do Parser", AGORA).unwrap();
        let b = r
            .adicionar_do_dono("  lancamento do parser  ", AGORA + 1)
            .unwrap();
        assert_eq!(a, b);
        assert_eq!(r.registros.len(), 1);
        assert!(r.adicionar_do_dono("   ", AGORA).is_err());
        assert!(r
            .adicionar_do_dono(&"x".repeat(MAX_TEMA + 1), AGORA)
            .is_err());
        assert_eq!(r.registros.len(), 1);
    }

    #[test]
    fn o_arquivo_nao_guarda_conteudo_de_pagina_nem_endereco() {
        let dir = pasta("sem-conteudo");
        let mut r = Radar::default();
        let id = r.adicionar_do_dono(TEMA, AGORA).unwrap();
        r.estado.vistas.push(hash_id("rad", "versao-1|versao-2"));
        r.agir(&pedido(&id, Acao::Pausar), AGORA + 1).unwrap();
        r.agir(&pedido(&id, Acao::Retomar), AGORA + 2).unwrap();
        // Depois de retomar, um aviso retido do tema volta a existir: o arquivo guarda só o id dele.
        r.estado
            .fila
            .push(aviso_do_tema(&hash_id("rad", "versao-1|versao-2"), TEMA));
        assert!(salvar_em(&dir, &r));
        let raw = std::fs::read_to_string(dir.join(ARQUIVO_RADAR)).unwrap();
        // Texto de página e endereço nunca entram; a fila e as vistas guardam só ids em hash.
        assert!(!raw.contains("Versão 2.0") && !raw.contains("http") && !raw.contains('@'));
        assert!(raw.contains("as-") && raw.contains("rad-"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn comandos_so_atendem_o_hub_e_estao_registrados() {
        let lib = include_str!("../lib.rs");
        assert!(lib.contains("vigia::interesses::vigia_interesses"));
        assert!(lib.contains("vigia::interesses::vigia_interesse_acao"));
        assert!(lib.contains("vigia::interesses::carregar_na_partida()"));
        let code = include_str!("interesses.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert_eq!(
            code.matches("crate::window_guard::only_hub(&window)?;")
                .count(),
            2,
            "os dois comandos só atendem o Hub"
        );
    }
}
