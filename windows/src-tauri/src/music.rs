// Música de qualquer player (Spotify, YouTube Music, Apple Music, VLC, abas do navegador…) e a letra sincronizada.
//
// Windows: o app segue a sessão ATUAL dos controles de mídia do sistema (SMTC). Nada roda por relógio: uma thread
// fica parada esperando os eventos da sessão (faixa, estado de reprodução, linha do tempo) e a troca de sessão.
// A posição não vem em eventos: o Windows diz quando foi atualizada e a página a faz andar a partir daí, só
// enquanto o cartão está na tela.
//
// Letra: LRCLIB (https://lrclib.net, sem chave), só com "Mostrar letra" ligado. A busca é por artista, título e
// duração; o resultado fica em disco, na pasta de dados do app, e uma faixa já vista não vai mais à rede.
// Ideia de fontes de letra: docs/lyrics-sources.md do fly-island (GPL-3.0, só a ideia, nenhum código).

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

pub const PILL_ID: &str = "integration_player";
#[cfg(windows)]
const STATE_EVENT: &str = "music-state";
#[cfg(windows)]
const ARTWORK_EVENT: &str = "music-artwork";

/// O que a sessão atual diz, como a página recebe.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicState {
    /// Há uma sessão de mídia com faixa.
    pub running: bool,
    /// O programa dono da sessão, em palavras ("chrome", "Spotify").
    pub app: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    /// Segundos.
    pub duration: f64,
    pub playing: bool,
    /// Segundos em `position_at` (ms Unix); tocando, a página o faz andar daí.
    pub position: f64,
    pub position_at: f64,
    /// Chave do que a capa acompanha: muda com a faixa.
    pub art_key: String,
}

// ── Letra ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LyricLine {
    /// Segundos em que a linha começa.
    pub t: f64,
    /// Vazio é uma pausa instrumental.
    pub text: String,
}

/// Lê um LRC: `[mm:ss.xx]texto`, com várias marcas na mesma linha, `[offset:±ms]` e marcas de metadados
/// (`[ar:…]`) ignoradas. Fica em ordem de tempo. Texto sem nenhuma marca de tempo não vira linha.
pub fn parse_lrc(text: &str) -> Vec<LyricLine> {
    let mut lines: Vec<LyricLine> = Vec::new();
    let mut offset = 0.0_f64;
    for raw in text.lines() {
        let mut rest = raw.trim_start_matches('\u{feff}').trim();
        let mut times: Vec<f64> = Vec::new();
        while let Some(stripped) = rest.strip_prefix('[') {
            let Some(end) = stripped.find(']') else { break };
            let tag = &stripped[..end];
            rest = stripped[end + 1..].trim_start();
            if let Some(t) = parse_time_tag(tag) {
                times.push(t);
            } else if let Some(v) = tag.strip_prefix("offset:") {
                offset = v.trim().parse::<f64>().map(|ms| ms / 1000.0).unwrap_or(0.0);
            }
        }
        for t in times {
            lines.push(LyricLine {
                t,
                text: rest.trim().to_string(),
            });
        }
    }
    // O LRC diz "offset positivo = a letra adianta": a linha entra antes.
    for line in &mut lines {
        line.t = (line.t - offset).max(0.0);
    }
    lines.sort_by(|a, b| a.t.total_cmp(&b.t));
    lines
}

/// `01:23.45`, `1:23`, `01:23:45` (centésimos depois de dois-pontos, como alguns arquivos) → segundos.
fn parse_time_tag(tag: &str) -> Option<f64> {
    let (min, rest) = tag.split_once(':')?;
    if min.is_empty() || !min.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let min: f64 = min.parse().ok()?;
    let rest = rest.replacen(':', ".", 1);
    if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return None;
    }
    let sec: f64 = rest.parse().ok()?;
    Some(min * 60.0 + sec)
}

/// A letra que a página recebe.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lyrics {
    pub lines: Vec<LyricLine>,
}

/// O que a LRCLIB devolve → o texto LRC sincronizado, se houver. Faixa instrumental ou só com letra
/// sem tempos não serve ao cartão.
pub fn synced_from_json(body: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    if v.get("instrumental").and_then(|x| x.as_bool()) == Some(true) {
        return None;
    }
    v.get("syncedLyrics")?
        .as_str()
        .map(str::to_string)
        .filter(|s| !s.trim().is_empty())
}

/// A consulta à LRCLIB. A duração é arredondada em segundos; sem álbum, o parâmetro sai.
pub fn lrclib_url(artist: &str, title: &str, album: &str, duration: f64) -> Option<reqwest::Url> {
    let mut params = vec![
        ("artist_name", artist.trim().to_string()),
        ("track_name", title.trim().to_string()),
    ];
    if !album.trim().is_empty() {
        params.push(("album_name", album.trim().to_string()));
    }
    if duration > 0.0 {
        params.push(("duration", format!("{}", duration.round() as i64)));
    }
    reqwest::Url::parse_with_params("https://lrclib.net/api/get", params).ok()
}

/// Nome estável do arquivo da faixa no cache (FNV-1a de artista, título e duração em segundos).
pub fn cache_key(artist: &str, title: &str, duration: f64) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let joined = format!(
        "{}\u{1f}{}\u{1f}{}",
        artist.trim().to_lowercase(),
        title.trim().to_lowercase(),
        duration.round() as i64
    );
    for byte in joined.bytes() {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// Um arquivo do cache: a letra, ou o aviso de que a LRCLIB não tem (vale por uma semana).
#[derive(Debug, Serialize, Deserialize)]
struct Cached {
    /// Segundos Unix de quando foi gravado.
    at: u64,
    lines: Vec<LyricLine>,
}

const NOT_FOUND_DAYS: u64 = 7;
const CACHE_LIMIT: usize = 400;

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Uma entrada vazia (a LRCLIB não tinha) expira; uma letra fica.
fn still_valid(entry: &Cached, now: u64) -> bool {
    !entry.lines.is_empty() || now.saturating_sub(entry.at) < NOT_FOUND_DAYS * 86_400
}

fn cache_dir() -> std::path::PathBuf {
    crate::settings::local_dir().join("lyrics")
}

fn read_cache(key: &str) -> Option<Cached> {
    let bytes = std::fs::read(cache_dir().join(format!("{key}.json"))).ok()?;
    let entry: Cached = serde_json::from_slice(&bytes).ok()?;
    still_valid(&entry, now_secs()).then_some(entry)
}

fn write_cache(key: &str, lines: &[LyricLine]) {
    let dir = cache_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let entry = Cached {
        at: now_secs(),
        lines: lines.to_vec(),
    };
    if let Ok(bytes) = serde_json::to_vec(&entry) {
        let _ = std::fs::write(dir.join(format!("{key}.json")), bytes);
    }
    prune_cache(&dir);
}

/// Passou de CACHE_LIMIT arquivos: os mais antigos saem.
fn prune_cache(dir: &std::path::Path) {
    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, std::path::PathBuf)> = read
        .filter_map(|e| e.ok())
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    if files.len() <= CACHE_LIMIT {
        return;
    }
    files.sort();
    for (_, path) in files.iter().take(files.len() - CACHE_LIMIT) {
        let _ = std::fs::remove_file(path);
    }
}

const LRCLIB_LIMIT: usize = 512 * 1024;

async fn fetch_lrclib(
    artist: &str,
    title: &str,
    album: &str,
    duration: f64,
) -> Result<Vec<LyricLine>, String> {
    let url = lrclib_url(artist, title, album, duration).ok_or("endereço inválido")?;
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(6))
        .timeout(std::time::Duration::from_secs(10))
        .user_agent(concat!(
            "Lumen/",
            env!("CARGO_PKG_VERSION"),
            " (https://github.com/playertwo1/lumen)"
        ))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client.get(url).send().await.map_err(|e| e.to_string())?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(Vec::new());
    }
    if !response.status().is_success() {
        return Err(format!("LRCLIB respondeu {}", response.status()));
    }
    let body = crate::net::read_capped(response, LRCLIB_LIMIT).await?;
    let text = String::from_utf8_lossy(&body);
    Ok(synced_from_json(&text)
        .map(|lrc| parse_lrc(&lrc))
        .unwrap_or_default())
}

/// A letra sincronizada da faixa, do disco ou da LRCLIB. Sem "Mostrar letra" ligado, nada é lido nem enviado.
/// `None`: desligado, sem letra sincronizada ou sem rede (nesse caso nada é gravado, e a próxima vez tenta de novo).
#[tauri::command]
pub async fn music_lyrics(
    app: AppHandle,
    artist: String,
    title: String,
    album: String,
    duration: f64,
) -> Option<Lyrics> {
    use tauri::Manager;
    let on = app
        .state::<crate::Shared>()
        .settings
        .lock()
        .unwrap()
        .show_lyrics;
    if !on || title.trim().is_empty() {
        return None;
    }
    let key = cache_key(&artist, &title, duration);
    let cached = tauri::async_runtime::spawn_blocking({
        let key = key.clone();
        move || read_cache(&key)
    })
    .await
    .ok()
    .flatten();
    if let Some(entry) = cached {
        return (!entry.lines.is_empty()).then_some(Lyrics { lines: entry.lines });
    }
    match fetch_lrclib(&artist, &title, &album, duration).await {
        Ok(lines) => {
            let to_cache = lines.clone();
            let _ =
                tauri::async_runtime::spawn_blocking(move || write_cache(&key, &to_cache)).await;
            (!lines.is_empty()).then_some(Lyrics { lines })
        }
        Err(err) => {
            crate::log::line(format!("music: letra indisponível: {err}"));
            None
        }
    }
}

// ── Nome do programa ──────────────────────────────────────────────────────────

/// "Spotify.exe" → "Spotify"; "AppleInc.AppleMusicWin_8wekyb3d8bbwe!App" → "AppleMusicWin".
pub fn friendly_app(id: &str) -> String {
    let id = id.trim();
    let id = id.split('!').next().unwrap_or(id);
    let id = id.split('_').next().unwrap_or(id);
    let id = id
        .strip_suffix(".exe")
        .or_else(|| id.strip_suffix(".EXE"))
        .unwrap_or(id);
    id.rsplit('.')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(id)
        .to_string()
}

// ── Comandos e ligação ────────────────────────────────────────────────────────

/// O player como está agora (o cartão aparecendo na tela: a posição muda sem aviso).
#[tauri::command]
pub async fn music_refresh(app: AppHandle) -> Option<MusicState> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || win::refresh(&app))
            .await
            .ok()
            .flatten()
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        None
    }
}

/// `playPause`, `next`, `previous` ou `seek` (segundos), na sessão atual.
#[tauri::command]
pub async fn music_control(app: AppHandle, action: String, value: Option<f64>) -> bool {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || win::control(&app, &action, value))
            .await
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, action, value);
        false
    }
}

/// Liga o ouvinte quando a pílula está declarada, desliga quando não está.
pub fn sync(app: &AppHandle, active_integrations: &[String]) {
    let on = active_integrations.iter().any(|id| id == PILL_ID);
    #[cfg(windows)]
    win::sync(app, on);
    #[cfg(not(windows))]
    let _ = (app, on);
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::sync::mpsc::{self, Receiver, Sender};
    use std::sync::{LazyLock, Mutex};

    use windows::Foundation::TypedEventHandler;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionMediaProperties as MediaProperties,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use windows::Storage::Streams::DataReader;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    use crate::spotify::{data_url, ticks_to_secs, windows_time_to_unix_ms};

    /// Uma capa maior que isto não é lida.
    const ART_LIMIT: u64 = 3 * 1024 * 1024;

    enum Wake {
        /// Faixa, estado ou linha do tempo mudaram.
        Changed,
        /// Entrou ou saiu uma sessão, ou a atual trocou: achar a sessão de novo.
        Sessions,
        Stop,
    }

    struct Shared {
        generation: u64,
        active: bool,
        wake: Option<Sender<Wake>>,
        state: MusicState,
        /// A capa já enviada, pela chave da faixa.
        art_sent: String,
    }

    static SHARED: LazyLock<Mutex<Shared>> = LazyLock::new(|| {
        Mutex::new(Shared {
            generation: 0,
            active: false,
            wake: None,
            state: MusicState::default(),
            art_sent: String::new(),
        })
    });

    #[derive(Serialize, Clone)]
    #[serde(rename_all = "camelCase")]
    struct Artwork {
        art_key: String,
        data_url: String,
    }

    fn com() {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
    }

    fn now_ms() -> f64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs_f64() * 1000.0)
            .unwrap_or(0.0)
    }

    fn emit_state(app: &AppHandle, state: &MusicState) {
        use tauri::Emitter;
        let _ = app.emit_to(crate::island::WINDOW_LABEL, STATE_EVENT, state);
    }

    pub fn sync(app: &AppHandle, on: bool) {
        let (tx, rx) = mpsc::channel();
        let (old, generation, state) = {
            let mut s = SHARED.lock().unwrap();
            if s.active == on {
                return;
            }
            s.active = on;
            s.generation += 1;
            s.state = MusicState::default();
            s.art_sent.clear();
            let old = s.wake.take();
            if on {
                s.wake = Some(tx.clone());
            }
            (old, s.generation, s.state.clone())
        };
        if let Some(old) = old {
            let _ = old.send(Wake::Stop);
        }
        if on {
            let app = app.clone();
            let spawned = std::thread::Builder::new()
                .name("lumen-music".into())
                .spawn(move || listen(app, generation, tx, rx));
            if let Err(err) = spawned {
                crate::log::line(format!("music: sem thread de escuta: {err}"));
            }
        } else {
            emit_state(app, &state);
        }
    }

    fn current(generation: u64) -> bool {
        let s = SHARED.lock().unwrap();
        s.active && s.generation == generation
    }

    /// Espera os eventos da sessão atual e avisa a ilha. Entre eles, nada roda.
    fn listen(app: AppHandle, generation: u64, tx: Sender<Wake>, rx: Receiver<Wake>) {
        com();
        let manager = match Manager::RequestAsync().and_then(|op| op.get()) {
            Ok(m) => m,
            Err(err) => {
                crate::log::line(format!("music: sem sessões de mídia: {err}"));
                return;
            }
        };
        let sessions_token = {
            let tx = tx.clone();
            manager
                .SessionsChanged(&TypedEventHandler::new(move |_, _| {
                    let _ = tx.send(Wake::Sessions);
                    Ok(())
                }))
                .ok()
        };
        let current_token = {
            let tx = tx.clone();
            manager
                .CurrentSessionChanged(&TypedEventHandler::new(move |_, _| {
                    let _ = tx.send(Wake::Sessions);
                    Ok(())
                }))
                .ok()
        };

        let mut bound: Option<Bound> = None;
        let mut rebind = true;
        while current(generation) {
            if rebind {
                if let Some(b) = bound.take() {
                    b.unbind();
                }
                bound = manager
                    .GetCurrentSession()
                    .ok()
                    .map(|s| Bound::bind(s, &tx));
                rebind = false;
            }
            read_and_emit(&app, generation, bound.as_ref().map(|b| &b.session));

            let mut stop = false;
            match rx.recv() {
                Ok(Wake::Changed) => {}
                Ok(Wake::Sessions) => rebind = true,
                Ok(Wake::Stop) | Err(_) => stop = true,
            }
            // Os eventos vêm em rajada (uma faixa nova mexe em tudo): uma leitura só.
            while let Ok(more) = rx.try_recv() {
                match more {
                    Wake::Changed => {}
                    Wake::Sessions => rebind = true,
                    Wake::Stop => stop = true,
                }
            }
            if stop {
                break;
            }
        }
        if let Some(b) = bound {
            b.unbind();
        }
        if let Some(t) = sessions_token {
            let _ = manager.RemoveSessionsChanged(t);
        }
        if let Some(t) = current_token {
            let _ = manager.RemoveCurrentSessionChanged(t);
        }
    }

    struct Bound {
        session: Session,
        tokens: [Option<i64>; 3],
    }

    impl Bound {
        fn bind(session: Session, tx: &Sender<Wake>) -> Bound {
            let tokens = [
                session.MediaPropertiesChanged(&wake_on(tx)).ok(),
                session.PlaybackInfoChanged(&wake_on(tx)).ok(),
                session.TimelinePropertiesChanged(&wake_on(tx)).ok(),
            ];
            Bound { session, tokens }
        }

        fn unbind(self) {
            let [media, playback, timeline] = self.tokens;
            if let Some(t) = media {
                let _ = self.session.RemoveMediaPropertiesChanged(t);
            }
            if let Some(t) = playback {
                let _ = self.session.RemovePlaybackInfoChanged(t);
            }
            if let Some(t) = timeline {
                let _ = self.session.RemoveTimelinePropertiesChanged(t);
            }
        }
    }

    fn wake_on<A: windows::core::RuntimeType + 'static>(
        tx: &Sender<Wake>,
    ) -> TypedEventHandler<Session, A> {
        let tx = tx.clone();
        TypedEventHandler::new(move |_, _| {
            let _ = tx.send(Wake::Changed);
            Ok(())
        })
    }

    fn art_key(artist: &str, album: &str, title: &str) -> String {
        format!(
            "music:{}",
            cache_key(&format!("{artist}\u{1f}{album}"), title, 0.0)
        )
    }

    fn snapshot(session: &Session) -> windows::core::Result<(MusicState, MediaProperties)> {
        let props = session.TryGetMediaPropertiesAsync()?.get()?;
        let timeline = session.GetTimelineProperties()?;
        let start = timeline.StartTime()?.Duration;
        let duration = ticks_to_secs(timeline.EndTime()?.Duration - start);
        let title = props.Title()?.to_string_lossy();
        let artist = props.Artist()?.to_string_lossy();
        let album = props.AlbumTitle()?.to_string_lossy();
        let info = session.GetPlaybackInfo()?;
        let now = now_ms();
        let updated = windows_time_to_unix_ms(timeline.LastUpdatedTime()?.UniversalTime);
        let has_track = !title.trim().is_empty();
        let state = MusicState {
            running: has_track,
            app: session
                .SourceAppUserModelId()
                .map(|id| friendly_app(&id.to_string_lossy()))
                .unwrap_or_default(),
            art_key: art_key(&artist, &album, &title),
            title: title.trim().to_string(),
            artist: artist.trim().to_string(),
            album: album.trim().to_string(),
            duration,
            playing: info.PlaybackStatus()? == Status::Playing && has_track,
            position: ticks_to_secs(timeline.Position()?.Duration - start),
            position_at: updated.filter(|&t| t <= now).unwrap_or(now),
        };
        Ok((state, props))
    }

    fn read_and_emit(app: &AppHandle, generation: u64, session: Option<&Session>) {
        let read = session.and_then(|s| snapshot(s).ok());
        let (state, props, send_art) = {
            let mut s = SHARED.lock().unwrap();
            if !(s.active && s.generation == generation) {
                return;
            }
            let (props, send_art) = match read {
                Some((state, props)) => {
                    let new_art = state.running && s.art_sent != state.art_key;
                    s.state = state;
                    (Some(props), new_art)
                }
                None => {
                    s.state = MusicState::default();
                    s.art_sent.clear();
                    (None, false)
                }
            };
            (s.state.clone(), props, send_art)
        };
        emit_state(app, &state);
        if let (true, Some(props)) = (send_art, props) {
            artwork(app, generation, &state, &props);
        }
    }

    /// A capa, como data URL (a página não carrega nada de fora). Uma vez por faixa; se o player só a põe depois do
    /// título, o próximo evento a traz.
    fn artwork(app: &AppHandle, generation: u64, state: &MusicState, props: &MediaProperties) {
        use tauri::Emitter;
        let Some(data) = thumbnail(props).as_deref().and_then(data_url) else {
            return;
        };
        {
            let mut s = SHARED.lock().unwrap();
            if !(s.active && s.generation == generation) {
                return;
            }
            s.art_sent = state.art_key.clone();
        }
        let _ = app.emit_to(
            crate::island::WINDOW_LABEL,
            ARTWORK_EVENT,
            Artwork {
                art_key: state.art_key.clone(),
                data_url: data,
            },
        );
    }

    fn thumbnail(props: &MediaProperties) -> Option<Vec<u8>> {
        let stream = props.Thumbnail().ok()?.OpenReadAsync().ok()?.get().ok()?;
        let size = stream.Size().ok()?;
        if size == 0 || size > ART_LIMIT {
            return None;
        }
        let reader = DataReader::CreateDataReader(&stream).ok()?;
        let loaded = reader.LoadAsync(size as u32).ok()?.get().ok()?;
        let mut bytes = vec![0u8; loaded as usize];
        reader.ReadBytes(&mut bytes).ok()?;
        Some(bytes)
    }

    fn current_session() -> Option<Session> {
        com();
        Manager::RequestAsync()
            .and_then(|op| op.get())
            .ok()?
            .GetCurrentSession()
            .ok()
    }

    pub fn refresh(app: &AppHandle) -> Option<MusicState> {
        let generation = {
            let s = SHARED.lock().unwrap();
            if !s.active {
                return None;
            }
            s.generation
        };
        let session = current_session();
        read_and_emit(app, generation, session.as_ref());
        let s = SHARED.lock().unwrap();
        (s.active && s.generation == generation).then(|| s.state.clone())
    }

    pub fn control(app: &AppHandle, action: &str, value: Option<f64>) -> bool {
        let duration = {
            let s = SHARED.lock().unwrap();
            if !(s.active && s.state.running) {
                return false;
            }
            s.state.duration
        };
        let Some(session) = current_session() else {
            return false;
        };
        macro_rules! asked {
            ($op:expr) => {
                $op.and_then(|op| op.get()).unwrap_or(false)
            };
        }
        let target = value.unwrap_or(0.0).clamp(0.0, (duration - 1.0).max(0.0));
        let done = match action {
            "playPause" => asked!(session.TryTogglePlayPauseAsync()),
            "next" => asked!(session.TrySkipNextAsync()),
            "previous" => asked!(session.TrySkipPreviousAsync()),
            "seek" => match session.GetTimelineProperties().and_then(|t| t.StartTime()) {
                Ok(start) => asked!(session.TryChangePlaybackPositionAsync(
                    start.Duration + (target * 10_000_000.0) as i64
                )),
                Err(_) => false,
            },
            _ => false,
        };
        if done && action == "seek" {
            let state = {
                let mut s = SHARED.lock().unwrap();
                s.state.position = target;
                s.state.position_at = now_ms();
                s.state.clone()
            };
            emit_state(app, &state);
        }
        done
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lrc_lines_come_in_time_order_with_several_tags() {
        let lines = parse_lrc(
            "[ar:Fulano]\n[00:12.50]Segunda\n[00:01.00][00:30.25]Primeira e coro\n\n[01:02]Fim",
        );
        assert_eq!(
            lines,
            vec![
                LyricLine {
                    t: 1.0,
                    text: "Primeira e coro".into()
                },
                LyricLine {
                    t: 12.5,
                    text: "Segunda".into()
                },
                LyricLine {
                    t: 30.25,
                    text: "Primeira e coro".into()
                },
                LyricLine {
                    t: 62.0,
                    text: "Fim".into()
                },
            ]
        );
    }

    #[test]
    fn lrc_keeps_empty_lines_as_breaks_and_ignores_text_without_time() {
        let lines = parse_lrc("sem marca\n[00:05.00]\n[00:09.00]Voltou");
        assert_eq!(lines.len(), 2);
        assert_eq!(
            lines[0],
            LyricLine {
                t: 5.0,
                text: String::new()
            }
        );
        assert!(parse_lrc("só texto\n[ti:Título]").is_empty());
    }

    #[test]
    fn lrc_offset_moves_the_lines_and_never_goes_below_zero() {
        let lines = parse_lrc("[offset:+500]\n[00:00.20]A\n[00:03.00]B");
        assert_eq!(lines[0].t, 0.0);
        assert!((lines[1].t - 2.5).abs() < 1e-9);
    }

    #[test]
    fn lrc_time_tags_accept_the_usual_shapes_only() {
        assert_eq!(parse_time_tag("01:23.45"), Some(83.45));
        assert_eq!(parse_time_tag("2:00"), Some(120.0));
        assert_eq!(parse_time_tag("00:10:50"), Some(10.5));
        assert_eq!(parse_time_tag("ar:Fulano"), None);
        assert_eq!(parse_time_tag(":10"), None);
        assert_eq!(parse_time_tag("00:"), None);
    }

    #[test]
    fn lrclib_answer_gives_synced_lyrics_only() {
        assert_eq!(
            synced_from_json(r#"{"syncedLyrics":"[00:01.00]Oi","plainLyrics":"Oi"}"#).as_deref(),
            Some("[00:01.00]Oi")
        );
        assert_eq!(
            synced_from_json(r#"{"syncedLyrics":null,"plainLyrics":"Oi"}"#),
            None
        );
        assert_eq!(
            synced_from_json(r#"{"instrumental":true,"syncedLyrics":"[00:01.00]x"}"#),
            None
        );
        assert_eq!(synced_from_json(r#"{"syncedLyrics":"  "}"#), None);
        assert_eq!(synced_from_json("não é json"), None);
    }

    #[test]
    fn lrclib_url_carries_artist_title_album_and_rounded_duration() {
        let url = lrclib_url("Artista & Cia", "Faixa 1", "Álbum", 215.6).unwrap();
        assert_eq!(url.host_str(), Some("lrclib.net"));
        assert_eq!(url.path(), "/api/get");
        let pairs: Vec<(String, String)> = url
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        assert!(pairs.contains(&("artist_name".into(), "Artista & Cia".into())));
        assert!(pairs.contains(&("track_name".into(), "Faixa 1".into())));
        assert!(pairs.contains(&("album_name".into(), "Álbum".into())));
        assert!(pairs.contains(&("duration".into(), "216".into())));
        let bare = lrclib_url("A", "B", " ", 0.0).unwrap();
        assert!(
            !bare.query().unwrap().contains("album_name")
                && !bare.query().unwrap().contains("duration")
        );
    }

    #[test]
    fn cache_key_ignores_case_and_edge_spaces_but_not_the_track() {
        assert_eq!(
            cache_key("Artista", " Faixa ", 200.2),
            cache_key("artista", "faixa", 200.0)
        );
        assert_ne!(
            cache_key("Artista", "Faixa", 200.0),
            cache_key("Artista", "Outra", 200.0)
        );
        assert_ne!(
            cache_key("Artista", "Faixa", 200.0),
            cache_key("Artista", "Faixa", 230.0)
        );
        assert_eq!(cache_key("a", "b", 1.0).len(), 16);
    }

    #[test]
    fn a_missing_lyric_expires_after_a_week_but_a_found_one_stays() {
        let none = Cached {
            at: 1_000,
            lines: vec![],
        };
        assert!(still_valid(&none, 1_000 + 6 * 86_400));
        assert!(!still_valid(&none, 1_000 + 8 * 86_400));
        let found = Cached {
            at: 1_000,
            lines: vec![LyricLine {
                t: 1.0,
                text: "x".into(),
            }],
        };
        assert!(still_valid(&found, 1_000 + 400 * 86_400));
    }

    #[test]
    fn app_names_are_made_readable() {
        assert_eq!(friendly_app("Spotify.exe"), "Spotify");
        assert_eq!(
            friendly_app("AppleInc.AppleMusicWin_8wekyb3d8bbwe!App"),
            "AppleMusicWin"
        );
        assert_eq!(friendly_app("chrome.exe"), "chrome");
        assert_eq!(friendly_app("MSEdge"), "MSEdge");
        assert_eq!(friendly_app(""), "");
    }
}
