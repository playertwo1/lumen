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

/// Registro fixo quando a consolidação não grava. Não traz conteúdo nem chave.
pub const LOG_CONSOLIDACAO_FALHOU: &str = "proativo: consolidação da memória não gravou";
/// Registro fixo quando o início ou o fim de um período privado não chega ao disco.
pub const LOG_PERIODO_FALHOU: &str = "proativo: período privado da memória não foi gravado";

/// O resultado da consolidação diária de um ciclo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Consolidacao {
    /// Rodou neste dia e gravou.
    Feita,
    /// Já tinha rodado neste dia: nada mudou e nada foi gravado.
    JaFeita,
    /// Não há arquivo de memória e o cofre não está aberto: nada a consolidar. Não abre o cofre,
    /// então não cria chave no Credential Manager.
    SemMemoria,
    /// O cofre está bloqueado: não roda, e não tenta de novo até reiniciar.
    Bloqueada,
    /// Rodou, mas a gravação falhou. O estado volta como estava e tenta no próximo ciclo.
    Falhou,
}

/// O cofre do app, aberto uma vez. Sem `Debug`: a chave não pode sair por um log acidental.
#[derive(Default)]
pub struct Vivo {
    cofre: Option<Cofre>,
    /// Sobe a cada esquecimento gravado (um item ou tudo). Leitores de resumos e caches derivados
    /// da memória guardam a geração em que leram e descartam se ela mudou (AP05a.3). Hoje nenhum
    /// cache existe, então o contador só ancora o gancho.
    geracao: u64,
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

    /// Se o cofre já foi aberto neste processo (aberto ou bloqueado).
    fn aberto(&self) -> bool {
        self.cofre.is_some()
    }

    /// Geração atual da memória (ver o campo `geracao`).
    pub fn geracao(&self) -> u64 {
        self.geracao
    }

    /// Lê a visão. Não altera nada.
    pub fn visao(&mut self, abrir: impl FnOnce() -> Cofre) -> VisaoMemoria {
        visao(self.cofre(abrir))
    }

    /// Consolidação diária do ciclo: roda uma vez para cada `dia` local e grava. Ver `Consolidacao`.
    /// `abrir` só é chamado uma vez; com o cofre bloqueado, nunca tenta de novo.
    pub fn consolidar(
        &mut self,
        abrir: impl FnOnce() -> Cofre,
        agora_ms: i64,
        dia: i64,
    ) -> Consolidacao {
        let cofre = self.cofre(abrir);
        let Some(estado) = cofre.estado() else {
            return Consolidacao::Bloqueada;
        };
        if estado.consolidado_dia == Some(dia) {
            return Consolidacao::JaFeita;
        }
        match mudar_e_gravar(cofre, |estado| {
            memoria::consolidar_do_dia(estado, agora_ms, dia);
            Ok(())
        }) {
            Ok(()) => Consolidacao::Feita,
            Err(_) => Consolidacao::Falhou,
        }
    }

    /// Entrada do ciclo: sem cofre aberto e sem arquivo, não há memória e não se abre nada.
    pub fn consolidar_do_ciclo(
        &mut self,
        arquivo_existe: bool,
        abrir: impl FnOnce() -> Cofre,
        agora_ms: i64,
        dia: i64,
    ) -> Consolidacao {
        if !self.aberto() && !arquivo_existe {
            return Consolidacao::SemMemoria;
        }
        self.consolidar(abrir, agora_ms, dia)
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
        let depois = visao(cofre);
        self.geracao += 1;
        Ok(depois)
    }

    /// Registra o começo (`ligado`) ou o fim de um período privado e grava, se mudou. Sem o cofre
    /// aberto, recusa. Não grava quando nada muda (a regravação trocaria o nonce do arquivo).
    /// Sem arquivo e sem cofre aberto, desligar não tem período a fechar: não abre o cofre.
    pub fn marcar_privado(
        &mut self,
        arquivo_existe: bool,
        abrir: impl FnOnce() -> Cofre,
        ligado: bool,
        agora_ms: i64,
    ) -> Result<(), String> {
        if !ligado && !self.aberto() && !arquivo_existe {
            return Ok(());
        }
        let cofre = self.cofre(abrir);
        if memoria::privado_em_curso(aberto(cofre)?) == ligado {
            return Ok(());
        }
        mudar_e_gravar(cofre, |estado| {
            memoria::marcar_privado(estado, ligado, agora_ms);
            Ok(())
        })
    }

    /// Esquece tudo o que foi aprendido e grava. Sem o cofre aberto, recusa.
    pub fn esquecer_tudo(&mut self, abrir: impl FnOnce() -> Cofre) -> Result<VisaoMemoria, String> {
        let cofre = self.cofre(abrir);
        mudar_e_gravar(cofre, |estado| {
            esquecer_tudo(estado);
            Ok(())
        })?;
        let depois = visao(cofre);
        self.geracao += 1;
        Ok(depois)
    }
}

/// A geração da memória do app. Gancho para resumos e caches que venham a ler a memória: guardam a
/// geração de quando leram e descartam se ela mudou. Nenhum leitor existe ainda.
#[allow(dead_code)]
pub fn geracao_do_app() -> u64 {
    trancar().geracao()
}

/// O modo privado mudou (`ligado`) neste instante: o período entra ou sai do estado cifrado da memória,
/// para que nada com instante dentro dele seja importado depois. Só instantes são gravados.
pub fn marcar_privado(ligado: bool, agora_ms: i64) {
    let arquivo_existe = super::estado::dir().join(memoria::ARQUIVO).exists();
    if trancar()
        .marcar_privado(arquivo_existe, Cofre::abrir_do_app, ligado, agora_ms)
        .is_err()
    {
        crate::log::line(LOG_PERIODO_FALHOU);
    }
}

/// Chamado pelo ciclo do app (`proativo::after_cycle`, a cada minuto com a ponte pessoal). Consolida
/// a memória uma vez por dia local, na primeira passada depois da virada. Não cria thread nem timer.
pub fn consolidar_no_ciclo(agora_ms: i64) {
    let arquivo_existe = super::estado::dir().join(memoria::ARQUIVO).exists();
    let dia = memoria::dia_local(agora_ms, super::ZONE);
    let resultado =
        trancar().consolidar_do_ciclo(arquivo_existe, Cofre::abrir_do_app, agora_ms, dia);
    if resultado == Consolidacao::Falhou {
        crate::log::line(LOG_CONSOLIDACAO_FALHOU);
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
        assert_eq!(memoria::restaurar(estado, &memorias_antes, false), 0);
        assert!(!visao(&cofre)
            .itens
            .iter()
            .any(|i| i.rotulo.starts_with("Pessoa Sintetica A")));
    }

    #[test]
    fn marcar_privado_grava_o_periodo_e_sobrevive_a_reabrir() {
        let dir = pasta("marcar-privado");
        let fonte = ChaveEmMemoria::com(None);
        let t0: i64 = 1_800_000_000_000;
        let mut vivo = Vivo::default();
        // Ligar sem arquivo cria o período (e a chave, como no primeiro gravar).
        vivo.marcar_privado(false, || cofre_em(&dir, &fonte), true, t0)
            .unwrap();
        // Ligar de novo não muda nem regrava.
        let bytes_antes = std::fs::read(dir.join(memoria::ARQUIVO)).unwrap();
        vivo.marcar_privado(true, || cofre_em(&dir, &fonte), true, t0 + 5)
            .unwrap();
        assert_eq!(
            std::fs::read(dir.join(memoria::ARQUIVO)).unwrap(),
            bytes_antes
        );
        vivo.marcar_privado(true, || cofre_em(&dir, &fonte), false, t0 + 1000)
            .unwrap();

        // Reinício: o período fechado está no estado cifrado e recusa item com instante dentro.
        let mut cofre = cofre_em(&dir, &fonte);
        let estado = cofre.estado().unwrap();
        assert_eq!(estado.periodos_privados.len(), 1);
        assert!(memoria::em_periodo_privado(estado, t0 + 500));
        let r = memoria::registrar_evento(
            cofre.estado_mut().unwrap(),
            &evento("dentro", "Pessoa Sintetica A", "x", t0 + 500, false),
            &APRENDE,
            false,
            t0 + 2000,
        );
        assert!(matches!(r, memoria::Resultado::Bloqueado(_)));
    }

    #[test]
    fn desligar_sem_arquivo_nao_abre_o_cofre_nem_cria_chave() {
        let dir = pasta("desligar-sem-arquivo");
        let fonte = ChaveEmMemoria::com(None);
        let mut vivo = Vivo::default();
        let r = vivo.marcar_privado(false, || panic!("não deve abrir o cofre"), false, 1);
        assert!(r.is_ok());
        assert!(fonte.0.get().is_none(), "nenhuma chave criada");
        assert!(!dir.join(memoria::ARQUIVO).exists());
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

    /// O fuso do app, como o ciclo usa. Relógio sempre falso: o instante vem do teste.
    const ZONA: &str = crate::proativo::ZONE;
    const DIA_MS: i64 = memoria::DIA_MS;
    const UMA_HORA_MS: i64 = 3_600_000;

    #[test]
    fn consolidacao_roda_uma_vez_por_dia_e_nao_repete_no_mesmo_dia() {
        let dir = pasta("consolida-uma-vez");
        let fonte = ChaveEmMemoria::com(None);
        semear(&dir, &fonte);
        let arquivo = dir.join(memoria::ARQUIVO);
        let dia = memoria::dia_local(AGORA, ZONA);
        let mut vivo = Vivo::default();

        let feita = vivo.consolidar(|| cofre_em(&dir, &fonte), AGORA + UMA_HORA_MS, dia);
        assert_eq!(feita, Consolidacao::Feita);
        let depois_da_primeira = std::fs::read(&arquivo).unwrap();

        // Mesmo dia local, de novo: nada muda e nada é gravado (o nonce novo mudaria os bytes).
        let repetida = vivo.consolidar(|| cofre_em(&dir, &fonte), AGORA + 2 * UMA_HORA_MS, dia);
        assert_eq!(repetida, Consolidacao::JaFeita);
        assert_eq!(std::fs::read(&arquivo).unwrap(), depois_da_primeira);
    }

    #[test]
    fn virada_do_dia_local_consolida_de_novo() {
        let dir = pasta("virada");
        let fonte = ChaveEmMemoria::com(None);
        semear(&dir, &fonte);
        let hoje = memoria::dia_local(AGORA, ZONA);
        let amanha_ms = AGORA + DIA_MS;
        let amanha = memoria::dia_local(amanha_ms, ZONA);
        assert_ne!(hoje, amanha);
        let mut vivo = Vivo::default();
        assert_eq!(
            vivo.consolidar(|| cofre_em(&dir, &fonte), AGORA, hoje),
            Consolidacao::Feita
        );
        assert_eq!(
            vivo.consolidar(|| cofre_em(&dir, &fonte), amanha_ms, amanha),
            Consolidacao::Feita
        );
    }

    #[test]
    fn o_ultimo_dia_consolidado_sobrevive_a_reabrir() {
        let dir = pasta("sobrevive");
        let fonte = ChaveEmMemoria::com(None);
        semear(&dir, &fonte);
        let dia = memoria::dia_local(AGORA, ZONA);
        let mut vivo = Vivo::default();
        vivo.consolidar(|| cofre_em(&dir, &fonte), AGORA, dia);

        let reaberto = cofre_em(&dir, &fonte);
        assert_eq!(reaberto.estado().unwrap().consolidado_dia, Some(dia));

        // Reinício: o mesmo dia não consolida de novo.
        let mut reiniciado = Vivo::default();
        assert_eq!(
            reiniciado.consolidar(|| cofre_em(&dir, &fonte), AGORA + UMA_HORA_MS, dia),
            Consolidacao::JaFeita
        );
    }

    #[test]
    fn cofre_bloqueado_nao_consolida_e_nao_tenta_de_novo() {
        let dir = pasta("consolida-bloqueado");
        let fonte = ChaveEmMemoria::com(None);
        semear(&dir, &fonte);
        let arquivo = dir.join(memoria::ARQUIVO);
        let antes = std::fs::read(&arquivo).unwrap();
        let dia = memoria::dia_local(AGORA, ZONA);

        let sem_chave = ChaveEmMemoria::com(None);
        let aberturas = Cell::new(0);
        let abrir = || {
            aberturas.set(aberturas.get() + 1);
            cofre_em(&dir, &sem_chave)
        };
        let mut vivo = Vivo::default();
        assert_eq!(vivo.consolidar(abrir, AGORA, dia), Consolidacao::Bloqueada);
        assert_eq!(
            vivo.consolidar(abrir, AGORA + DIA_MS, dia + 1),
            Consolidacao::Bloqueada
        );
        assert_eq!(
            vivo.consolidar_do_ciclo(true, abrir, AGORA + 2 * DIA_MS, dia + 2),
            Consolidacao::Bloqueada
        );
        // O cofre abriu uma vez só: nenhuma nova tentativa até reiniciar.
        assert_eq!(aberturas.get(), 1);
        assert_eq!(
            std::fs::read(&arquivo).unwrap(),
            antes,
            "nada foi sobrescrito"
        );
    }

    #[test]
    fn sem_arquivo_nao_abre_o_cofre_nem_cria_chave() {
        let dir = pasta("consolida-sem-arquivo");
        let fonte = ChaveEmMemoria::com(None);
        let aberturas = Cell::new(0);
        let abrir = || {
            aberturas.set(aberturas.get() + 1);
            cofre_em(&dir, &fonte)
        };
        let mut vivo = Vivo::default();
        let dia = memoria::dia_local(AGORA, ZONA);
        assert_eq!(
            vivo.consolidar_do_ciclo(false, abrir, AGORA, dia),
            Consolidacao::SemMemoria
        );
        assert_eq!(aberturas.get(), 0);
        assert!(fonte.0.get().is_none(), "nenhuma chave foi criada");
        assert!(!dir.join(memoria::ARQUIVO).exists());
    }

    #[test]
    fn falha_ao_gravar_a_consolidacao_desfaz_o_dia_na_memoria() {
        let dir = pasta("consolida-falha");
        let fonte = ChaveEmMemoria::com(None);
        semear(&dir, &fonte);
        let arquivo = dir.join(memoria::ARQUIVO);
        let dia = memoria::dia_local(AGORA, ZONA);
        // Abre o cofre antes: depois, trocar o arquivo por uma pasta faz só a gravação falhar.
        let mut vivo = Vivo::default();
        vivo.visao(|| cofre_em(&dir, &fonte));
        std::fs::remove_file(&arquivo).unwrap();
        std::fs::create_dir(&arquivo).unwrap();

        let resultado = vivo.consolidar(|| cofre_em(&dir, &fonte), AGORA, dia);
        assert_eq!(resultado, Consolidacao::Falhou);
        let estado = vivo.cofre.as_ref().unwrap().estado().unwrap();
        assert_eq!(
            estado.consolidado_dia, None,
            "o dia não ficou marcado sem gravar"
        );
    }

    #[test]
    fn esquecer_sobe_a_geracao_e_a_recusa_nao() {
        let dir = pasta("geracao");
        let fonte = ChaveEmMemoria::com(None);
        semear(&dir, &fonte);
        let mut vivo = Vivo::default();
        let antes = vivo.visao(|| cofre_em(&dir, &fonte));
        assert_eq!(vivo.geracao(), 0);

        let id_a = id_de(&antes, "Pessoa Sintetica A");
        vivo.esquecer(|| cofre_em(&dir, &fonte), &id_a).unwrap();
        assert_eq!(vivo.geracao(), 1, "um item esquecido sobe a geração");

        vivo.esquecer(|| cofre_em(&dir, &fonte), "mem-naoexiste")
            .unwrap_err();
        assert_eq!(vivo.geracao(), 1, "pedido recusado não sobe a geração");

        vivo.esquecer_tudo(|| cofre_em(&dir, &fonte)).unwrap();
        assert_eq!(vivo.geracao(), 2, "esquecer tudo sobe a geração");
    }
}
