#![allow(dead_code)]
use serde::Serialize;

// A observação supervisionada (AP03): a sessão em que o Lumen pode ler a janela de um app
// autorizado para oferecer ajuda contextual. **Núcleo puro**: não lê janela, não captura imagem,
// não guarda nada e não tem relógio. Quem chama passa o instante e o estado da janela.
//
// Regras centrais:
// - só o dono liga a sessão (`LigarManual`); nenhum outro evento liga;
// - pausa, bloqueio do Windows, apresentação, modo privado e revogação param a leitura na hora;
// - resultado de outra janela ou de geração anterior é descartado (`aceitar_resultado`);
// - `Encerrada` não volta sem um novo `LigarManual`;
// - o que vai para a ilha é só a situação e desde quando (`Visao`), nunca o que foi lido.

/// Estado da sessão. Só `Ativa` lê a janela.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Estado {
    /// Padrão: nada é lido. Só o dono liga.
    #[default]
    Desligada,
    Ativa,
    Pausada,
    /// O Windows bloqueou a sessão. Ao desbloquear volta como `Pausada`.
    BloqueadaPeloWindows,
    Apresentacao,
    /// Encerrada ou com acesso revogado. Só volta com `LigarManual`.
    Encerrada,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Sessao {
    /// Sobe ao ligar, ao encerrar e ao sair de `Ativa`. Resultado com geração antiga não vale.
    pub geracao: u64,
    pub estado: Estado,
    pub apps_permitidos: Vec<String>,
    pub privado: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Evento {
    LigarManual {
        apps: Vec<String>,
    },
    Pausar,
    #[cfg(test)]
    Retomar,
    Encerrar,
    WindowsBloqueou,
    #[cfg(test)]
    WindowsDesbloqueou,
    ApresentacaoIniciou,
    #[cfg(test)]
    ApresentacaoTerminou,
    #[cfg(test)]
    RevogarAcesso,
    ModoPrivado(bool),
}

/// Aplica um evento e devolve a nova sessão. Evento sem efeito nesse estado não muda nada.
pub fn aplicar(sessao: &Sessao, evento: Evento) -> Sessao {
    let mut s = sessao.clone();
    match evento {
        Evento::LigarManual { apps } => {
            if !s.privado && matches!(s.estado, Estado::Desligada | Estado::Encerrada) {
                s.geracao += 1;
                s.estado = Estado::Ativa;
                s.apps_permitidos = apps;
            }
        }
        Evento::Pausar => {
            if s.estado == Estado::Ativa {
                mudar(&mut s, Estado::Pausada);
            }
        }
        #[cfg(test)]
        Evento::Retomar => {
            if !s.privado && s.estado == Estado::Pausada {
                mudar(&mut s, Estado::Ativa);
            }
        }
        Evento::Encerrar => {
            s.geracao += 1;
            s.estado = Estado::Encerrada;
        }
        Evento::WindowsBloqueou => {
            if s.estado == Estado::Ativa {
                mudar(&mut s, Estado::BloqueadaPeloWindows);
            }
        }
        #[cfg(test)]
        Evento::WindowsDesbloqueou => {
            if s.estado == Estado::BloqueadaPeloWindows {
                mudar(&mut s, Estado::Pausada);
            }
        }
        Evento::ApresentacaoIniciou => {
            if matches!(s.estado, Estado::Ativa | Estado::Pausada) {
                mudar(&mut s, Estado::Apresentacao);
            }
        }
        #[cfg(test)]
        Evento::ApresentacaoTerminou => {
            if s.estado == Estado::Apresentacao {
                mudar(&mut s, Estado::Pausada);
            }
        }
        #[cfg(test)]
        Evento::RevogarAcesso => {
            s.geracao += 1;
            s.estado = Estado::Encerrada;
            s.apps_permitidos.clear();
        }
        Evento::ModoPrivado(ligado) => {
            s.privado = ligado;
            // Ligar o privado encerra a sessão em qualquer estado que lê. Desligar não a reativa: o
            // dono liga de novo (`LigarManual`), e `Retomar` não vale para uma sessão encerrada.
            if ligado && !matches!(s.estado, Estado::Desligada | Estado::Encerrada) {
                s.geracao += 1;
                s.estado = Estado::Encerrada;
            }
        }
    }
    s
}

/// Troca de estado. Sair de `Ativa` sobe a geração: o que já foi lido deixa de valer.
fn mudar(s: &mut Sessao, novo: Estado) {
    if s.estado == Estado::Ativa && novo != Estado::Ativa {
        s.geracao += 1;
    }
    s.estado = novo;
}

fn mesmo_app(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// Só com `Ativa`, fora do modo privado e para app permitido (sem distinguir maiúsculas).
pub fn pode_ler(sessao: &Sessao, app: &str) -> bool {
    sessao.estado == Estado::Ativa
        && !sessao.privado
        && sessao
            .apps_permitidos
            .iter()
            .any(|permitido| mesmo_app(permitido, app))
}

/// Resultado de uma leitura, com a geração e a janela em que foi feita.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resultado {
    pub geracao: u64,
    pub janela_id: String,
    pub app: String,
}

/// O resultado vale só se a geração é a atual, a sessão está ativa, a janela ainda é a mesma e o app
/// é permitido. Resultado atrasado de outra janela ou de sessão revogada/encerrada é descartado.
pub fn aceitar_resultado(sessao: &Sessao, janela_atual: &str, r: &Resultado) -> bool {
    r.geracao == sessao.geracao
        && sessao.estado == Estado::Ativa
        && r.janela_id == janela_atual
        && pode_ler(sessao, &r.app)
}

/// De onde sai a leitura. `Acessibilidade` não faz captura.
#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FonteLeitura {
    Acessibilidade,
    ImagemDaJanela,
    Nenhuma,
}

#[cfg(test)]
impl FonteLeitura {
    /// Capturas de tela que este pedido faz.
    pub fn capturas(self) -> u32 {
        match self {
            FonteLeitura::ImagemDaJanela => limite_capturas_por_pedido(),
            FonteLeitura::Acessibilidade | FonteLeitura::Nenhuma => 0,
        }
    }
}

/// Nunca imagem contínua: no máximo uma captura por pedido.
#[cfg(test)]
pub const fn limite_capturas_por_pedido() -> u32 {
    1
}

/// Escolhe a fonte. Sem leitura permitida, `Nenhuma`. Imagem só se a acessibilidade falhar e a janela
/// estiver autorizada para captura.
#[cfg(test)]
pub fn escolher_fonte(
    sessao: &Sessao,
    app: &str,
    acessibilidade_ok: bool,
    imagem_autorizada_para_janela: bool,
) -> FonteLeitura {
    if !pode_ler(sessao, app) {
        FonteLeitura::Nenhuma
    } else if acessibilidade_ok {
        FonteLeitura::Acessibilidade
    } else if imagem_autorizada_para_janela {
        FonteLeitura::ImagemDaJanela
    } else {
        FonteLeitura::Nenhuma
    }
}

/// Oferta da ilha: um rótulo, o motivo em pt-BR e a janela a que se refere.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sugestao {
    pub rotulo: String,
    pub motivo: String,
    pub janela_id: String,
}

const MINUTO_MS: i64 = 60_000;

/// "Abrir pauta" só com leitura permitida, pauta disponível e reunião que começa daqui a no máximo
/// `margem_ms`. Não sugere depois do início.
pub fn sugerir(
    sessao: &Sessao,
    app: &str,
    janela_id: &str,
    agora_ms: i64,
    inicio_reuniao_ms: Option<i64>,
    pauta_disponivel: bool,
    margem_ms: i64,
) -> Option<Sugestao> {
    if !pode_ler(sessao, app) || !pauta_disponivel {
        return None;
    }
    let falta_ms = inicio_reuniao_ms?.saturating_sub(agora_ms);
    if !(0..=margem_ms).contains(&falta_ms) {
        return None;
    }
    // Arredonda para cima: 30 s para a reunião é "em 1 min", nunca "em 0 min".
    let minutos = (falta_ms / MINUTO_MS + i64::from(falta_ms % MINUTO_MS > 0)).max(1);
    Some(Sugestao {
        rotulo: "Abrir pauta".to_string(),
        motivo: format!("Há uma reunião em {minutos} min e a pauta está disponível."),
        janela_id: janela_id.to_string(),
    })
}

/// Revalida o clique: sessão ativa, mesma janela da sugestão e pauta ainda disponível.
pub fn revalidar_clique(
    sessao: &Sessao,
    janela_clicada: &str,
    janela_atual: &str,
    pauta_disponivel: bool,
) -> Result<(), String> {
    if sessao.estado != Estado::Ativa || sessao.privado {
        return Err("A observação não está ativa; a sugestão foi cancelada.".to_string());
    }
    if janela_clicada != janela_atual {
        return Err("A janela mudou desde a sugestão; nada foi aberto.".to_string());
    }
    if !pauta_disponivel {
        return Err("A pauta não está mais disponível.".to_string());
    }
    Ok(())
}

/// O texto que a ilha mostraria. `Encerrada` mostra "Desligada".
#[cfg(test)]
pub fn indicador(sessao: &Sessao) -> &'static str {
    match sessao.estado {
        Estado::Ativa => "Observando",
        Estado::Pausada => "Pausada",
        Estado::BloqueadaPeloWindows => "Bloqueada",
        Estado::Apresentacao => "Apresentação",
        Estado::Desligada | Estado::Encerrada => "Desligada",
    }
}

/// O que a ilha recebe: só a situação e desde quando. Sem app, janela, título ou texto lido.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Situacao {
    Observando,
    Pausada,
    Encerrada,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Visao {
    pub situacao: Situacao,
    /// Instante (ms) em que esta situação começou.
    pub desde_ms: i64,
}

/// `Ativa` é observando; a leitura parada (pausa, bloqueio, apresentação) é pausada; sem sessão
/// aberta é encerrada. Esta é a leitura que a ilha faz, mais grossa que `indicador`.
pub fn situacao(sessao: &Sessao) -> Situacao {
    match sessao.estado {
        Estado::Ativa => Situacao::Observando,
        Estado::Pausada | Estado::BloqueadaPeloWindows | Estado::Apresentacao => Situacao::Pausada,
        Estado::Desligada | Estado::Encerrada => Situacao::Encerrada,
    }
}

/// A sessão com o instante em que a situação atual começou. Quem guarda isto é quem chama (o app).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Observacao {
    pub sessao: Sessao,
    pub desde_ms: i64,
}

impl Observacao {
    /// Aplica um evento. `desde_ms` só muda quando a situação muda; eventos sem efeito não mexem nele.
    pub fn aplicar(&self, evento: Evento, agora_ms: i64) -> Observacao {
        let sessao = aplicar(&self.sessao, evento);
        let desde_ms = if situacao(&sessao) == situacao(&self.sessao) {
            self.desde_ms
        } else {
            agora_ms
        };
        Observacao { sessao, desde_ms }
    }

    pub fn visao(&self) -> Visao {
        Visao {
            situacao: situacao(&self.sessao),
            desde_ms: self.desde_ms,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: i64 = 60_000;

    /// Sessão ativa (geração 1) com os apps dados.
    fn ativa_com(apps: &[&str]) -> Sessao {
        let apps = apps.iter().map(|a| a.to_string()).collect();
        aplicar(&Sessao::default(), Evento::LigarManual { apps })
    }

    /// Sessão ativa com "Editor" e "Navegador" permitidos.
    fn ativa() -> Sessao {
        ativa_com(&["Editor", "Navegador"])
    }

    fn resultado(geracao: u64, janela: &str, app: &str) -> Resultado {
        Resultado {
            geracao,
            janela_id: janela.to_string(),
            app: app.to_string(),
        }
    }

    #[test]
    fn duas_janelas_resultado_atrasado_da_primeira_e_descartado() {
        let s = ativa();
        // A primeira janela (Editor) responde depois que o dono já trocou para a segunda.
        let atrasado = resultado(s.geracao, "janela-1", "Editor");
        assert!(!aceitar_resultado(&s, "janela-2", &atrasado));
        // A resposta da janela atual é aceita e não traz nada da anterior.
        let atual = resultado(s.geracao, "janela-2", "Navegador");
        assert!(aceitar_resultado(&s, "janela-2", &atual));
    }

    #[test]
    fn acessibilidade_ok_usa_zero_capturas() {
        let s = ativa();
        let fonte = escolher_fonte(&s, "Editor", true, true);
        assert_eq!(fonte, FonteLeitura::Acessibilidade);
        assert_eq!(fonte.capturas(), 0);
        assert_eq!(
            escolher_fonte(&s, "Editor", true, false),
            FonteLeitura::Acessibilidade
        );
    }

    #[test]
    fn falha_de_acessibilidade_limita_imagem_a_janela_autorizada() {
        let s = ativa();
        let fonte = escolher_fonte(&s, "Editor", false, true);
        assert_eq!(fonte, FonteLeitura::ImagemDaJanela);
        assert_eq!(fonte.capturas(), limite_capturas_por_pedido());
        assert_eq!(limite_capturas_por_pedido(), 1);
        // Sem autorização para a janela, não há imagem.
        assert_eq!(
            escolher_fonte(&s, "Editor", false, false),
            FonteLeitura::Nenhuma
        );
        // App fora da lista nunca é lido, nem por imagem.
        assert_eq!(
            escolher_fonte(&s, "Mail", false, true),
            FonteLeitura::Nenhuma
        );
    }

    #[test]
    fn pausar_impede_nova_leitura() {
        let s = ativa();
        let pausada = aplicar(&s, Evento::Pausar);
        assert_eq!(pausada.estado, Estado::Pausada);
        assert!(!pode_ler(&pausada, "Editor"));
        assert_eq!(
            escolher_fonte(&pausada, "Editor", true, true),
            FonteLeitura::Nenhuma
        );
        // Um resultado lido antes da pausa não volta depois do Retomar.
        let antes_da_pausa = resultado(s.geracao, "janela-1", "Editor");
        let retomada = aplicar(&pausada, Evento::Retomar);
        assert_eq!(retomada.estado, Estado::Ativa);
        assert!(pode_ler(&retomada, "Editor"));
        assert!(!aceitar_resultado(&retomada, "janela-1", &antes_da_pausa));
    }

    #[test]
    fn trocar_janela_bloquear_apresentar_ou_revogar_nao_le() {
        let s = ativa();
        let eventos = vec![
            Evento::WindowsBloqueou,
            Evento::ApresentacaoIniciou,
            Evento::RevogarAcesso,
        ];
        for evento in eventos {
            let nova = aplicar(&s, evento.clone());
            assert!(!pode_ler(&nova, "Editor"), "{evento:?} deixou ler");
            assert!(!aceitar_resultado(
                &nova,
                "janela-1",
                &resultado(nova.geracao, "janela-1", "Editor")
            ));
        }
    }

    #[test]
    fn desbloquear_nao_reativa_sozinho() {
        let bloqueada = aplicar(&ativa(), Evento::WindowsBloqueou);
        assert_eq!(bloqueada.estado, Estado::BloqueadaPeloWindows);
        let desbloqueada = aplicar(&bloqueada, Evento::WindowsDesbloqueou);
        assert_eq!(desbloqueada.estado, Estado::Pausada);
        assert!(!pode_ler(&desbloqueada, "Editor"));
        let retomada = aplicar(&desbloqueada, Evento::Retomar);
        assert_eq!(retomada.estado, Estado::Ativa);
    }

    #[test]
    fn apresentacao_terminar_nao_reativa() {
        let apresentando = aplicar(&ativa(), Evento::ApresentacaoIniciou);
        assert_eq!(apresentando.estado, Estado::Apresentacao);
        assert_eq!(indicador(&apresentando), "Apresentação");
        let terminou = aplicar(&apresentando, Evento::ApresentacaoTerminou);
        assert_eq!(terminou.estado, Estado::Pausada);
        assert!(!pode_ler(&terminou, "Editor"));
    }

    #[test]
    fn revogar_descarta_resultado_atrasado() {
        let s = ativa();
        let atrasado = resultado(s.geracao, "janela-1", "Editor");
        let revogada = aplicar(&s, Evento::RevogarAcesso);
        assert_eq!(revogada.estado, Estado::Encerrada);
        assert!(revogada.apps_permitidos.is_empty());
        assert!(!aceitar_resultado(&revogada, "janela-1", &atrasado));
        // Ligar de novo sobe a geração: o resultado da sessão antiga continua descartado.
        let nova = aplicar(
            &revogada,
            Evento::LigarManual {
                apps: vec!["Editor".to_string()],
            },
        );
        assert!(nova.geracao > s.geracao);
        assert!(!aceitar_resultado(&nova, "janela-1", &atrasado));
    }

    #[test]
    fn modo_privado_suspende_e_nao_deixa_retomar() {
        let privada = aplicar(&ativa(), Evento::ModoPrivado(true));
        assert_eq!(privada.estado, Estado::Encerrada);
        assert!(privada.privado);
        assert!(!pode_ler(&privada, "Editor"));
        // Enquanto privado, Retomar é ignorado, mesmo depois de outra mudança.
        let tentou = aplicar(&privada, Evento::Retomar);
        assert_eq!(tentou.estado, Estado::Encerrada);
        // Desligar o modo privado não liga sozinho, e Retomar não vale para sessão encerrada.
        let liberada = aplicar(&privada, Evento::ModoPrivado(false));
        assert_eq!(liberada.estado, Estado::Encerrada);
        assert_eq!(
            aplicar(&liberada, Evento::Retomar).estado,
            Estado::Encerrada
        );
        // Só o dono liga de novo, com LigarManual.
        let de_novo = aplicar(
            &liberada,
            Evento::LigarManual {
                apps: vec!["Editor".to_string()],
            },
        );
        assert_eq!(de_novo.estado, Estado::Ativa);
        // Privado também barra o LigarManual, mesmo após encerrar.
        let encerrada = aplicar(&privada, Evento::Encerrar);
        let ligou = aplicar(
            &encerrada,
            Evento::LigarManual {
                apps: vec!["Editor".to_string()],
            },
        );
        assert_eq!(ligou.estado, Estado::Encerrada);
        // Privado em Desligada também não liga.
        let desligada_privada = aplicar(&Sessao::default(), Evento::ModoPrivado(true));
        let tentou_ligar = aplicar(
            &desligada_privada,
            Evento::LigarManual {
                apps: vec!["Editor".to_string()],
            },
        );
        assert_eq!(tentou_ligar.estado, Estado::Desligada);
    }

    #[test]
    fn modo_privado_em_pausa_tambem_encerra_e_nao_retoma() {
        let pausada = aplicar(&ativa(), Evento::Pausar);
        assert_eq!(pausada.estado, Estado::Pausada);
        let privada = aplicar(&pausada, Evento::ModoPrivado(true));
        assert_eq!(privada.estado, Estado::Encerrada);
        let liberada = aplicar(&privada, Evento::ModoPrivado(false));
        assert_eq!(
            aplicar(&liberada, Evento::Retomar).estado,
            Estado::Encerrada
        );
    }

    #[test]
    fn so_o_dono_liga_a_sessao() {
        let encerrada = aplicar(&ativa(), Evento::Encerrar);
        let outros = vec![
            Evento::Pausar,
            Evento::Retomar,
            Evento::Encerrar,
            Evento::WindowsBloqueou,
            Evento::WindowsDesbloqueou,
            Evento::ApresentacaoIniciou,
            Evento::ApresentacaoTerminou,
            Evento::RevogarAcesso,
            Evento::ModoPrivado(false),
        ];
        for inicial in [Sessao::default(), encerrada] {
            for evento in outros.clone() {
                let depois = aplicar(&inicial, evento.clone());
                assert_ne!(depois.estado, Estado::Ativa, "{evento:?} ligou a sessão");
                assert!(!pode_ler(&depois, "Editor"));
            }
        }
        // O dono liga, e só ele.
        let ligada = aplicar(
            &Sessao::default(),
            Evento::LigarManual {
                apps: vec!["Editor".to_string()],
            },
        );
        assert_eq!(ligada.estado, Estado::Ativa);
    }

    #[test]
    fn encerrar_nao_reativa_automaticamente() {
        let encerrada = aplicar(&ativa(), Evento::Encerrar);
        assert_eq!(encerrada.estado, Estado::Encerrada);
        let eventos = vec![
            Evento::WindowsDesbloqueou,
            Evento::Retomar,
            Evento::ApresentacaoTerminou,
            Evento::ModoPrivado(false),
            Evento::Pausar,
            Evento::WindowsBloqueou,
            Evento::ApresentacaoIniciou,
        ];
        for evento in eventos {
            let depois = aplicar(&encerrada, evento.clone());
            assert_eq!(
                depois.estado,
                Estado::Encerrada,
                "{evento:?} saiu de Encerrada"
            );
        }
    }

    #[test]
    fn sugere_abrir_pauta_com_motivo() {
        let s = ativa();
        let agora = 1_000_000;
        let sugestao = sugerir(
            &s,
            "Editor",
            "janela-1",
            agora,
            Some(agora + 5 * MIN),
            true,
            10 * MIN,
        )
        .expect("deveria sugerir");
        assert_eq!(sugestao.rotulo, "Abrir pauta");
        assert_eq!(
            sugestao.motivo,
            "Há uma reunião em 5 min e a pauta está disponível."
        );
        assert_eq!(sugestao.janela_id, "janela-1");
        // 30 s de antecedência arredonda para 1 min.
        let perto = sugerir(
            &s,
            "Editor",
            "janela-1",
            agora,
            Some(agora + 30_000),
            true,
            10 * MIN,
        );
        assert!(perto.is_some_and(|s| s.motivo.starts_with("Há uma reunião em 1 min")));
    }

    #[test]
    fn sem_pauta_ou_sem_leitura_nao_sugere() {
        let s = ativa();
        let agora = 1_000_000;
        let inicio = Some(agora + 5 * MIN);
        // Sem pauta disponível.
        assert!(sugerir(&s, "Editor", "janela-1", agora, inicio, false, 10 * MIN).is_none());
        // Sessão pausada, app fora da lista ou modo privado: sem leitura, sem sugestão.
        let pausada = aplicar(&s, Evento::Pausar);
        assert!(sugerir(
            &pausada,
            "Editor",
            "janela-1",
            agora,
            inicio,
            true,
            10 * MIN
        )
        .is_none());
        assert!(sugerir(&s, "Mail", "janela-1", agora, inicio, true, 10 * MIN).is_none());
        let privada = aplicar(&s, Evento::ModoPrivado(true));
        assert!(sugerir(
            &privada,
            "Editor",
            "janela-1",
            agora,
            inicio,
            true,
            10 * MIN
        )
        .is_none());
        // Sem reunião, fora da margem ou já começada.
        assert!(sugerir(&s, "Editor", "janela-1", agora, None, true, 10 * MIN).is_none());
        assert!(sugerir(
            &s,
            "Editor",
            "janela-1",
            agora,
            Some(agora + 30 * MIN),
            true,
            10 * MIN
        )
        .is_none());
        assert!(sugerir(
            &s,
            "Editor",
            "janela-1",
            agora,
            Some(agora - MIN),
            true,
            10 * MIN
        )
        .is_none());
    }

    #[test]
    fn clique_com_janela_trocada_e_recusado() {
        let s = ativa();
        assert!(revalidar_clique(&s, "janela-1", "janela-2", true).is_err());
        assert!(revalidar_clique(&s, "janela-1", "janela-1", false).is_err());
        assert!(revalidar_clique(&s, "janela-1", "janela-1", true).is_ok());
        let pausada = aplicar(&s, Evento::Pausar);
        assert!(revalidar_clique(&pausada, "janela-1", "janela-1", true).is_err());
    }

    #[test]
    fn indicador_visivel_quando_ativa() {
        assert_eq!(indicador(&ativa()), "Observando");
        let estados = [
            (Estado::Desligada, "Desligada"),
            (Estado::Pausada, "Pausada"),
            (Estado::BloqueadaPeloWindows, "Bloqueada"),
            (Estado::Apresentacao, "Apresentação"),
            (Estado::Encerrada, "Desligada"),
        ];
        for (estado, texto) in estados {
            let s = Sessao {
                estado,
                ..Sessao::default()
            };
            assert_eq!(indicador(&s), texto);
        }
    }

    #[test]
    fn situacao_da_ilha_tem_so_tres_valores() {
        let com = |estado| Sessao {
            estado,
            ..Sessao::default()
        };
        assert_eq!(situacao(&ativa()), Situacao::Observando);
        for estado in [
            Estado::Pausada,
            Estado::BloqueadaPeloWindows,
            Estado::Apresentacao,
        ] {
            assert_eq!(situacao(&com(estado)), Situacao::Pausada, "{estado:?}");
        }
        for estado in [Estado::Desligada, Estado::Encerrada] {
            assert_eq!(situacao(&com(estado)), Situacao::Encerrada, "{estado:?}");
        }
    }

    #[test]
    fn visao_expoe_so_situacao_e_desde_quando() {
        let mut obs = Observacao::default();
        obs = obs.aplicar(
            Evento::LigarManual {
                apps: vec!["Editor Secreto".to_string()],
            },
            1_000,
        );
        let visao = obs.visao();
        assert_eq!(visao.situacao, Situacao::Observando);
        assert_eq!(visao.desde_ms, 1_000);
        // O JSON que vai para a ilha tem só as duas chaves e nenhum nome de app.
        let json = serde_json::to_value(visao).unwrap();
        let chaves: Vec<&str> = json
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(chaves.len(), 2);
        assert!(chaves.contains(&"situacao") && chaves.contains(&"desdeMs"));
        assert_eq!(json["situacao"], "observando");
        assert!(!json.to_string().contains("Editor Secreto"));
    }

    #[test]
    fn desde_quando_muda_so_quando_a_situacao_muda() {
        let obs = Observacao::default();
        let obs = obs.aplicar(
            Evento::LigarManual {
                apps: vec!["Editor".to_string()],
            },
            1_000,
        );
        assert_eq!(obs.visao().desde_ms, 1_000);
        // Pausar muda a situação: o instante novo vale.
        let obs = obs.aplicar(Evento::Pausar, 2_000);
        assert_eq!(obs.visao().situacao, Situacao::Pausada);
        assert_eq!(obs.visao().desde_ms, 2_000);
        // Apresentação de uma sessão pausada continua "pausada": o instante fica.
        let obs = obs.aplicar(Evento::ApresentacaoIniciou, 3_000);
        assert_eq!(obs.visao().desde_ms, 2_000);
        // Encerrar muda; encerrar de novo não muda o instante.
        let obs = obs.aplicar(Evento::Encerrar, 4_000);
        assert_eq!(obs.visao().situacao, Situacao::Encerrada);
        assert_eq!(obs.visao().desde_ms, 4_000);
        let outra_vez = obs.aplicar(Evento::Encerrar, 5_000);
        assert_eq!(outra_vez.visao().desde_ms, 4_000);
    }

    #[test]
    fn encerrar_sessao_desligada_mostra_encerrada_sem_ligar() {
        let obs = Observacao::default().aplicar(Evento::Encerrar, 9_000);
        assert_eq!(obs.visao().situacao, Situacao::Encerrada);
        assert_ne!(obs.sessao.estado, Estado::Ativa);
    }
}
