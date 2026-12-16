// A memória no Hub (AP05a, painel): o que o Lumen aprendeu, de onde veio e quando, e os comandos que
// esquecem um item ou tudo. Quem decide é o núcleo (`memoria.rs`); aqui só se monta a visão e se
// chama `esquecer` e `gravar`. O cofre aberto fica vivo no app (preguiçoso, na primeira leitura).
// Bloqueado, a tela recebe a linha de bloqueio e nenhum botão, e os comandos recusam sem gravar.
//
// Privacidade: a tela recebe um id opaco (`hash_id`), nunca o id interno, que traz pessoa e assunto.
// Nada daqui vai a log: a visão só sai para a janela do Hub.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use serde::Serialize;
use tauri::WebviewWindow;

use super::estado::hash_id;
use super::memoria::{self, Cofre, Duracao, Esquecido, Estado, Linha, Memoria, Origem};

/// A linha de bloqueio. A tela a mostra sem botão; os comandos a devolvem quando recusam.
pub const MENSAGEM_BLOQUEADA: &str =
    "Memória bloqueada: a chave do Windows não abre o arquivo. Nada foi apagado.";
/// Quando a gravação falha: a exclusão é desfeita na memória do app também.
const MENSAGEM_GRAVAR: &str = "Não foi possível gravar a memória agora. Nada foi apagado.";
/// Tamanho do rótulo, em caracteres. Mais que isso corta com reticências.
const ROTULO_MAX: usize = 80;

/// Um aprendizado como o Hub o recebe. Sem id interno, sem valor de chave, sem esquecidos.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemMemoria {
    /// Id opaco da memória (`mem-…`). É o que o botão "Esquecer" devolve.
    pub id: String,
    /// Pessoa ou assunto e o valor, em forma curta.
    pub rotulo: String,
    pub fonte: String,
    /// Quando foi aprendido, em milissegundos.
    pub quando_ms: i64,
    /// `declarado` (você pediu) ou `inferido` (o Lumen concluiu).
    pub origem: &'static str,
    /// `temporaria`, `diaria` ou `permanente`.
    pub tipo: &'static str,
    /// Por que o Lumen usa esta memória. Texto do núcleo.
    pub motivo: String,
}

/// A visão inteira da memória. Bloqueada: sem itens, e a tela mostra a linha de bloqueio.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisaoMemoria {
    pub bloqueada: bool,
    pub itens: Vec<ItemMemoria>,
}

/// O cofre do app, aberto uma vez. Sem `Debug`: a chave não pode sair por um log acidental.
#[derive(Default)]
pub struct Vivo {
    cofre: Option<Cofre>,
}

static VIVO: LazyLock<Mutex<Vivo>> = LazyLock::new(|| Mutex::new(Vivo::default()));

fn trancar() -> MutexGuard<'static, Vivo> {
    VIVO.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Vivo {
    /// O cofre, aberto na primeira vez que alguém pede. Depois disso, `abrir` não roda de novo.
    fn cofre(&mut self, abrir: impl FnOnce() -> Cofre) -> &mut Cofre {
        self.cofre.get_or_insert_with(abrir)
    }

    /// Lê a visão. Não altera nada.
    pub fn visao(&mut self, abrir: impl FnOnce() -> Cofre) -> VisaoMemoria {
        visao(self.cofre(abrir))
    }

    /// Esquece o item com esse id opaco, pelas regras do núcleo, e grava. Sem o cofre aberto, recusa.
    pub fn esquecer(
        &mut self,
        abrir: impl FnOnce() -> Cofre,
        opaco: &str,
    ) -> Result<VisaoMemoria, String> {
        let cofre = self.cofre(abrir);
        let criterio = {
            let estado = aberto(cofre)?;
            let m = estado
                .memorias
                .iter()
                .find(|m| hash_id("mem", &m.id) == opaco)
                .ok_or("Esta memória não existe mais.")?;
            criterio_de(m)
        };
        mudar_e_gravar(cofre, |estado| {
            memoria::esquecer(estado, criterio).map(|_| ())
        })?;
        Ok(visao(cofre))
    }

    /// Esquece tudo o que foi aprendido e grava. Sem o cofre aberto, recusa.
    pub fn esquecer_tudo(&mut self, abrir: impl FnOnce() -> Cofre) -> Result<VisaoMemoria, String> {
        let cofre = self.cofre(abrir);
        mudar_e_gravar(cofre, |estado| {
            esquecer_tudo(estado);
            Ok(())
        })?;
        Ok(visao(cofre))
    }
}

/// O estado do cofre, se ele abriu. Bloqueado, recusa com a linha de bloqueio.
fn aberto(cofre: &Cofre) -> Result<&Estado, String> {
    cofre.estado().ok_or_else(|| MENSAGEM_BLOQUEADA.to_string())
}

/// Muda o estado e grava. Se a gravação falha, o estado volta como estava: a tela não mostra como
/// esquecido o que o disco ainda tem.
fn mudar_e_gravar(
    cofre: &mut Cofre,
    mudar: impl FnOnce(&mut Estado) -> Result<(), String>,
) -> Result<(), String> {
    let antes = aberto(cofre)?.clone();
    let estado = cofre
        .estado_mut()
        .ok_or_else(|| MENSAGEM_BLOQUEADA.to_string())?;
    mudar(estado)?;
    if cofre.gravar().is_err() {
        if let Some(estado) = cofre.estado_mut() {
            *estado = antes;
        }
        return Err(MENSAGEM_GRAVAR.into());
    }
    Ok(())
}

/// O critério que esquece uma memória só: pessoa, fonte, instante exato e assunto. Não apaga o que
/// é de outra pessoa nem de outro momento.
fn criterio_de(m: &Memoria) -> Esquecido {
    Esquecido {
        sujeito: Some(m.sujeito.clone()),
        fonte: Some(m.fonte.clone()),
        periodo: Some((m.criada_ms, m.criada_ms)),
        assunto: Some(m.categoria.clone()),
    }
}

/// Esquece cada memória com o seu critério e zera as contagens de dias. Sem as contagens, um dado
/// esquecido não ajuda a formar um padrão depois.
fn esquecer_tudo(estado: &mut Estado) {
    let criterios: Vec<Esquecido> = estado.memorias.iter().map(criterio_de).collect();
    for criterio in criterios {
        // Cada critério traz pessoa, fonte, instante e assunto: nunca é vazio, então não falha.
        let _ = memoria::esquecer(estado, criterio);
    }
    estado.contagem_dias.clear();
}

fn visao(cofre: &Cofre) -> VisaoMemoria {
    let Some(estado) = cofre.estado() else {
        return VisaoMemoria {
            bloqueada: true,
            itens: Vec::new(),
        };
    };
    // `painel` já tira o que foi esquecido; aqui só se junta a linha de cada memória viva.
    let linhas: HashMap<String, Linha> = memoria::painel(estado)
        .into_iter()
        .map(|linha| (linha.id.clone(), linha))
        .collect();
    let mut itens: Vec<ItemMemoria> = estado
        .memorias
        .iter()
        .filter_map(|m| {
            let linha = linhas.get(&m.id)?;
            Some(ItemMemoria {
                id: hash_id("mem", &m.id),
                rotulo: rotulo_de(m),
                fonte: m.fonte.clone(),
                quando_ms: m.criada_ms,
                origem: origem_nome(linha.origem),
                tipo: tipo_nome(linha.tipo),
                motivo: linha.motivo_de_uso.clone(),
            })
        })
        .collect();
    itens.sort_by_key(|i| std::cmp::Reverse(i.quando_ms));
    VisaoMemoria {
        bloqueada: false,
        itens,
    }
}

fn rotulo_de(m: &Memoria) -> String {
    let (sujeito, valor) = (m.sujeito.trim(), m.valor.trim());
    let texto = if valor.is_empty() {
        sujeito.to_string()
    } else {
        format!("{sujeito}: {valor}")
    };
    if texto.chars().count() <= ROTULO_MAX {
        texto
    } else {
        let corte: String = texto.chars().take(ROTULO_MAX - 1).collect();
        format!("{corte}…")
    }
}

fn origem_nome(origem: Origem) -> &'static str {
    match origem {
        Origem::Declarado => "declarado",
        Origem::Inferido => "inferido",
    }
}

fn tipo_nome(duracao: Duracao) -> &'static str {
    match duracao {
        Duracao::Temporaria => "temporaria",
        Duracao::Diaria => "diaria",
        Duracao::Permanente => "permanente",
    }
}

/// As memórias vivas no app, para o Hub. Só leitura: a primeira leitura abre o cofre.
#[tauri::command]
pub fn proativo_memoria(window: WebviewWindow) -> Result<VisaoMemoria, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(trancar().visao(Cofre::abrir_do_app))
}

/// Esquece um item pelo id opaco que a tela mostra. Devolve a visão depois da gravação.
#[tauri::command]
pub fn proativo_memoria_esquecer(
    window: WebviewWindow,
    id: String,
) -> Result<VisaoMemoria, String> {
    crate::window_guard::only_hub(&window)?;
    trancar().esquecer(Cofre::abrir_do_app, &id)
}

/// Esquece tudo o que foi aprendido. A confirmação em dois cliques é da tela, não daqui.
#[tauri::command]
pub fn proativo_memoria_esquecer_tudo(window: WebviewWindow) -> Result<VisaoMemoria, String> {
    crate::window_guard::only_hub(&window)?;
    trancar().esquecer_tudo(Cofre::abrir_do_app)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proativo::memoria::{
        registrar_evento, Consentimento, Evento, FonteDeChave, Resultado,
    };
    use std::cell::Cell;
    use std::path::{Path, PathBuf};

    const AGORA: i64 = 1_800_000_000_000;
    const APRENDE: Consentimento = Consentimento {
        consulta: true,
        aprendizado: true,
    };

    /// Chave em memória, sem o Credential Manager. `ler` devolve o que estiver guardado.
    struct ChaveEmMemoria(Cell<Option<[u8; 32]>>);

    impl ChaveEmMemoria {
        fn com(chave: Option<[u8; 32]>) -> Self {
            Self(Cell::new(chave))
        }
    }

    impl FonteDeChave for ChaveEmMemoria {
        fn ler(&self) -> Result<Option<[u8; 32]>, String> {
            Ok(self.0.get())
        }

        fn guardar(&self, chave: &[u8; 32]) -> Result<(), String> {
            self.0.set(Some(*chave));
            Ok(())
        }
    }

    fn pasta(nome: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("lumen-memoria-hub-{nome}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Abre o cofre da pasta sem gravar no log do app.
    fn cofre_em(dir: &Path, fonte: &ChaveEmMemoria) -> Cofre {
        Cofre::abrir_com(dir, fonte, &|_: &str| {})
    }

    fn evento(id: &str, sujeito: &str, valor: &str, em_ms: i64, pedido: bool) -> Evento {
        Evento {
            id_evento: id.into(),
            fonte: "fonte-sintetica".into(),
            categoria: "lembrete".into(),
            sujeito: sujeito.into(),
            valor: valor.into(),
            em_ms,
            pedido_explicito: pedido,
            sensivel: false,
            ambigua: false,
        }
    }

    /// Um pedido explícito (Declarado) de uma pessoa sintética e um fato isolado (Inferido, um dia)
    /// de outra. Grava no disco.
    fn semear(dir: &Path, fonte: &ChaveEmMemoria) {
        let mut cofre = cofre_em(dir, fonte);
        let estado = cofre.estado_mut().unwrap();
        let pedido = evento("e1", "Pessoa Sintetica A", "reunião às dez", AGORA, true);
        assert_eq!(
            registrar_evento(estado, &pedido, &APRENDE, false, AGORA),
            Resultado::Aprendeu
        );
        let fato = evento("e2", "Pessoa Sintetica B", "almoço tarde", AGORA, false);
        assert_eq!(
            registrar_evento(estado, &fato, &APRENDE, false, AGORA),
            Resultado::Aprendeu
        );
        cofre.gravar().unwrap();
    }

    /// O id opaco do item cujo rótulo começa assim.
    fn id_de(visao: &VisaoMemoria, inicio_do_rotulo: &str) -> String {
        visao
            .itens
            .iter()
            .find(|i| i.rotulo.starts_with(inicio_do_rotulo))
            .unwrap_or_else(|| panic!("sem item {inicio_do_rotulo}"))
            .id
            .clone()
    }

    #[test]
    fn visao_mostra_origem_tipo_motivo_e_id_opaco() {
        let dir = pasta("visao");
        let fonte = ChaveEmMemoria::com(None);
        semear(&dir, &fonte);
        let mut vivo = Vivo::default();
        let visao = vivo.visao(|| cofre_em(&dir, &fonte));
        assert!(!visao.bloqueada);
        assert_eq!(visao.itens.len(), 2);

        let pedido = visao
            .itens
            .iter()
            .find(|i| i.rotulo.starts_with("Pessoa Sintetica A"))
            .unwrap();
        assert_eq!(pedido.origem, "declarado");
        assert_eq!(pedido.tipo, "diaria");
        assert!(pedido.motivo.contains("você pediu"), "{}", pedido.motivo);
        assert_eq!(pedido.fonte, "fonte-sintetica");
        assert_eq!(pedido.quando_ms, AGORA);

        let fato = visao
            .itens
            .iter()
            .find(|i| i.rotulo.starts_with("Pessoa Sintetica B"))
            .unwrap();
        assert_eq!(fato.origem, "inferido");
        assert_eq!(fato.tipo, "temporaria");
        assert!(fato.motivo.contains("fato isolado"), "{}", fato.motivo);

        // O id é opaco: sem a pessoa e no formato da tela.
        for item in &visao.itens {
            assert!(item.id.starts_with("mem-"), "{}", item.id);
            assert!(!item.id.contains("Sintetica"), "{}", item.id);
        }
    }

    #[test]
    fn esquecer_some_da_lista_e_nao_volta_depois_de_reabrir() {
        let dir = pasta("esquecer");
        let fonte = ChaveEmMemoria::com(None);
        semear(&dir, &fonte);
        let mut vivo = Vivo::default();
        let antes = vivo.visao(|| cofre_em(&dir, &fonte));
        let id_a = id_de(&antes, "Pessoa Sintetica A");
        let memorias_antes = cofre_em(&dir, &fonte).estado().unwrap().memorias.clone();

        let depois = vivo
            .esquecer(|| cofre_em(&dir, &fonte), &id_a)
            .expect("esquecer deve funcionar");
        assert_eq!(depois.itens.len(), 1);
        assert!(depois.itens[0].rotulo.starts_with("Pessoa Sintetica B"));

        // Reinício: outro cofre lê o mesmo arquivo e a exclusão continua valendo.
        let mut reiniciado = Vivo::default();
        let apos = reiniciado.visao(|| cofre_em(&dir, &fonte));
        assert_eq!(apos.itens.len(), 1);
        assert!(apos.itens.iter().all(|i| i.id != id_a));

        // Um resumo ou backup antigo não traz de volta o que foi esquecido.
        let mut cofre = cofre_em(&dir, &fonte);
        let estado = cofre.estado_mut().unwrap();
        assert_eq!(memoria::restaurar(estado, &memorias_antes), 0);
        assert!(!visao(&cofre)
            .itens
            .iter()
            .any(|i| i.rotulo.starts_with("Pessoa Sintetica A")));
    }

    #[test]
    fn esquecer_tudo_limpa_e_reinicio_nao_traz_de_volta() {
        let dir = pasta("tudo");
        let fonte = ChaveEmMemoria::com(None);
        semear(&dir, &fonte);
        let mut vivo = Vivo::default();
        let depois = vivo
            .esquecer_tudo(|| cofre_em(&dir, &fonte))
            .expect("esquecer tudo deve funcionar");
        assert!(!depois.bloqueada);
        assert!(depois.itens.is_empty());

        let mut reiniciado = Vivo::default();
        assert!(reiniciado.visao(|| cofre_em(&dir, &fonte)).itens.is_empty());
        let cofre = cofre_em(&dir, &fonte);
        assert!(cofre.estado().unwrap().contagem_dias.is_empty());
    }

    #[test]
    fn bloqueado_devolve_bloqueada_e_recusa_esquecer_sem_gravar() {
        let dir = pasta("bloqueado");
        let fonte = ChaveEmMemoria::com(None);
        semear(&dir, &fonte);
        let arquivo = dir.join(memoria::ARQUIVO);
        let antes = std::fs::read(&arquivo).unwrap();

        // A chave sumiu: o arquivo existe e não abre, então o cofre fica bloqueado.
        let sem_chave = ChaveEmMemoria::com(None);
        let mut vivo = Vivo::default();
        let visao = vivo.visao(|| cofre_em(&dir, &sem_chave));
        assert!(visao.bloqueada);
        assert!(visao.itens.is_empty());

        let recusado = vivo
            .esquecer(|| cofre_em(&dir, &sem_chave), "mem-0000000000000000")
            .unwrap_err();
        assert_eq!(recusado, MENSAGEM_BLOQUEADA);
        let recusado = vivo
            .esquecer_tudo(|| cofre_em(&dir, &sem_chave))
            .unwrap_err();
        assert_eq!(recusado, MENSAGEM_BLOQUEADA);
        assert_eq!(
            std::fs::read(&arquivo).unwrap(),
            antes,
            "nada foi sobrescrito"
        );
    }

    #[test]
    fn id_que_nao_existe_e_recusado_sem_gravar() {
        let dir = pasta("sem-id");
        let fonte = ChaveEmMemoria::com(None);
        semear(&dir, &fonte);
        let arquivo = dir.join(memoria::ARQUIVO);
        let antes = std::fs::read(&arquivo).unwrap();

        let mut vivo = Vivo::default();
        let erro = vivo
            .esquecer(|| cofre_em(&dir, &fonte), "mem-naoexiste")
            .unwrap_err();
        assert_eq!(erro, "Esta memória não existe mais.");
        assert_eq!(std::fs::read(&arquivo).unwrap(), antes);
    }

    #[test]
    fn falha_ao_gravar_desfaz_a_exclusao_na_memoria_do_app() {
        let dir = pasta("falha-gravar");
        let fonte = ChaveEmMemoria::com(None);
        semear(&dir, &fonte);
        let mut vivo = Vivo::default();
        let antes = vivo.visao(|| cofre_em(&dir, &fonte));
        let id_a = id_de(&antes, "Pessoa Sintetica A");

        // Faz a troca do arquivo falhar: uma pasta no lugar do arquivo não deixa renomear por cima.
        let arquivo = dir.join(memoria::ARQUIVO);
        std::fs::remove_file(&arquivo).unwrap();
        std::fs::create_dir(&arquivo).unwrap();

        let erro = vivo.esquecer(|| cofre_em(&dir, &fonte), &id_a).unwrap_err();
        assert_eq!(erro, MENSAGEM_GRAVAR);
        // A tela continua com os dois itens: nada foi esquecido sem ficar gravado.
        let depois = vivo.visao(|| cofre_em(&dir, &fonte));
        assert_eq!(depois.itens.len(), 2);
    }
}
