// AP02 · Interesses do radar no Hub: persistência e comandos (`vigia_interesses`, `vigia_interesse_criar`
// e `vigia_interesse_acao`). Liga a parte pura de `vigia::radar` (`Interesse`, `EstadoRadar`) ao disco e
// ao Hub. Não lê página, não chama rede nem modelo e não está ligada ao tick do vigia (isso fica para a
// fatia seguinte, junto com a leitura por navegador).
//
// Regras:
// - só o que o dono aceitou vira ativo: `aceitar` e `recusar` são as duas saídas de sugerido;
// - recusar um sugerido guarda só o seu id (hash) na lista `recusados`, sem o tema; uma sugestão futura
//   com o mesmo id é ignorada; criar à mão o mesmo tema tira o id da lista;
// - criar pelo dono nasce ativo e não repete um tema que já está no radar (sem acento e em minúsculas);
// - pausar e remover valem só para o que está ativo ou pausado; pausar ou remover tira da fila os avisos
//   retidos do tema, para que um tema pausado ou removido não saia depois;
// - cada interesse tem um id opaco (hash do tema sem acento e em minúsculas), e as ações mandam só o id;
// - o arquivo `proativo/radar.json` guarda o tema que o dono escreveu, as escolhas, datas, os ids
//   recusados e as chaves em hash de `EstadoRadar`. Nenhum endereço, trecho de página ou texto de fonte
//   vai ao disco;
// - ausente ou corrompido vira vazio; falha de gravação só registra log, sem conteúdo;
// - os comandos aceitam só a janela do Hub.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, WebviewWindow};

use crate::agenda::plano::Quiet;
use crate::i18n::{t, tf};
use crate::proativo::dose::{Clock, Doser, SystemClock};
use crate::proativo::estado::hash_id;
use crate::proativo::silencio::{id_do_assunto, Aviso, Contexto, Modos, Prioridade};
use crate::text_fold::fold_pt_trimmed;
use crate::vigia::radar::{
    avaliar as avaliar_radar, finalizar_lote as finalizar_lote_radar,
    preparar_lote_com_preferencia as preparar_lote_radar_com_preferencia,
    soltar_com_preferencia as soltar_radar_com_preferencia, Ambiente, Desfecho, EstadoRadar,
    Interesse, LoteRadar, Motivo, Mudanca, MAX_VISTAS,
};
use crate::web::radar::{ClasseFonte, Resultado};

const ARQUIVO_RADAR: &str = "radar.json";
/// Quantos interesses o radar guarda, no máximo.
pub const MAX_INTERESSES: usize = 50;
/// Quantas sugestões pendentes (aguardando aceite ou recusa) o minerador local mantém, no máximo.
pub const MAX_SUGESTOES_PENDENTES: usize = 3;
/// Número mínimo de ocorrências distintas entre sinais locais para sugerir um tema.
pub const LIMIAR_RECORRENCIA_SUGESTAO: usize = 2;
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

/// Os interesses e o estado do radar que a ligação guarda entre ciclos. `recusados` guarda só os ids
/// (hash) dos sugeridos que o dono recusou: nem o tema, nem o texto, vão a esta lista.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Radar {
    pub registros: Vec<Registro>,
    pub recusados: Vec<String>,
    pub estado: EstadoRadar,
}

/// O id opaco de um interesse: o tema sem acento e em minúsculas, em hash.
pub fn id_do_interesse(tema: &str) -> String {
    hash_id("int", &fold_pt_trimmed(tema))
}

fn tema_limpo(raw: &str) -> Result<String, String> {
    let tema = raw.trim();
    if tema.is_empty() {
        return Err(t("Write the topic the radar should follow."));
    }
    if tema.chars().count() > MAX_TEMA {
        return Err(tf(
            "The topic is longer than {max} characters.",
            &[("max", &MAX_TEMA.to_string())],
        ));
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

/// Ação que o Hub pede sobre um interesse. `aceitar` e `recusar` só valem para sugerido; `pausar` e
/// `retomar` só para o que é do dono ou já foi aceito; `corrigir` vale para sugerido ou ativo.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Acao {
    Aceitar,
    Recusar,
    Pausar,
    Retomar,
    Remover,
    Corrigir,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PedidoInteresse {
    pub id: String,
    pub acao: Acao,
    #[serde(default)]
    pub novo_tema: Option<String>,
}

/// Só o que o interesse pede para ser ativo: escrito pelo dono, ou sugerido e já aceito.
fn ativo_do_dono_ou_aceito(i: &Interesse) -> bool {
    !i.sugerido || i.aceito
}

impl Radar {
    /// Interesse que o próprio dono escreveu: ativo desde `agora_ms`. Tema vazio, longo, repetido (sem
    /// acento e minúsculas) ou além do limite é recusado. Criar à mão libera o id se ele foi recusado.
    pub fn adicionar_do_dono(&mut self, tema: &str, agora_ms: i64) -> Result<String, String> {
        let tema = tema_limpo(tema)?;
        let id = id_do_interesse(&tema);
        if self.registros.iter().any(|r| r.id == id) {
            return Err(t("This topic is already on the radar."));
        }
        let id = self.inserir(Interesse::do_dono(&tema), agora_ms)?;
        self.recusados.retain(|r| *r != id);
        Ok(id)
    }

    /// Interesse sugerido pelo Lumen: inativo até o aceite do dono. Um id recusado é ignorado
    /// (devolve `None`); um id que já está na lista devolve esse mesmo id.
    pub fn propor_sugerido(&mut self, tema: &str, agora_ms: i64) -> Result<Option<String>, String> {
        let tema = tema_limpo(tema)?;
        let id = id_do_interesse(&tema);
        if self.recusados.contains(&id) {
            return Ok(None);
        }
        if self.registros.iter().any(|r| r.id == id) {
            return Ok(Some(id));
        }
        self.inserir(Interesse::sugerido(&tema), agora_ms).map(Some)
    }

    fn inserir(&mut self, interesse: Interesse, agora_ms: i64) -> Result<String, String> {
        if self.registros.len() >= MAX_INTERESSES {
            return Err(t(
                "The radar already has the maximum of interests. Remove one to add another.",
            ));
        }
        let id = id_do_interesse(&interesse.tema);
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
            .ok_or_else(|| t("This interest no longer exists."))?;
        match pedido.acao {
            Acao::Aceitar => {
                let interesse = &mut self.registros[i].interesse;
                if !interesse.sugerido || interesse.aceito {
                    return Err(t("Only a suggested interest can be accepted."));
                }
                interesse.aceitar();
                self.registros[i].desde_ms = agora_ms;
            }
            Acao::Recusar => {
                let interesse = &self.registros[i].interesse;
                if !interesse.sugerido || interesse.aceito {
                    return Err(t("Only a suggested interest can be declined."));
                }
                let assunto = id_do_assunto(&interesse.tema);
                let recusado = self.registros.remove(i);
                // Só o id entra na lista: o tema sai com o registro.
                if !self.recusados.contains(&recusado.id) {
                    self.recusados.push(recusado.id);
                }
                self.estado.fila.retain(|a| a.assunto != assunto);
            }
            Acao::Pausar => {
                if !ativo_do_dono_ou_aceito(&self.registros[i].interesse)
                    || self.registros[i].interesse.ignorado
                {
                    return Err(t("Only an active interest can be paused."));
                }
                self.registros[i].interesse.ignorado = true;
                self.registros[i].desde_ms = agora_ms;
                let assunto = id_do_assunto(&self.registros[i].interesse.tema);
                self.estado.fila.retain(|a| a.assunto != assunto);
            }
            Acao::Retomar => {
                let interesse = &mut self.registros[i].interesse;
                if !interesse.ignorado || !ativo_do_dono_ou_aceito(interesse) {
                    return Err(t("This interest is not paused."));
                }
                interesse.ignorado = false;
                self.registros[i].desde_ms = agora_ms;
            }
            Acao::Remover => {
                let removido = self.registros.remove(i);
                let assunto = id_do_assunto(&removido.interesse.tema);
                self.estado.fila.retain(|a| a.assunto != assunto);
            }
            Acao::Corrigir => {
                if self.registros[i].interesse.ignorado {
                    return Err("Retome o interesse antes de corrigir o tema.".to_string());
                }
                let novo_tema = tema_limpo(pedido.novo_tema.as_deref().unwrap_or(""))?;
                let novo_id = id_do_interesse(&novo_tema);
                if self.registros.iter().any(|r| r.id == novo_id) {
                    return Err(t("This topic is already on the radar."));
                }
                let antigo_id = self.registros[i].id.clone();
                let antigo_assunto = id_do_assunto(&self.registros[i].interesse.tema);
                self.registros[i] = Registro {
                    id: novo_id.clone(),
                    desde_ms: agora_ms,
                    interesse: Interesse::do_dono(&novo_tema),
                };
                if !self.recusados.contains(&antigo_id) {
                    self.recusados.push(antigo_id);
                }
                self.recusados.retain(|r| *r != novo_id);
                self.estado.fila.retain(|a| a.assunto != antigo_assunto);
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

    /// Tema legível de um interesse pelo id opaco.
    pub fn tema_por_id(&self, id: &str) -> Option<&str> {
        self.registros
            .iter()
            .find(|r| r.id == id)
            .map(|r| r.interesse.tema.as_str())
    }

    /// Id do interesse cujo assunto (`id_do_assunto`) bate com `assunto_id`.
    pub fn id_por_assunto(&self, assunto_id: &str) -> Option<String> {
        self.registros
            .iter()
            .find(|r| id_do_assunto(&r.interesse.tema) == assunto_id)
            .map(|r| r.id.clone())
    }

    /// Avalia uma mudança de fonte encaminhando a preferência inferida pela política local.
    #[allow(clippy::too_many_arguments)]
    pub fn avaliar_mudanca_com_preferencia(
        &mut self,
        fonte_id: &str,
        interesse_id: &str,
        classe: ClasseFonte,
        isolada: bool,
        resultado: &Resultado,
        modos: &Modos,
        contexto: Contexto,
        agora_ms: i64,
        minuto_do_dia: u32,
        preferencia_inferida_permite: Option<bool>,
    ) -> Desfecho {
        let Some(tema) = self.tema_por_id(interesse_id).map(str::to_string) else {
            return Desfecho::Ignorado(Motivo::SemInteresseAtivo);
        };
        let interesses: Vec<Interesse> =
            self.registros.iter().map(|r| r.interesse.clone()).collect();
        let amb = Ambiente {
            interesses: &interesses,
            modos,
            contexto,
            agora_ms,
            minuto_do_dia,
            preferencia_inferida_permite,
        };
        let m = Mudanca {
            fonte: fonte_id,
            classe,
            isolada,
            tema: &tema,
            resultado,
        };
        avaliar_radar(&mut self.estado, &m, &amb)
    }

    /// Drena a fila do radar consultando a preferência inferida pela política local para cada
    /// `alvo_opaco` canônico na fila.
    #[allow(clippy::too_many_arguments)]
    pub fn soltar_avisos_com_preferencia<F>(
        &mut self,
        doser: &mut Doser,
        modos: &Modos,
        contexto: Contexto,
        agora_ms: i64,
        minuto_do_dia: u32,
        zone: &str,
        quiet: Quiet,
        preferencia_para_alvo: F,
    ) -> Vec<(String, String, Option<String>)>
    where
        F: FnMut(Option<&str>) -> Option<bool>,
    {
        if self.estado.fila.is_empty() {
            return Vec::new();
        }
        let avisos: Vec<(String, String, Option<String>)> = self
            .estado
            .fila
            .iter()
            .map(|a| (a.id.clone(), a.assunto.clone(), a.alvo_opaco.clone()))
            .collect();
        let interesses: Vec<Interesse> =
            self.registros.iter().map(|r| r.interesse.clone()).collect();
        let amb = Ambiente {
            interesses: &interesses,
            modos,
            contexto,
            agora_ms,
            minuto_do_dia,
            preferencia_inferida_permite: None,
        };
        let saem = soltar_radar_com_preferencia(
            &mut self.estado,
            doser,
            &amb,
            zone,
            quiet,
            preferencia_para_alvo,
        );
        saem.into_iter()
            .filter_map(|chave| {
                avisos
                    .iter()
                    .find(|(id, _, _)| *id == chave)
                    .map(|(_, assunto, alvo)| (chave, assunto.clone(), alvo.clone()))
            })
            .collect()
    }

    /// Reavalia o silêncio da fila do radar e separa os avisos elegíveis (`Veredito::Entregar`)
    /// para compor o mesmo lote de `Doser::release` do ciclo periódico do vigia.
    pub fn preparar_lote_com_preferencia<F>(
        &mut self,
        modos: &Modos,
        contexto: Contexto,
        agora_ms: i64,
        minuto_do_dia: u32,
        preferencia_para_alvo: F,
    ) -> LoteRadar
    where
        F: FnMut(Option<&str>) -> Option<bool>,
    {
        if self.estado.fila.is_empty() {
            return LoteRadar::default();
        }
        let interesses: Vec<Interesse> =
            self.registros.iter().map(|r| r.interesse.clone()).collect();
        let amb = Ambiente {
            interesses: &interesses,
            modos,
            contexto,
            agora_ms,
            minuto_do_dia,
            preferencia_inferida_permite: None,
        };
        preparar_lote_radar_com_preferencia(&mut self.estado, &amb, preferencia_para_alvo)
    }

    /// Conclui o lote preparado após `Doser::release`, reenfileirando os avisos segurados e
    /// devolvendo `(id, assunto, alvo_opaco)` dos avisos efetivamente soltos.
    pub fn concluir_lote(
        &mut self,
        lote: LoteRadar,
        soltos: &[&str],
    ) -> Vec<(String, String, Option<String>)> {
        finalizar_lote_radar(&mut self.estado, lote, soltos)
            .into_iter()
            .map(|a| (a.id, a.assunto, a.alvo_opaco))
            .collect()
    }
}

// ── Minerador determinístico de temas (zero LLM, 100 % local) ───────────────

/// Sinais locais em memória para descoberta determinística de temas recorrentes do radar.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SinaisSugestao {
    /// Títulos curtos de notas prontas do Anotador (`notes::proactive_cues`).
    pub notas: Vec<String>,
    /// Textos de tarefas abertas (`tasks`).
    pub tarefas: Vec<String>,
    /// Sujeitos confirmados da memória pessoal (`proativo::memoria`).
    pub memorias: Vec<String>,
}

const STOPWORDS_SUGESTAO: &[&str] = &[
    // pt-BR funcionais e genéricas de agenda/trabalho
    "acompanhamento",
    "agenda",
    "agora",
    "ainda",
    "alinhamento",
    "amanha",
    "antes",
    "apos",
    "arquivo",
    "assunto",
    "atualizacao",
    "atualizar",
    "aviso",
    "casa",
    "chamada",
    "cliente",
    "clientes",
    "coisa",
    "coisas",
    "como",
    "compromisso",
    "conferir",
    "conversa",
    "criar",
    "das",
    "definir",
    "depois",
    "desta",
    "deste",
    "dia",
    "dias",
    "documento",
    "dos",
    "email",
    "emails",
    "entre",
    "enviar",
    "equipe",
    "essa",
    "esse",
    "esta",
    "estar",
    "este",
    "falar",
    "fazer",
    "fechar",
    "final",
    "geral",
    "hoje",
    "hora",
    "horas",
    "isso",
    "isto",
    "item",
    "itens",
    "lista",
    "mais",
    "mandar",
    "mensagem",
    "mensagens",
    "mes",
    "minha",
    "muito",
    "nada",
    "nao",
    "nota",
    "notas",
    "nova",
    "novo",
    "ontem",
    "para",
    "parte",
    "pauta",
    "pedir",
    "pelo",
    "pela",
    "pendencia",
    "pendente",
    "pessoa",
    "plano",
    "pode",
    "ponto",
    "pontos",
    "porque",
    "prazo",
    "precisa",
    "projeto",
    "proximo",
    "proximos",
    "qual",
    "quando",
    "quem",
    "quero",
    "responder",
    "reuniao",
    "reunioes",
    "revisao",
    "revisar",
    "semana",
    "semanal",
    "sempre",
    "sera",
    "sobre",
    "tarefa",
    "tarefas",
    "tema",
    "tempo",
    "teste",
    "testes",
    "time",
    "todos",
    "trabalho",
    "tudo",
    "uma",
    "umas",
    "uns",
    "usar",
    "vamos",
    "verificar",
    "voce",
    // EN genéricas comuns em notas técnicas
    "about",
    "action",
    "after",
    "before",
    "call",
    "check",
    "daily",
    "follow",
    "followup",
    "from",
    "have",
    "meeting",
    "next",
    "note",
    "notes",
    "plan",
    "project",
    "review",
    "status",
    "sync",
    "task",
    "tasks",
    "team",
    "that",
    "this",
    "today",
    "todo",
    "update",
    "week",
    "weekly",
    "with",
    "work",
];

fn e_stopword_sugestao(folded: &str) -> bool {
    STOPWORDS_SUGESTAO.contains(&folded)
}

fn limpar_frase_candidata(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    cleaned
        .trim_matches(|c: char| !c.is_alphanumeric())
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn tokenizar_sinal(raw: &str) -> Vec<(String, String)> {
    raw.split(|c: char| !(c.is_alphanumeric() || c == '-'))
        .filter_map(|tok| {
            let trimmed = tok.trim_matches('-');
            if trimmed.chars().count() < 3 {
                return None;
            }
            if trimmed.chars().all(|c| c.is_ascii_digit() || c == '-') {
                return None;
            }
            let folded = fold_pt_trimmed(trimmed);
            if folded.chars().count() < 3 || e_stopword_sugestao(&folded) {
                return None;
            }
            Some((folded, trimmed.to_string()))
        })
        .collect()
}

/// Minera candidatos a temas recorrentes a partir de sinais locais em memória e chama
/// `Radar::propor_sugerido`, respeitando modo privado, `MAX_INTERESSES`, `recusados` e o teto
/// de `MAX_SUGESTOES_PENDENTES` sugestões aguardando decisão. Devolve quantas sugestões novas
/// foram adicionadas.
pub fn minerar_e_propor_sugestoes(
    radar: &mut Radar,
    sinais: &SinaisSugestao,
    privado: bool,
    agora_ms: i64,
) -> usize {
    use std::collections::{HashMap, HashSet};

    if privado || radar.registros.len() >= MAX_INTERESSES {
        return 0;
    }
    let mut pendentes = radar
        .registros
        .iter()
        .filter(|r| r.interesse.sugerido && !r.interesse.aceito)
        .count();
    if pendentes >= MAX_SUGESTOES_PENDENTES {
        return 0;
    }

    #[derive(Default)]
    struct Stats {
        count: usize,
        source_mask: u8,
        word_count: usize,
        display: String,
    }

    let mut stats: HashMap<String, Stats> = HashMap::new();

    let mut registrar_item = |raw: &str, source_bit: u8, permitir_frase_inteira: bool| {
        let mut vistos_no_item: HashSet<String> = HashSet::new();
        let tokens = tokenizar_sinal(raw);

        if permitir_frase_inteira {
            let frase = limpar_frase_candidata(raw);
            let folded = fold_pt_trimmed(&frase);
            let words = frase.split_whitespace().count();
            if !folded.is_empty()
                && frase.chars().count() >= 3
                && frase.chars().count() <= MAX_TEMA
                && words <= 4
                && !tokens.is_empty()
                && !e_stopword_sugestao(&folded)
                && vistos_no_item.insert(folded.clone())
            {
                let entry = stats.entry(folded).or_default();
                entry.count += 1;
                entry.source_mask |= source_bit;
                entry.word_count = words;
                if entry.display.is_empty() {
                    entry.display = frase;
                }
            }
        }

        // Bigramas adjacentes de termos significativos (ex.: "API Pagamentos", "Rust Async").
        for par in tokens.windows(2) {
            let folded = format!("{} {}", par[0].0, par[1].0);
            let display = format!("{} {}", par[0].1, par[1].1);
            if display.chars().count() <= MAX_TEMA && vistos_no_item.insert(folded.clone()) {
                let entry = stats.entry(folded).or_default();
                entry.count += 1;
                entry.source_mask |= source_bit;
                entry.word_count = 2;
                if entry.display.is_empty() {
                    entry.display = display;
                }
            }
        }

        // Unigramas significativos (mínimo 4 caracteres para evitar ruído).
        for (folded, display) in tokens {
            if folded.chars().count() < 4 || display.chars().count() > MAX_TEMA {
                continue;
            }
            if vistos_no_item.insert(folded.clone()) {
                let entry = stats.entry(folded).or_default();
                entry.count += 1;
                entry.source_mask |= source_bit;
                entry.word_count = 1;
                if entry.display.is_empty() {
                    entry.display = display;
                }
            }
        }
    };

    for nota in &sinais.notas {
        registrar_item(nota, 0b001, false);
    }
    for tarefa in &sinais.tarefas {
        registrar_item(tarefa, 0b010, false);
    }
    for memoria in &sinais.memorias {
        registrar_item(memoria, 0b100, true);
    }

    let mut candidatos: Vec<(String, Stats)> = stats
        .into_iter()
        .filter(|(_, s)| s.count >= LIMIAR_RECORRENCIA_SUGESTAO && !s.display.is_empty())
        .collect();

    // Se um bigrama/frase aparece com a mesma ou maior recorrência que um unigrama contido nele,
    // prioriza a frase composta para evitar sugestões redundantes.
    let compostos: Vec<(String, usize)> = candidatos
        .iter()
        .filter(|(_, s)| s.word_count >= 2)
        .map(|(k, s)| (k.clone(), s.count))
        .collect();
    candidatos.retain(|(k, s)| {
        if s.word_count >= 2 {
            return true;
        }
        !compostos.iter().any(|(comp, comp_count)| {
            *comp_count >= s.count && comp.split_whitespace().any(|w| w == k)
        })
    });

    candidatos.sort_by(|(ka, a), (kb, b)| {
        b.count
            .cmp(&a.count)
            .then_with(|| b.source_mask.count_ones().cmp(&a.source_mask.count_ones()))
            .then_with(|| b.word_count.cmp(&a.word_count))
            .then_with(|| ka.cmp(kb))
    });

    let mut adicionadas = 0usize;
    for (_, cand) in candidatos {
        if pendentes >= MAX_SUGESTOES_PENDENTES || radar.registros.len() >= MAX_INTERESSES {
            break;
        }
        let id = id_do_interesse(&cand.display);
        if radar.recusados.contains(&id) || radar.registros.iter().any(|r| r.id == id) {
            continue;
        }
        if let Ok(Some(_)) = radar.propor_sugerido(&cand.display, agora_ms) {
            pendentes += 1;
            adicionadas += 1;
        }
    }
    adicionadas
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alvo_opaco: Option<String>,
}

/// Formato do arquivo. Campo ausente vira o padrão, então um arquivo mais antigo ainda carrega.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ArquivoRadar {
    interesses: Vec<InteresseGuardado>,
    /// Ids (hash) dos sugeridos recusados. Sem o tema.
    recusados: Vec<String>,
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
        alvo_opaco: crate::proativo::politica::opaque_target(a.alvo_opaco.as_deref()),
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
        tipo_alerta: None,
        alvo_opaco: crate::proativo::politica::opaque_target(g.alvo_opaco.as_deref()),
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
        recusados: radar.recusados.clone(),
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
    let mut recusados: Vec<String> = Vec::new();
    for id in lido.recusados {
        if !id.trim().is_empty() && !recusados.contains(&id) {
            recusados.push(id);
        }
    }
    let mut vistas = lido.vistas;
    if vistas.len() > MAX_VISTAS {
        let excedente = vistas.len() - MAX_VISTAS;
        vistas.drain(..excedente);
    }
    Radar {
        registros,
        recusados,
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

/// Confere se um id de interesse existe no radar.
pub fn existe(id: &str) -> bool {
    trancar().registros.iter().any(|r| r.id == id)
}

/// Devolve o tema de um interesse pelo id, se existir.
pub fn tema_do_interesse(id: &str) -> Option<String> {
    trancar().tema_por_id(id).map(str::to_string)
}

/// Há avisos retidos na fila do radar esperando fim do silêncio ou da dose?
pub fn tem_fila_pendente() -> bool {
    !trancar().estado.fila.is_empty()
}

/// Executa uma operação sobre o radar global e persiste em `proativo/radar.json` se `changed` for true.
pub fn com_radar_mut<T>(f: impl FnOnce(&mut Radar) -> (T, bool)) -> T {
    let mut radar = trancar();
    let (out, changed) = f(&mut radar);
    if changed {
        enviar_para_gravacao(Foto {
            dir: dir(),
            radar: radar.clone(),
        });
    }
    out
}

/// Lista de interesses para o Hub. Só o Hub chega aqui.
#[tauri::command]
pub fn vigia_interesses(window: WebviewWindow) -> Result<ListaInteresses, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(trancar().publico())
}

/// Cria um interesse escrito pelo dono: ativo, "Escrito por você". Devolve a lista depois da criação.
#[tauri::command]
pub fn vigia_interesse_criar(
    window: WebviewWindow,
    tema: String,
) -> Result<ListaInteresses, String> {
    crate::window_guard::only_hub(&window)?;
    let agora = SystemClock.now_ms();
    let mut radar = trancar();
    radar.adicionar_do_dono(&tema, agora)?;
    enviar_para_gravacao(Foto {
        dir: dir(),
        radar: radar.clone(),
    });
    Ok(radar.publico())
}

/// Aceita, recusa, pausa, retoma, corrige ou remove um interesse. Devolve a lista depois da mudança.
#[tauri::command]
pub fn vigia_interesse_acao(
    window: WebviewWindow,
    app: AppHandle,
    pedido: PedidoInteresse,
) -> Result<ListaInteresses, String> {
    crate::window_guard::only_hub(&window)?;
    let agora = SystemClock.now_ms();
    let (lista, reassociar) = {
        let mut radar = trancar();
        radar.agir(&pedido, agora)?;
        let reassociar = (pedido.acao == Acao::Corrigir).then(|| {
            let novo_tema = pedido.novo_tema.as_deref().unwrap_or("").trim();
            (pedido.id.clone(), id_do_interesse(novo_tema))
        });
        // A foto vai ao gravador com a trava ainda segura: a última mudança é a que fica no disco.
        enviar_para_gravacao(Foto {
            dir: dir(),
            radar: radar.clone(),
        });
        (radar.publico(), reassociar)
    };
    if let Some((antigo_id, novo_id)) = reassociar {
        if super::reassociar_vigias_radar(&antigo_id, &novo_id) {
            let _ = app.emit("vigia-changed", ());
        }
    }
    Ok(lista)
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
            novo_tema: None,
        }
    }

    fn pedido_corrigir(id: &str, novo_tema: &str) -> PedidoInteresse {
        PedidoInteresse {
            id: id.into(),
            acao: Acao::Corrigir,
            novo_tema: Some(novo_tema.into()),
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
            tipo_alerta: None,
            alvo_opaco: None,
        }
    }

    #[test]
    fn ida_e_volta_preserva_interesses_escolhas_vistas_e_fila() {
        let dir = pasta("ida-volta");
        let mut r = Radar::default();
        let dono = r.adicionar_do_dono(TEMA, AGORA).unwrap();
        let sugerido = r
            .propor_sugerido("Versão nova do Parser", AGORA + 1)
            .unwrap()
            .unwrap();
        let recusado = r
            .propor_sugerido("Tema recusado sintetico", AGORA + 2)
            .unwrap()
            .unwrap();
        r.agir(&pedido(&recusado, Acao::Recusar), AGORA + 3)
            .unwrap();
        r.agir(&pedido(&dono, Acao::Pausar), AGORA + 2).unwrap();
        r.agir(&pedido(&sugerido, Acao::Aceitar), AGORA + 3)
            .unwrap();
        assert_eq!(r.recusados, vec![recusado.clone()]);
        r.estado.vistas.push(hash_id("rad", "troca-1"));
        let mut aviso_com_alvo = aviso_do_tema(&hash_id("rad", "troca-1"), TEMA);
        aviso_com_alvo.alvo_opaco =
            crate::proativo::politica::opaque_target(Some("src-sintetico-1"));
        r.estado.fila.push(aviso_com_alvo);
        r.estado
            .fila
            .push(aviso_do_tema(&hash_id("rad", "troca-2"), TEMA));
        assert!(salvar_em(&dir, &r));
        let raw = std::fs::read_to_string(dir.join(ARQUIVO_RADAR)).unwrap();
        assert!(raw.contains("alvoOpaco"));
        // Sem alvo_opaco o campo é omitido no JSON, mantendo compatibilidade com arquivos antigos.
        assert_eq!(raw.matches("alvoOpaco").count(), 1);
        let volta = carregar_de(&dir);
        assert_eq!(volta, r);
        assert_eq!(volta.publico(), r.publico());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn arquivo_antigo_sem_alvo_opaco_carrega_como_none_e_soltar_preserva_alvo() {
        let dir = pasta("aviso-legado");
        std::fs::create_dir_all(&dir).unwrap();
        let mut r = Radar::default();
        r.adicionar_do_dono(TEMA, AGORA).unwrap();
        let assunto = id_do_assunto(TEMA);
        let json = format!(
            r#"{{"interesses":[{{"tema":"{TEMA}","sugerido":false,"aceito":true,"ignorado":false,"desdeMs":{AGORA}}}],"recusados":[],"vistas":[],"fila":[{{"id":"rad-legado","assuntoId":"{assunto}","prioridade":"media","ePedidoDeAprovacao":false,"venceMs":null,"resolvido":false,"criadoMs":{AGORA}}}]}}"#
        );
        std::fs::write(dir.join(ARQUIVO_RADAR), json).unwrap();
        let mut carregado = carregar_de(&dir);
        assert_eq!(carregado.estado.fila.len(), 1);
        assert_eq!(carregado.estado.fila[0].alvo_opaco, None);

        let mut doser = Doser::default();
        let modos = Modos::default();
        let soltos = carregado.soltar_avisos_com_preferencia(
            &mut doser,
            &modos,
            Contexto::Normal,
            // 10h em São Paulo; `AGORA` cai às 5h, dentro do silêncio da noite.
            AGORA + 5 * 3_600_000,
            10 * 60,
            crate::proativo::dose::tests::ZONE,
            crate::agenda::plano::QUIET,
            |_| None,
        );
        assert_eq!(soltos, vec![("rad-legado".into(), assunto, None)]);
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
    fn carga_descarta_recusados_vazios_e_repetidos() {
        let dir = pasta("carga-recusados");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(ARQUIVO_RADAR),
            r#"{"recusados":["int-1","","  ","int-1","int-2"]}"#,
        )
        .unwrap();
        let r = carregar_de(&dir);
        assert_eq!(r.recusados, vec!["int-1".to_string(), "int-2".to_string()]);
        assert!(r.registros.is_empty());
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
        let id = r
            .propor_sugerido("Versão nova do Parser", AGORA)
            .unwrap()
            .unwrap();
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
            Err(t("This interest no longer exists."))
        );
        assert_eq!(r.registros.len(), 1);
    }

    #[test]
    fn criar_valido_nasce_ativo_e_escrito_pelo_dono() {
        let mut r = Radar::default();
        let id = r
            .adicionar_do_dono("  Lançamento do Parser  ", AGORA)
            .unwrap();
        assert_eq!(id, id_do_interesse(TEMA));
        let lista = r.publico();
        assert!(lista.sugeridos.is_empty());
        assert_eq!(lista.ativos.len(), 1);
        assert_eq!(lista.ativos[0].tema, TEMA);
        assert_eq!(lista.ativos[0].estado, Estado::Ativo);
        assert_eq!(lista.ativos[0].fonte, Fonte::Dono);
        assert_eq!(lista.ativos[0].desde_ms, AGORA);
    }

    #[test]
    fn criar_recusa_vazio_longo_e_repetido_sem_acento() {
        let mut r = Radar::default();
        assert_eq!(
            r.adicionar_do_dono("   ", AGORA),
            Err(t("Write the topic the radar should follow."))
        );
        assert!(r
            .adicionar_do_dono(&"x".repeat(MAX_TEMA + 1), AGORA)
            .is_err());
        r.adicionar_do_dono("Lançamento do Parser", AGORA).unwrap();
        assert_eq!(
            r.adicionar_do_dono("  lancamento do parser  ", AGORA + 1),
            Err(t("This topic is already on the radar."))
        );
        assert_eq!(r.registros.len(), 1);
    }

    #[test]
    fn tamanho_do_tema_no_limite_passa_e_o_limite_de_50_recusa() {
        let mut r = Radar::default();
        assert!(r.adicionar_do_dono(&"x".repeat(MAX_TEMA), AGORA).is_ok());
        let mut cheio = Radar::default();
        for n in 0..MAX_INTERESSES {
            cheio
                .adicionar_do_dono(&format!("Tema {n}"), AGORA)
                .unwrap();
        }
        assert_eq!(
            cheio.adicionar_do_dono("Tema extra", AGORA),
            Err(t(
                "The radar already has the maximum of interests. Remove one to add another."
            ))
        );
        assert_eq!(cheio.registros.len(), MAX_INTERESSES);
    }

    #[test]
    fn recusado_nao_volta_como_sugestao() {
        let mut r = Radar::default();
        let id = r
            .propor_sugerido("Versão nova do Parser", AGORA)
            .unwrap()
            .unwrap();
        r.agir(&pedido(&id, Acao::Recusar), AGORA + 1).unwrap();
        assert!(r.publico().sugeridos.is_empty());
        assert!(r.registros.is_empty());
        assert_eq!(r.recusados, vec![id.clone()]);
        // Mesmo tema, com outro acento e caixa: a sugestão futura é ignorada.
        assert_eq!(
            r.propor_sugerido("versao nova do parser", AGORA + 2),
            Ok(None)
        );
        assert!(r.publico().sugeridos.is_empty());
        assert!(r.publico().ativos.is_empty());
    }

    #[test]
    fn recusado_nao_guarda_o_tema() {
        let dir = pasta("recusado-sem-tema");
        let mut r = Radar::default();
        let id = r
            .propor_sugerido("Tema sintetico secreto", AGORA)
            .unwrap()
            .unwrap();
        r.agir(&pedido(&id, Acao::Recusar), AGORA + 1).unwrap();
        assert!(salvar_em(&dir, &r));
        let raw = std::fs::read_to_string(dir.join(ARQUIVO_RADAR)).unwrap();
        assert!(!raw.contains("secreto") && !raw.contains("sintetico"));
        assert!(raw.contains(&id));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn criar_a_mao_o_tema_recusado_libera_o_id() {
        let mut r = Radar::default();
        let id = r.propor_sugerido(TEMA, AGORA).unwrap().unwrap();
        r.agir(&pedido(&id, Acao::Recusar), AGORA + 1).unwrap();
        assert_eq!(r.recusados.len(), 1);
        let criado = r.adicionar_do_dono(TEMA, AGORA + 2).unwrap();
        assert_eq!(criado, id);
        assert!(r.recusados.is_empty());
        let lista = r.publico();
        assert_eq!(lista.ativos.len(), 1);
        assert_eq!(lista.ativos[0].fonte, Fonte::Dono);
        // Com o id liberado, a sugestão do mesmo tema já não é ignorada: o tema está ativo na lista.
        assert_eq!(r.propor_sugerido(TEMA, AGORA + 3), Ok(Some(id)));
        assert!(r.publico().sugeridos.is_empty());
    }

    #[test]
    fn recusar_so_vale_para_sugerido_que_nao_foi_aceito() {
        let mut r = Radar::default();
        let dono = r.adicionar_do_dono(TEMA, AGORA).unwrap();
        assert_eq!(
            r.agir(&pedido(&dono, Acao::Recusar), AGORA + 1),
            Err(t("Only a suggested interest can be declined."))
        );
        assert_eq!(r.registros.len(), 1);
        assert!(r.recusados.is_empty());
        let id = r
            .propor_sugerido("Versão nova do Parser", AGORA)
            .unwrap()
            .unwrap();
        r.agir(&pedido(&id, Acao::Aceitar), AGORA + 2).unwrap();
        assert!(r.agir(&pedido(&id, Acao::Recusar), AGORA + 3).is_err());
        assert!(r.recusados.is_empty());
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
        assert!(lib.contains("vigia::interesses::vigia_interesse_criar"));
        assert!(lib.contains("vigia::interesses::vigia_interesse_acao"));
        assert!(lib.contains("vigia::interesses::carregar_na_partida()"));
        let code = include_str!("interesses.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert_eq!(
            code.matches("crate::window_guard::only_hub(&window)?;")
                .count(),
            3,
            "os três comandos só atendem o Hub"
        );
    }

    #[test]
    fn minerador_propoe_temas_recorrentes_respeitando_recusados_privado_e_teto() {
        let sinais = SinaisSugestao {
            notas: vec![
                "Revisar migração Kubernetes no cluster".into(),
                "Reunião de alinhamento sobre Postgres 17".into(),
                "Notas sobre WebAssembly na borda".into(),
                "Planejamento de OpenTelemetry para produção".into(),
            ],
            tarefas: vec![
                "Atualizar manifesto Kubernetes esta semana".into(),
                "Testar extensão Postgres 17 em homologação".into(),
                "Avaliar módulo WebAssembly no agente".into(),
                "Instrumentar traços OpenTelemetry no serviço".into(),
            ],
            memorias: vec!["Kubernetes".into(), "Grafana".into(), "Grafana".into()],
        };

        // Em modo privado, nada é sugerido.
        let mut r_privado = Radar::default();
        assert_eq!(
            minerar_e_propor_sugestoes(&mut r_privado, &sinais, true, AGORA),
            0
        );
        assert!(r_privado.publico().sugeridos.is_empty());

        // Em modo normal, respeita o teto de 3 sugestões pendentes e ignora stopwords.
        let mut r = Radar::default();
        let recusado_id = id_do_interesse("Kubernetes");
        r.recusados.push(recusado_id.clone());

        let adicionadas = minerar_e_propor_sugestoes(&mut r, &sinais, false, AGORA);
        assert_eq!(adicionadas, MAX_SUGESTOES_PENDENTES);
        let pub_lista = r.publico();
        assert_eq!(pub_lista.sugeridos.len(), MAX_SUGESTOES_PENDENTES);
        assert!(
            pub_lista.sugeridos.iter().all(|s| s.id != recusado_id),
            "tema cujo hash está em recusados nunca volta a ser sugerido"
        );
        assert!(pub_lista
            .sugeridos
            .iter()
            .all(|s| s.fonte == Fonte::Lumen && s.estado == Estado::Sugerido));

        // Chamar novamente com 3 pendentes não ultrapassa o teto.
        assert_eq!(
            minerar_e_propor_sugestoes(&mut r, &sinais, false, AGORA + 1000),
            0
        );
    }

    #[test]
    fn corrigir_sugerido_e_ativo_lembra_recusa_limpa_fila_e_valida_tema() {
        let mut r = Radar::default();
        let id_sug = r
            .propor_sugerido("Versão antiga do Parser", AGORA)
            .unwrap()
            .unwrap();
        let id_outro = r.adicionar_do_dono("Outro tema", AGORA).unwrap();
        r.estado
            .fila
            .push(aviso_do_tema("rad-sug", "Versão antiga do Parser"));
        r.estado.fila.push(aviso_do_tema("rad-outro", "Outro tema"));

        // Erros iguais aos de criar (vazio, longo, repetido).
        assert_eq!(
            r.agir(&pedido_corrigir(&id_sug, "   "), AGORA + 1),
            Err(t("Write the topic the radar should follow."))
        );
        assert_eq!(
            r.agir(
                &pedido_corrigir(&id_sug, &"x".repeat(MAX_TEMA + 1)),
                AGORA + 1
            ),
            Err(tf(
                "The topic is longer than {max} characters.",
                &[("max", &MAX_TEMA.to_string())]
            ))
        );
        assert_eq!(
            r.agir(&pedido_corrigir(&id_sug, "  outro tema "), AGORA + 1),
            Err(t("This topic is already on the radar."))
        );
        assert_eq!(
            r.agir(
                &pedido_corrigir(&id_sug, "versao antiga do parser"),
                AGORA + 1
            ),
            Err(t("This topic is already on the radar."))
        );

        // Corrigir sugerido: vira do dono e ativo, lembra id antigo em recusados e limpa fila antiga.
        r.agir(&pedido_corrigir(&id_sug, "  Parser 2.0  "), AGORA + 5)
            .unwrap();
        let id_novo = id_do_interesse("Parser 2.0");
        assert!(r.recusados.contains(&id_sug));
        assert_eq!(
            r.propor_sugerido("Versão antiga do Parser", AGORA + 6),
            Ok(None),
            "sugestão antiga não deve voltar"
        );
        assert_eq!(r.estado.fila.len(), 1);
        assert_eq!(r.estado.fila[0].id, "rad-outro");

        let lista = r.publico();
        assert!(lista.sugeridos.is_empty());
        let corrigido = lista.ativos.iter().find(|i| i.id == id_novo).unwrap();
        assert_eq!(corrigido.tema, "Parser 2.0");
        assert_eq!(corrigido.fonte, Fonte::Dono);
        assert_eq!(corrigido.estado, Estado::Ativo);
        assert_eq!(corrigido.desde_ms, AGORA + 5);

        // Corrigir ativo: também atualiza tema, lembra id antigo e tira avisos da fila antiga.
        r.estado.fila.push(aviso_do_tema("rad-v2", "Parser 2.0"));
        r.agir(&pedido_corrigir(&id_novo, "Parser 3.0"), AGORA + 10)
            .unwrap();
        let id_v3 = id_do_interesse("Parser 3.0");
        assert!(r.recusados.contains(&id_novo));
        assert_eq!(r.estado.fila.len(), 1);
        assert_eq!(r.estado.fila[0].id, "rad-outro");
        assert_eq!(r.tema_por_id(&id_v3), Some("Parser 3.0"));

        // Pausado recusa correção até ser retomado.
        r.agir(&pedido(&id_outro, Acao::Pausar), AGORA + 11)
            .unwrap();
        assert!(r
            .agir(&pedido_corrigir(&id_outro, "Outro 2"), AGORA + 12)
            .is_err());
    }
}
