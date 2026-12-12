//! J14: o pedido falado entra no chat do Lumen.
//!
//! O texto reconhecido depois de « OK Coucou » (e o da tecla de comando que as regras de `command`
//! não entendem) vira um turno de `chat_send_with_mochi`, o mesmo do chat digitado: as mesmas
//! ferramentas, as mesmas permissões, os mesmos cartões. Este arquivo não tem registro de
//! ferramentas, nem permissão, nem aprovação próprios.
//!
//! - Ação de risco médio ou alto: o cartão é o mesmo e só o clique aprova (`TauriApprovalRequester`).
//!   Enquanto um cartão espera, o que se diz não vira turno: dizer "sim" não aprova nem cancela
//!   o cartão (`decidir`), e o Lumen avisa que aguarda o clique (por voz se a saída de voz estiver
//!   ligada; com "Só texto" o aviso aparece só em texto na pílula).
//! - Nada aqui grava áudio: o texto vem de `speech::transcribe`, de amostras em memória.
//!
//! Só consulta o estado do chat enquanto um turno falado corre (um temporizador de 300 ms dentro do
//! turno); nada fica ligado com a ilha escondida.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use super::{brain, show, VoiceView};
use crate::mochi::MochiRuntime;

/// Um pedido falado maior que isto é cortado: ninguém dita um parágrafo para o chat.
pub const MAX_PEDIDO: usize = 1000;

/// Um turno falado está em andamento (o atalho de comando o para).
static TURNO_VOZ: AtomicBool = AtomicBool::new(false);

pub fn turno_em_andamento() -> bool {
    TURNO_VOZ.load(Ordering::Relaxed)
}

/// O texto reconhecido, pronto para o chat: espaços normalizados e no máximo `MAX_PEDIDO` letras.
/// `None` quando não sobrou nada.
pub fn pedido_do_texto(heard: &str) -> Option<String> {
    let limpo = heard.split_whitespace().collect::<Vec<_>>().join(" ");
    if limpo.is_empty() {
        return None;
    }
    Some(limpo.chars().take(MAX_PEDIDO).collect())
}

/// O que fazer com uma frase ouvida.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Destino {
    /// Um turno do chat, com este texto.
    Enviar(String),
    /// Há um cartão esperando o clique: a frase não faz nada.
    AguardarClique,
    /// Nada utilizável.
    Vazio,
}

/// Decide pela frase e pelo estado do cartão. Com um cartão em aberto, nenhuma frase (nem "sim",
/// nem "aprovar") começa turno, aprova ou cancela: só o clique decide.
pub fn decidir(heard: &str, cartao_aguardando: bool) -> Destino {
    let Some(pedido) = pedido_do_texto(heard) else {
        return Destino::Vazio;
    };
    if cartao_aguardando {
        return Destino::AguardarClique;
    }
    Destino::Enviar(pedido)
}

/// O aviso sai uma vez por cartão: quando ele aparece, não a cada olhada.
pub fn precisa_avisar(pendente: bool, ja_avisado: bool) -> bool {
    pendente && !ja_avisado
}

pub fn aviso_clique() -> String {
    crate::i18n::t("Waiting for your click on the card.")
}

fn resposta(res: Result<crate::chat::ChatReply, String>) -> brain::Reply {
    match res {
        Ok(reply) => brain::Reply {
            text: brain::spoken_text(&reply.text),
            acted: true,
        },
        Err(err) => {
            // O erro pode citar o pedido: o registro leva só o tamanho.
            crate::log::line(format!(
                "voice: chat turn failed ({} caracteres)",
                err.chars().count()
            ));
            brain::Reply {
                text: crate::i18n::t("The chat could not answer."),
                acted: false,
            }
        }
    }
}

/// O pedido falado, pelo caminho do chat. Bloqueia a thread da voz até o turno acabar.
pub fn pedir(app: &AppHandle, heard: &str) -> brain::Reply {
    let runtime = app.state::<MochiRuntime>().inner().clone();
    match decidir(heard, runtime.has_pending_approval()) {
        Destino::Vazio => brain::Reply {
            text: crate::i18n::t("The chat could not answer."),
            acted: false,
        },
        Destino::AguardarClique => brain::Reply {
            text: aviso_clique(),
            acted: false,
        },
        Destino::Enviar(texto) => {
            TURNO_VOZ.store(true, Ordering::Relaxed);
            let reply = tauri::async_runtime::block_on(turno(app, &runtime, texto));
            TURNO_VOZ.store(false, Ordering::Relaxed);
            reply
        }
    }
}

async fn turno(app: &AppHandle, runtime: &MochiRuntime, texto: String) -> brain::Reply {
    let fut = crate::chat_voice_turn(app, texto);
    tokio::pin!(fut);
    let mut avisado = false;
    loop {
        tokio::select! {
            res = &mut fut => return resposta(res),
            _ = tokio::time::sleep(Duration::from_millis(300)) => {
                let pendente = runtime.has_pending_approval();
                if precisa_avisar(pendente, avisado) {
                    avisar(app);
                }
                avisado = pendente;
            }
        }
    }
}

/// Mostra e, se a saída de voz estiver ligada, diz que o Lumen aguarda o clique.
fn avisar(app: &AppHandle) {
    let texto = aviso_clique();
    show(
        app,
        Some(VoiceView {
            phase: "speaking".into(),
            heard: String::new(),
            answer: texto.clone(),
        }),
    );
    let app = app.clone();
    std::thread::Builder::new()
        .name("lumen-voice-aviso".into())
        .spawn(move || super::speak(&app, &texto))
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_spoken_text_is_cleaned_and_bounded() {
        assert_eq!(
            pedido_do_texto("  volume   20%  \n").as_deref(),
            Some("volume 20%")
        );
        assert_eq!(pedido_do_texto("   "), None);
        let longo = "a".repeat(MAX_PEDIDO + 50);
        assert_eq!(pedido_do_texto(&longo).unwrap().chars().count(), MAX_PEDIDO);
    }

    #[test]
    fn a_spoken_request_becomes_a_chat_turn() {
        assert_eq!(
            decidir("Volume 20%.", false),
            Destino::Enviar("Volume 20%.".into())
        );
        assert_eq!(decidir("", false), Destino::Vazio);
    }

    #[test]
    fn saying_yes_never_approves_or_cancels_a_waiting_card() {
        for frase in [
            "sim",
            "Sim.",
            "pode",
            "aprovar",
            "permitir sempre",
            "ok",
            "volume 20%",
        ] {
            assert_eq!(decidir(frase, true), Destino::AguardarClique, "{frase}");
        }
    }

    #[test]
    fn the_notice_comes_once_per_card() {
        assert!(precisa_avisar(true, false));
        assert!(!precisa_avisar(true, true));
        assert!(!precisa_avisar(false, false));
        assert!(!precisa_avisar(false, true));
    }

    #[test]
    fn the_notice_text_exists() {
        assert!(!aviso_clique().is_empty());
    }

    /// J14.3: nenhum código de voz grava áudio em disco. O reconhecimento recebe as amostras em
    /// memória; só o Notetaker (`notes/`, `speech/audio.rs`) tem um gravador de WAV, e nenhum
    /// arquivo de voz o usa nem escreve arquivos.
    #[test]
    fn voice_code_never_writes_audio_to_disk() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("voice");
        let proibidos = [
            "WavWriter",
            "File::create",
            "fs::write",
            "OpenOptions",
            ".wav\"",
            "create_new(",
        ];
        let mut lidos = 0;
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                continue;
            }
            let src = std::fs::read_to_string(&path).unwrap();
            // O código de produção termina onde começa o módulo de testes.
            let producao = src.split("#[cfg(test)]").next().unwrap();
            for p in proibidos {
                assert!(!producao.contains(p), "{} usa {p}", path.display());
            }
            lidos += 1;
        }
        assert!(lidos >= 5, "os arquivos de voz não foram encontrados");
    }
}
