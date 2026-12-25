// Áudios do WhatsApp pessoal transcritos no PC (J1.6, D14, D23): o mesmo modelo do ditado do Lumen
// (`speech/`, o que o Anotador também usa), sem nenhuma chamada de rede além da ponte em loopback.
//
// O caminho de um áudio: a ponte entrega os bytes (`Provider::bridge_media`, a única chamada não-GET,
// que só lê) → decodifica para 16 kHz mono (WAV direto; qualquer outro formato, como o Ogg/Opus
// dos recados de voz, pelo `ffmpeg` do PC, sem rede) → o modelo de ditado → texto. O arquivo
// temporário que o `ffmpeg` precisa é apagado ao fim, com sucesso ou falha (um guarda que apaga ao
// sair). Imagem, vídeo, documento e figurinha nunca chegam aqui: continuam rótulo.
//
// Até 5 min o áudio é transcrito direto (fica na frente da fila); acima disso entra no fim, e um
// só é transcrito por vez, em segundo plano, sem travar a leitura das conversas.
//
// Privacidade (D2, D24): este arquivo não escreve em log nenhum. Cada falha vira um código fixo
// (`Code`) que o `pessoal::audit` registra; o texto transcrito só vai para a cópia cifrada.

use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use super::model::{Media, Message};
use super::provider::{Provider, WaError};
use crate::speech::{self, DictationProfile};

/// Até aqui o áudio é transcrito direto (D14); acima, entra na fila.
pub const SHORT_SECS: u32 = 300;
/// Acima disto nem se baixa: meia hora de áudio decodificado são ~115 MB de amostras.
pub const MAX_SECS: u32 = 1800;
/// O que se aceita baixar de um áudio (a ponte aceita até 25 MiB).
pub const MAX_BYTES: u64 = 20 * 1024 * 1024;

/// Por que um áudio ficou como "[áudio]": só um código fixo vai para o log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Code {
    /// Nenhum modelo de ditado instalado (nem o do ditado, nem o Whisper).
    NoModel,
    /// A ponte não tem mais o anexo (chave de mídia ausente, recebido antes do patch…).
    NotAvailable,
    TooLong,
    TooBig,
    /// A ponte não respondeu ou recusou a leitura.
    Download,
    /// O formato não é WAV e não há `ffmpeg` no PC.
    NoDecoder,
    Decode,
    /// O modelo não ouviu fala nenhuma.
    Empty,
}

impl Code {
    pub fn audit_word(self) -> &'static str {
        match self {
            Code::NoModel => "audio-sem-modelo",
            Code::NotAvailable => "audio-indisponivel",
            Code::TooLong => "audio-longo-demais",
            Code::TooBig => "audio-grande-demais",
            Code::Download => "audio-nao-baixou",
            Code::NoDecoder => "audio-sem-decodificador",
            Code::Decode => "audio-nao-decodificou",
            Code::Empty => "audio-sem-fala",
        }
    }
}

// ── A fila ────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Job {
    pub chat: String,
    pub id: String,
    /// A duração que a ponte informou; sem ela o áudio é tratado como longo (fila).
    pub seconds: Option<u32>,
}

impl Job {
    pub fn is_short(&self) -> bool {
        self.seconds.is_some_and(|s| s <= SHORT_SECS)
    }
}

/// Os áudios por transcrever, um por vez (`pop`): os curtos na frente dos longos e, em cada fila,
/// em ordem de chegada (FIFO) para não deixar áudios mais antigos para trás.
#[derive(Debug, Default)]
pub struct Queue {
    short: VecDeque<Job>,
    long: VecDeque<Job>,
    /// O áudio atualmente em transcrição pelo trabalhador (já saiu da fila, mas ainda não terminou).
    in_flight: Option<(String, String)>,
    /// Já enfileirados (ou tentados) nesta sessão: um áudio não é tentado duas vezes.
    seen: HashSet<(String, String)>,
}

/// Quantos áudios o `seen` lembra antes de recomeçar (um teto de memória, não de uso).
const SEEN_MAX: usize = 5_000;

impl Queue {
    /// Falso quando o áudio já foi enfileirado ou tentado.
    pub fn push(&mut self, job: Job) -> bool {
        if self.seen.len() >= SEEN_MAX {
            self.seen.clear();
        }
        if !self.seen.insert((job.chat.clone(), job.id.clone())) {
            return false;
        }
        if job.is_short() {
            self.short.push_back(job)
        } else {
            self.long.push_back(job)
        }
        true
    }

    pub fn pop(&mut self) -> Option<Job> {
        let job = self.short.pop_front().or_else(|| self.long.pop_front());
        self.in_flight = job.as_ref().map(|j| (j.chat.clone(), j.id.clone()));
        job
    }

    /// Marca que o áudio em transcrição terminou (com sucesso ou falha).
    pub fn finish(&mut self, chat: &str, id: &str) {
        if self
            .in_flight
            .as_ref()
            .is_some_and(|(c, m)| c == chat && m == id)
        {
            self.in_flight = None;
        }
    }

    /// Instantâneo das chaves `(chat, id)` na fila ou em transcrição ativa.
    pub fn pending_keys(&self) -> HashSet<(String, String)> {
        self.short
            .iter()
            .chain(self.long.iter())
            .map(|j| (j.chat.clone(), j.id.clone()))
            .chain(self.in_flight.iter().cloned())
            .collect()
    }

    pub fn len(&self) -> usize {
        self.short.len() + self.long.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Esquece tudo (o Lumen fechou, a leitura foi desligada).
    pub fn clear(&mut self) {
        self.short.clear();
        self.long.clear();
        self.in_flight = None;
        self.seen.clear();
    }
}

/// Os áudios sem texto de uma conversa lida. Imagem, vídeo, documento e figurinha ficam de fora.
pub fn jobs_from(messages: &[Message]) -> Vec<Job> {
    messages
        .iter()
        .filter(|m| m.text.trim().is_empty())
        .filter_map(|m| match m.media {
            Media::Audio { seconds } | Media::Voice { seconds } => Some(Job {
                chat: m.chat.clone(),
                id: m.id.clone(),
                seconds,
            }),
            _ => None,
        })
        .collect()
}

/// O que vai para a cópia no lugar do rótulo: o texto, ainda marcado como vindo de um áudio.
pub fn label(transcript: &str) -> String {
    format!("[áudio] {}", transcript.trim())
}

// ── O modelo ──────────────────────────────────────────────────────────────────

/// Amostras de 16 kHz mono → o texto, ou nada quando o modelo não deu resultado.
pub type Transcriber = Arc<dyn Fn(&[f32]) -> Option<String> + Send + Sync>;

/// O modelo do ditado: o que o usuário escolheu ou, não estando instalado, o Whisper (a mesma regra
/// do Anotador, `notes::idea_profile`). Sem nenhum instalado, nada: o áudio fica "[áudio]".
pub fn dictation_transcriber(chosen: DictationProfile) -> Option<Transcriber> {
    let profile = [chosen, DictationProfile::Whisper]
        .into_iter()
        .find(|p| speech::profile_ready(*p))?;
    Some(Arc::new(move |samples: &[f32]| {
        speech::transcribe_profile_exact(profile, samples).map(|t| t.text)
    }))
}

// ── Decodificar ───────────────────────────────────────────────────────────────

fn le_u16(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?))
}

fn le_u32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

/// Um WAV PCM de 16 bits (1 ou 2 canais) em amostras de 16 kHz mono. None para qualquer outra coisa.
pub fn decode_wav(bytes: &[u8]) -> Option<Vec<f32>> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let (mut channels, mut rate, mut data): (u16, u32, Option<&[u8]>) = (0, 0, None);
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let id = &bytes[at..at + 4];
        let len = le_u32(bytes, at + 4)? as usize;
        let body = at + 8;
        let end = body.saturating_add(len).min(bytes.len());
        match id {
            b"fmt " => {
                let (tag, ch, sr, bits) = (
                    le_u16(bytes, body)?,
                    le_u16(bytes, body + 2)?,
                    le_u32(bytes, body + 4)?,
                    le_u16(bytes, body + 14)?,
                );
                // 1 = PCM; 0xFFFE = extensível (o SAPI do Windows e outros gravam PCM assim).
                if !(tag == 1 || tag == 0xFFFE) || bits != 16 || !(1..=2).contains(&ch) || sr == 0 {
                    return None;
                }
                (channels, rate) = (ch, sr);
            }
            b"data" => {
                data = Some(&bytes[body..end]);
                break;
            }
            _ => {}
        }
        at = body.saturating_add(len).saturating_add(len & 1);
    }
    let data = data?;
    if channels == 0 {
        return None;
    }
    let mono: Vec<f32> = data
        .chunks_exact(2 * channels as usize)
        .map(|frame| {
            frame
                .as_chunks::<2>()
                .0
                .iter()
                .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0)
                .sum::<f32>()
                / channels as f32
        })
        .collect();
    let mut out =
        Vec::with_capacity(mono.len() * speech::SAMPLE_RATE as usize / rate as usize + 64);
    speech::audio::Resampler::new(rate).process(&mono, &mut out);
    Some(out)
}

/// Um arquivo temporário que se apaga sozinho ao sair, com sucesso, erro ou pânico.
pub struct TempAudio(PathBuf);

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

impl TempAudio {
    /// O nome não leva id de conversa nem de mensagem: só o processo e um contador.
    pub fn write(dir: &Path, bytes: &[u8]) -> std::io::Result<TempAudio> {
        crate::platform::ensure_private_dir(dir)?;
        let path = dir.join(format!(
            "a-{}-{}.bin",
            std::process::id(),
            TEMP_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let guard = TempAudio(path);
        std::fs::write(&guard.0, bytes)?;
        Ok(guard)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempAudio {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Os argumentos do `ffmpeg`: o arquivo para 16 kHz mono de 16 bits na saída padrão. Só o protocolo
/// `file` é permitido, então ele nunca abre uma conexão de rede (D2, "sem rede"), e `-t` limita o tamanho.
pub fn ffmpeg_args(input: &Path) -> Vec<std::ffi::OsString> {
    let mut args: Vec<std::ffi::OsString> = [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-protocol_whitelist",
        "file",
        "-i",
    ]
    .iter()
    .map(Into::into)
    .collect();
    args.push(input.as_os_str().to_os_string());
    for a in [
        "-vn",
        "-t",
        &MAX_SECS.to_string(),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "s16le",
        "-",
    ] {
        args.push(a.into());
    }
    args
}

fn decode_with_ffmpeg(ffmpeg: &Path, tmp_dir: &Path, bytes: &[u8]) -> Result<Vec<f32>, Code> {
    let temp = TempAudio::write(tmp_dir, bytes).map_err(|_| Code::Decode)?;
    let mut cmd = Command::new(ffmpeg);
    cmd.args(ffmpeg_args(temp.path()))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    crate::platform::no_console(&mut cmd);
    let output = cmd.output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            Code::NoDecoder
        } else {
            Code::Decode
        }
    })?;
    drop(temp);
    if !output.status.success() || output.stdout.len() < 2 {
        return Err(Code::Decode);
    }
    Ok(output
        .stdout
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0)
        .collect())
}

/// Bytes de um áudio → amostras de 16 kHz mono.
pub fn decode(bytes: &[u8], ffmpeg: &Path, tmp_dir: &Path) -> Result<Vec<f32>, Code> {
    match decode_wav(bytes) {
        Some(samples) => Ok(samples),
        None => decode_with_ffmpeg(ffmpeg, tmp_dir, bytes),
    }
}

/// Um áudio por vez em todo o app (ponte pessoal e conversas ao vivo).
pub static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// O modelo que o dono escolheu para o ditado (a mesma escolha do Anotador e do ditado).
pub fn dictation_profile(app: Option<&tauri::AppHandle>) -> DictationProfile {
    app.and_then(crate::flow::get)
        .map(|flow| {
            DictationProfile::from_pref(
                &flow
                    .store
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .prefs
                    .speech_model,
            )
        })
        .unwrap_or(DictationProfile::Whisper)
}

// ── Um áudio, da ponte ao texto ───────────────────────────────────────────────

/// O que um áudio precisa: onde pôr o temporário, o `ffmpeg` e o modelo.
#[derive(Clone)]
pub struct Env {
    pub tmp_dir: PathBuf,
    pub ffmpeg: PathBuf,
    pub transcribe: Transcriber,
}

fn code_of(error: &WaError) -> Code {
    match error {
        WaError::Refused(why) if why.contains("exceeds max_bytes") => Code::TooBig,
        WaError::Refused(why)
            if why.contains("not found")
                || why.contains("not available")
                || why.contains("not downloadable") =>
        {
            Code::NotAvailable
        }
        _ => Code::Download,
    }
}

/// Baixa (só leitura), decodifica e transcreve um áudio. O texto sai daqui só para a cópia cifrada.
pub async fn process(provider: &Provider, job: &Job, env: &Env) -> Result<String, Code> {
    if job.seconds.is_some_and(|s| s > MAX_SECS) {
        return Err(Code::TooLong);
    }
    let bytes = provider
        .media(&job.chat, &job.id, MAX_BYTES)
        .await
        .map_err(|e| code_of(&e))?;
    let env = env.clone();
    tauri::async_runtime::spawn_blocking(move || transcribe_bytes(&bytes, &env))
        .await
        .map_err(|_| Code::Decode)?
}

/// A parte sem rede: bytes de áudio → texto, com o modelo e o `ffmpeg` do PC.
pub fn transcribe_bytes(bytes: &[u8], env: &Env) -> Result<String, Code> {
    let samples = decode(bytes, &env.ffmpeg, &env.tmp_dir)?;
    if samples.len() > MAX_SECS as usize * speech::SAMPLE_RATE as usize {
        return Err(Code::TooLong);
    }
    let text = (env.transcribe)(&samples).unwrap_or_default();
    if text.trim().is_empty() {
        Err(Code::Empty)
    } else {
        Ok(text.trim().to_string())
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    fn voice(id: &str, seconds: Option<u32>) -> Message {
        let mut m = Message::new(
            id,
            "5500000000001@s.whatsapp.net",
            "5500000000001@s.whatsapp.net",
            "",
            10,
        );
        m.media = Media::Voice { seconds };
        m
    }

    /// Um WAV PCM de 16 bits sintético (um tom).
    pub fn tone_wav(rate: u32, channels: u16, seconds: f64) -> Vec<u8> {
        let frames = (rate as f64 * seconds) as usize;
        let mut pcm = Vec::new();
        for i in 0..frames {
            let s = ((2.0 * std::f64::consts::PI * 440.0 * i as f64 / rate as f64).sin() * 8000.0)
                as i16;
            for _ in 0..channels {
                pcm.extend_from_slice(&s.to_le_bytes());
            }
        }
        let mut out = Vec::new();
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(36 + pcm.len() as u32).to_le_bytes());
        out.extend_from_slice(b"WAVEfmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&channels.to_le_bytes());
        out.extend_from_slice(&rate.to_le_bytes());
        out.extend_from_slice(&(rate * 2 * channels as u32).to_le_bytes());
        out.extend_from_slice(&(2 * channels).to_le_bytes());
        out.extend_from_slice(&16u16.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
        out.extend_from_slice(&pcm);
        out
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lumen-voz-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn only_audio_without_text_becomes_a_job_and_the_rest_stays_a_label() {
        let mut image = Message::new("2", "c", "c", "", 10);
        image.media = Media::Image;
        let mut video = Message::new("3", "c", "c", "", 10);
        video.media = Media::Video;
        let mut document = Message::new("4", "c", "c", "", 10);
        document.media = Media::Document { name: None };
        let mut sticker = Message::new("5", "c", "c", "", 10);
        sticker.media = Media::Sticker;
        let mut audio = voice("6", Some(40));
        audio.media = Media::Audio { seconds: Some(40) };
        let mut captioned = voice("7", Some(5));
        captioned.text = "legenda".into();
        let text = Message::new("8", "c", "c", "oi", 10);
        let jobs = jobs_from(&[
            voice("1", Some(12)),
            image,
            video,
            document,
            sticker,
            audio,
            captioned,
            text,
        ]);
        assert_eq!(
            jobs.iter().map(|j| j.id.as_str()).collect::<Vec<_>>(),
            ["1", "6"]
        );
    }

    #[test]
    fn up_to_five_minutes_goes_first_and_longer_waits_one_at_a_time() {
        let job = |id: &str, seconds: Option<u32>| Job {
            chat: "c".into(),
            id: id.into(),
            seconds,
        };
        let mut q = Queue::default();
        assert!(q.push(job("longo", Some(SHORT_SECS + 1))));
        assert!(q.push(job("sem-duracao", None)));
        assert!(q.push(job("curto1", Some(SHORT_SECS))));
        assert!(q.push(job("curto2", Some(3))));
        // Já enfileirado: não entra de novo (nem depois de sair, para não ser tentado outra vez).
        assert!(!q.push(job("curto1", Some(SHORT_SECS))));
        assert_eq!(q.len(), 4);
        let order: Vec<String> = std::iter::from_fn(|| q.pop()).map(|j| j.id).collect();
        assert_eq!(order, ["curto1", "curto2", "longo", "sem-duracao"]);
        assert!(q.is_empty());
        assert!(
            !q.push(job("longo", Some(SHORT_SECS + 1))),
            "já tentado nesta sessão"
        );
        q.clear();
        assert!(q.push(job("longo", Some(SHORT_SECS + 1))));
    }

    #[test]
    fn queue_tracks_pending_while_queued_and_in_flight_until_finish() {
        let job = |id: &str, seconds: Option<u32>| Job {
            chat: "c".into(),
            id: id.into(),
            seconds,
        };
        let mut q = Queue::default();
        assert!(q.push(job("a1", Some(10))));
        assert!(q.push(job("a2", Some(20))));
        let keys = q.pending_keys();
        assert!(keys.contains(&("c".into(), "a1".into())));
        assert!(keys.contains(&("c".into(), "a2".into())));
        assert_eq!(keys.len(), 2);

        let first = q.pop().unwrap();
        assert_eq!(first.id, "a1");
        let keys = q.pending_keys();
        assert!(
            keys.contains(&("c".into(), "a1".into())),
            "continua pendente enquanto está em transcrição"
        );
        assert!(keys.contains(&("c".into(), "a2".into())));

        q.finish("c", "a1");
        let keys = q.pending_keys();
        assert!(!keys.contains(&("c".into(), "a1".into())));
        assert!(keys.contains(&("c".into(), "a2".into())));
        assert_eq!(keys.len(), 1);
    }

    #[test]
    fn a_wav_becomes_16k_mono_whatever_it_came_as() {
        let mono16 = decode_wav(&tone_wav(16_000, 1, 1.0)).unwrap();
        assert_eq!(mono16.len(), 16_000);
        let stereo22 = decode_wav(&tone_wav(22_050, 2, 1.0)).unwrap();
        assert!(
            (stereo22.len() as i64 - 16_000).abs() < 64,
            "{}",
            stereo22.len()
        );
        assert!(
            stereo22.iter().any(|s| s.abs() > 0.1),
            "o tom sobrevive à reamostragem"
        );
        // Não é WAV PCM de 16 bits: quem decodifica é o ffmpeg.
        assert!(decode_wav(b"OggS\0\x02").is_none());
        assert!(decode_wav(&[]).is_none());
        let mut float = tone_wav(16_000, 1, 0.1);
        float[20] = 3; // formato 3 (ponto flutuante)
        assert!(decode_wav(&float).is_none());
        // Cabeçalho que mente sobre o tamanho (gravação cortada): lê até o fim.
        let mut cut = tone_wav(16_000, 1, 0.5);
        cut.truncate(cut.len() - 1001);
        assert!(decode_wav(&cut).is_some());
    }

    #[test]
    fn the_ffmpeg_call_can_only_read_a_local_file() {
        let args: Vec<String> = ffmpeg_args(Path::new("C:/tmp/a.bin"))
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        let at = |flag: &str| args.iter().position(|a| a == flag).unwrap();
        assert_eq!(args[at("-protocol_whitelist") + 1], "file");
        assert_eq!(args[at("-i") + 1], "C:/tmp/a.bin");
        assert_eq!(args[at("-ar") + 1], "16000");
        assert_eq!(args[at("-ac") + 1], "1");
        assert!(args.contains(&"-nostdin".to_string()));
        assert_eq!(args.last().unwrap(), "-");
        for netlike in ["http", "tcp", "udp", "rtp", "tls", "ftp", "rtsp"] {
            assert!(
                !args.iter().any(|a| a.starts_with(&format!("{netlike}:"))),
                "{netlike}"
            );
        }
    }

    #[test]
    fn the_temporary_file_is_deleted_after_success_failure_and_without_ffmpeg() {
        let dir = temp_dir("tmp");
        // Sem ffmpeg: o formato de um recado de voz (Ogg) não decodifica, e o temporário some.
        let env = Env {
            tmp_dir: dir.clone(),
            ffmpeg: PathBuf::from("ffmpeg-que-nao-existe-aqui"),
            transcribe: Arc::new(|_| Some("x".into())),
        };
        assert_eq!(
            transcribe_bytes(b"OggS...nao e wav", &env),
            Err(Code::NoDecoder)
        );
        assert!(
            std::fs::read_dir(&dir)
                .map(|mut d| d.next().is_none())
                .unwrap_or(true),
            "sobrou arquivo temporário"
        );
        // O guarda apaga também quando algo falha logo depois de gravar.
        let kept;
        {
            let guard = TempAudio::write(&dir, b"abc").unwrap();
            kept = guard.path().to_path_buf();
            assert!(kept.exists());
        }
        assert!(!kept.exists());
        // WAV: nem chega a tocar o disco.
        let ok = Env {
            transcribe: Arc::new(|samples: &[f32]| Some(format!("{} amostras", samples.len()))),
            ..env.clone()
        };
        assert_eq!(
            transcribe_bytes(&tone_wav(16_000, 1, 2.0), &ok).unwrap(),
            "32000 amostras"
        );
        // O modelo não ouviu fala.
        let silent = Env {
            transcribe: Arc::new(|_| Some("  ".into())),
            ..env.clone()
        };
        assert_eq!(
            transcribe_bytes(&tone_wav(16_000, 1, 1.0), &silent),
            Err(Code::Empty)
        );
        let none = Env {
            transcribe: Arc::new(|_| None),
            ..env
        };
        assert_eq!(
            transcribe_bytes(&tone_wav(16_000, 1, 1.0), &none),
            Err(Code::Empty)
        );
    }

    #[test]
    fn the_transcript_is_marked_as_coming_from_audio() {
        assert_eq!(label("  oi, tudo bem  "), "[áudio] oi, tudo bem");
    }

    #[test]
    fn bridge_errors_become_fixed_codes() {
        assert_eq!(
            code_of(&WaError::Refused("media exceeds max_bytes limit".into())),
            Code::TooBig
        );
        assert_eq!(
            code_of(&WaError::Refused(
                "media key not available for message X".into()
            )),
            Code::NotAvailable
        );
        assert_eq!(
            code_of(&WaError::Refused("message not found in chat".into())),
            Code::NotAvailable
        );
        assert_eq!(code_of(&WaError::Unreachable), Code::Download);
        assert_eq!(
            code_of(&WaError::Refused("HTTP 500".into())),
            Code::Download
        );
        let words: HashSet<&str> = [
            Code::NoModel,
            Code::NotAvailable,
            Code::TooLong,
            Code::TooBig,
            Code::Download,
            Code::NoDecoder,
            Code::Decode,
            Code::Empty,
        ]
        .iter()
        .map(|c| c.audit_word())
        .collect();
        assert_eq!(words.len(), 8);
        assert!(words
            .iter()
            .all(|w| w.starts_with("audio-") && w.is_ascii()));
    }

    /// O `ffmpeg` do PC, se houver (o teste se dispensa sem ele).
    fn ffmpeg_available() -> bool {
        Command::new("ffmpeg")
            .arg("-version")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }

    /// Um recado de voz do WhatsApp é Ogg/Opus: o `ffmpeg` o decodifica e o temporário some.
    #[test]
    fn an_ogg_opus_voice_note_is_decoded_by_ffmpeg_and_leaves_no_file() {
        if !ffmpeg_available() {
            eprintln!("sem ffmpeg no PATH: teste dispensado (o recado de voz sem ffmpeg fica [áudio], código audio-sem-decodificador)");
            return;
        }
        let dir = temp_dir("ogg");
        std::fs::create_dir_all(&dir).unwrap();
        let wav = dir.join("tom.wav");
        let ogg = dir.join("tom.ogg");
        std::fs::write(&wav, tone_wav(48_000, 1, 2.0)).unwrap();
        let made = Command::new("ffmpeg")
            .args(["-y", "-loglevel", "error", "-i"])
            .arg(&wav)
            .args(["-c:a", "libopus", "-b:a", "24k"])
            .arg(&ogg)
            .status()
            .unwrap();
        assert!(
            made.success(),
            "o ffmpeg do PC não tem o codificador libopus"
        );
        let bytes = std::fs::read(&ogg).unwrap();
        assert_eq!(&bytes[0..4], b"OggS");
        let work = dir.join("voz-tmp");
        let samples = decode(&bytes, Path::new("ffmpeg"), &work).unwrap();
        assert!(
            (samples.len() as i64 - 32_000).abs() < 2_000,
            "{}",
            samples.len()
        );
        assert!(samples.iter().any(|s| s.abs() > 0.05));
        assert!(
            std::fs::read_dir(&work).unwrap().next().is_none(),
            "sobrou arquivo temporário"
        );
    }

    /// Aceite da J1.6 (real, com o modelo de ditado instalado): 30 s de fala sintética viram texto,
    /// sem nenhuma chamada de rede (o código não tem nenhuma; para provar, rode com a rede desligada).
    ///
    /// Ignorado por padrão porque precisa do modelo (Whisper, baixado em Lumen → Ajustes
    /// → Reconhecimento) e de uma voz pt-BR do Windows (SAPI, "Microsoft Maria Desktop"). Para rodar:
    /// `cargo test --lib real_dictation_model -- --ignored --nocapture` em `windows/src-tauri`.
    #[test]
    #[ignore = "precisa do modelo de ditado instalado e de uma voz pt-BR do Windows; veja o comentário"]
    fn real_dictation_model_turns_30_seconds_of_synthetic_speech_into_text() {
        const SPEECH: &str = "A reunião do projeto de teste ficou marcada para quinta-feira às três da tarde. \
            Preciso enviar o relatório mensal até sexta, e também revisar a planilha de custos do trimestre. \
            Lembre de confirmar com a equipe se o orçamento foi aprovado, e de reservar a sala grande para a apresentação. \
            Se der algum problema com o servidor, me avise logo cedo, porque amanhã eu estarei viajando e só volto na segunda de manhã. \
            Obrigado e até mais.";
        crate::i18n::set_for_test("pt-BR");
        let dir = temp_dir("real");
        std::fs::create_dir_all(&dir).unwrap();
        let wav = dir.join("fala.wav");
        let script = "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; \
            $s.SelectVoice('Microsoft Maria Desktop'); $s.SetOutputToWaveFile($env:LUMEN_TEST_WAV); $s.Speak($env:LUMEN_TEST_TEXT); $s.Dispose()";
        let made = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("LUMEN_TEST_WAV", &wav)
            .env("LUMEN_TEST_TEXT", SPEECH)
            .status()
            .unwrap();
        assert!(made.success() && wav.exists(), "o SAPI não gerou o WAV");
        let bytes = std::fs::read(&wav).unwrap();
        let seconds =
            decode_wav(&bytes).expect("WAV do SAPI").len() as f64 / speech::SAMPLE_RATE as f64;
        assert!(
            (25.0..=45.0).contains(&seconds),
            "a fala sintética tem {seconds:.1} s"
        );

        let transcribe = [DictationProfile::Whisper]
            .into_iter()
            .find_map(dictation_transcriber)
            .expect("nenhum modelo de ditado instalado (Lumen → Ajustes → Reconhecimento)");
        let env = Env {
            tmp_dir: dir.join("voz-tmp"),
            ffmpeg: PathBuf::from("ffmpeg-que-nao-existe-aqui"),
            transcribe,
        };
        let started = std::time::Instant::now();
        let text = transcribe_bytes(&bytes, &env).expect("transcrição");
        eprintln!(
            "{seconds:.1} s de fala transcritos em {:?}: {} palavras",
            started.elapsed(),
            text.split_whitespace().count()
        );
        let words = |s: &str| -> HashSet<String> {
            s.to_lowercase()
                .split(|c: char| !c.is_alphanumeric())
                .filter(|w| w.len() > 3)
                .map(str::to_string)
                .collect()
        };
        let (expected, heard) = (words(SPEECH), words(&text));
        let hit = expected.iter().filter(|w| heard.contains(*w)).count();
        eprintln!(
            "palavras esperadas encontradas: {hit} de {}",
            expected.len()
        );
        assert!(
            hit * 100 >= expected.len() * 70,
            "só {hit} de {} palavras: {text}",
            expected.len()
        );
        assert!(!dir.join("voz-tmp").exists(), "um WAV nunca toca o disco");
    }

    /// Sem rede (D2): este arquivo não fala com a internet nem escreve em log. A ponte em loopback
    /// é do `provider.rs`; o resto é o modelo local e o `ffmpeg` com só o protocolo `file`.
    #[test]
    fn this_file_has_no_network_and_no_log() {
        let code = include_str!("voz.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap()
            .to_string();
        for forbidden in [
            "reqwest",
            "TcpStream",
            "UdpSocket",
            "hyper",
            "ureq",
            "http://",
            "https://",
            "log::",
            "println!",
            "eprintln!",
            "dbg!",
        ] {
            assert!(!code.contains(forbidden), "{forbidden}");
        }
        let compact: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        assert!(compact.contains("\"-protocol_whitelist\",\"file\""));
    }

    #[test]
    fn transcribe_bytes_waits_for_concurrent_final_dictation_without_empty_drop() {
        let _global = speech::test_global_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let _decoder = speech::set_test_decoder(|_| {
            Some((
                "recado recebido".into(),
                vec!["recado".into(), " recebido".into()],
                vec![0.0, 0.4],
            ))
        });

        let dir = temp_dir("concurrent-final");
        let env = Env {
            tmp_dir: dir.join("voz-tmp"),
            ffmpeg: PathBuf::from("ffmpeg-nao-existe"),
            transcribe: Arc::new(|samples| {
                speech::transcribe_profile_exact(DictationProfile::Whisper, samples).map(|t| t.text)
            }),
        };
        let wav = tone_wav(16_000, 1, 1.0);

        let final_guard = speech::final_guard_for_test();
        let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let done_bg = Arc::clone(&done);
        let handle = std::thread::spawn(move || {
            let res = transcribe_bytes(&wav, &env);
            done_bg.store(true, Ordering::SeqCst);
            res
        });

        std::thread::sleep(std::time::Duration::from_millis(30));
        assert!(
            !done.load(Ordering::SeqCst),
            "WhatsApp voice transcription must wait for active FinalGuard instead of dropping"
        );

        drop(final_guard);
        let text = handle
            .join()
            .unwrap()
            .expect("WhatsApp voice job must not fail with Code::Empty");
        assert_eq!(text, "recado recebido");
    }
}
