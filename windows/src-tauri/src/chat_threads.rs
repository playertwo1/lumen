// Armazenamento local cifrado de conversas do chat do Lumen:
// um índice compacto cifrado (`index.enc`) e um arquivo JSON cifrado por conversa (`<id>.enc`),
// protegidos com AES-256-GCM via `sealed_store` e chave própria no Credential Manager.
//
// Nada daqui vai para log: nem texto em claro, nem chave, nem payload decifrado.
// Quando o Credential Manager está trancado ou indisponível, o armazenamento entra em modo
// efêmero em memória sem apagar nem sobrescrever nenhum arquivo já salvo em disco.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};

/// Cabeçalho (8 bytes) e dado autenticado (AAD) dos arquivos cifrados de conversas.
pub const MAGIC: &[u8; 8] = b"LUMENCT1";

/// Nome da chave no Credential Manager (`secrets::CHAT_THREADS_INTERNAL_KEYS`).
pub const KEY_NAME: &str = "chat-threads-key";

/// Título padrão quando não há texto útil na primeira mensagem do usuário.
pub const DEFAULT_TITLE: &str = "Nova conversa";

/// Aviso não bloqueante quando o cofre do sistema está indisponível.
pub const EPHEMERAL_NOTICE: &str =
    "Cofre do sistema indisponível: as conversas desta sessão ficam só em memória.";

const INDEX_FILE: &str = "index.enc";
const MAX_TITLE_CHARS: usize = 60;
const MAX_CUSTOM_TITLE_CHARS: usize = 120;
const MAX_PREVIEW_CHARS: usize = 100;

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlainTurn {
    pub role: String,
    pub content: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummary {
    pub id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_provider: String,
    pub preview: String,
    pub message_count: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredThread {
    pub id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_provider: String,
    #[serde(default)]
    pub custom_title: bool,
    pub turns: Vec<PlainTurn>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ThreadIndex {
    version: u32,
    active_thread_id: Option<String>,
    threads: Vec<ThreadSummary>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatThreadState {
    pub active_thread_id: Option<String>,
    pub turns: Vec<PlainTurn>,
    pub ephemeral: bool,
    pub notice: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedThread {
    pub id: String,
    pub title: String,
    pub last_provider: String,
    pub turns: Vec<PlainTurn>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteThreadResult {
    pub deleted: bool,
    pub cleared_active: bool,
}

const MEMORY_THREADS_MAX_ENTRIES: usize = 32;
const MEMORY_THREADS_MAX_BYTES: usize = 8 * 1024 * 1024;
const SEARCH_CACHE_MAX_ENTRIES: usize = 256;
const SEARCH_CACHE_MAX_BYTES: usize = 16 * 1024 * 1024;

struct BoundedLruEntry<V> {
    value: V,
    bytes: usize,
    last_used: u64,
}

struct BoundedLruCache<V> {
    entries: HashMap<String, BoundedLruEntry<V>>,
    max_entries: usize,
    max_bytes: usize,
    total_bytes: usize,
    clock: u64,
}

impl<V> BoundedLruCache<V> {
    fn new(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            max_entries,
            max_bytes,
            total_bytes: 0,
            clock: 0,
        }
    }

    fn next_tick(&mut self) -> u64 {
        self.clock = self.clock.wrapping_add(1);
        self.clock
    }

    fn get(&mut self, key: &str) -> Option<&V> {
        let tick = self.next_tick();
        let entry = self.entries.get_mut(key)?;
        entry.last_used = tick;
        Some(&entry.value)
    }

    fn peek(&self, key: &str) -> Option<&V> {
        self.entries.get(key).map(|e| &e.value)
    }

    fn contains_key(&self, key: &str) -> bool {
        self.entries.contains_key(key)
    }

    fn remove(&mut self, key: &str) -> Option<V> {
        let entry = self.entries.remove(key)?;
        self.total_bytes = self.total_bytes.saturating_sub(entry.bytes);
        Some(entry.value)
    }

    #[cfg(test)]
    fn clear(&mut self) {
        self.entries.clear();
        self.total_bytes = 0;
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.entries.len()
    }

    #[cfg(test)]
    fn total_bytes(&self) -> usize {
        self.total_bytes
    }

    fn insert(
        &mut self,
        key: String,
        value: V,
        bytes: usize,
        pinned: Option<&str>,
        allow_evict: bool,
    ) {
        let tick = self.next_tick();
        if let Some(prev) = self.entries.insert(
            key.clone(),
            BoundedLruEntry {
                value,
                bytes,
                last_used: tick,
            },
        ) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.bytes);
        }
        self.total_bytes = self.total_bytes.saturating_add(bytes);

        if !allow_evict {
            return;
        }

        while self.entries.len() > self.max_entries || self.total_bytes > self.max_bytes {
            let victim = self
                .entries
                .iter()
                .filter(|(k, _)| k.as_str() != key.as_str() && pinned != Some(k.as_str()))
                .min_by_key(|(_, e)| e.last_used)
                .map(|(k, _)| k.clone());
            let Some(victim_key) = victim else {
                break;
            };
            self.remove(&victim_key);
        }
    }
}

fn estimate_thread_bytes(thread: &StoredThread) -> usize {
    let turns_bytes: usize = thread
        .turns
        .iter()
        .map(|t| t.role.len() + t.content.len() + 32)
        .sum();
    thread.id.len() + thread.title.len() + thread.last_provider.len() + turns_bytes + 64
}

pub struct ThreadStore {
    dir: PathBuf,
    key: Option<[u8; 32]>,
    index: ThreadIndex,
    /// Cópia em memória usada no modo efêmero e como cache LRU limitado de leitura.
    memory_threads: BoundedLruCache<StoredThread>,
    /// Texto normalizado (título + mensagens) em cache LRU limitado para busca rápida (< 300 ms em 200+ conversas).
    search_cache: BoundedLruCache<String>,
    ephemeral: bool,
    notice: Option<String>,
}

impl ThreadStore {
    /// Abre o armazenamento padrão em `local_dir()/chat-threads`, usando o Credential Manager.
    pub fn open_default() -> Self {
        let dir = default_dir();
        let key = crate::sealed_store::load_or_create_internal_key(KEY_NAME);
        Self::open_with_key(dir, key)
    }

    /// Abre o armazenamento em `dir` com uma chave opcional (testável sem Credential Manager).
    /// Quando `key` é `None`, entra em modo efêmero sem tocar nos arquivos existentes em disco.
    pub fn open_with_key(dir: PathBuf, key: Option<[u8; 32]>) -> Self {
        let Some(key) = key else {
            return Self {
                dir,
                key: None,
                index: ThreadIndex {
                    version: 1,
                    ..Default::default()
                },
                memory_threads: BoundedLruCache::new(
                    MEMORY_THREADS_MAX_ENTRIES,
                    MEMORY_THREADS_MAX_BYTES,
                ),
                search_cache: BoundedLruCache::new(
                    SEARCH_CACHE_MAX_ENTRIES,
                    SEARCH_CACHE_MAX_BYTES,
                ),
                ephemeral: true,
                notice: Some(EPHEMERAL_NOTICE.to_string()),
            };
        };

        let index_path = dir.join(INDEX_FILE);
        let index = match std::fs::read(&index_path) {
            Ok(bytes) => match crate::sealed_store::open_sealed(MAGIC, &key, &bytes)
                .and_then(|plain| serde_json::from_slice::<ThreadIndex>(&plain).ok())
            {
                Some(mut idx) => {
                    idx.threads.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
                    idx
                }
                // Índice ilegível ou adulterado: entra em modo efêmero para não sobrescrever dados em disco.
                None => {
                    return Self {
                        dir,
                        key: None,
                        index: ThreadIndex {
                            version: 1,
                            ..Default::default()
                        },
                        memory_threads: BoundedLruCache::new(
                            MEMORY_THREADS_MAX_ENTRIES,
                            MEMORY_THREADS_MAX_BYTES,
                        ),
                        search_cache: BoundedLruCache::new(
                            SEARCH_CACHE_MAX_ENTRIES,
                            SEARCH_CACHE_MAX_BYTES,
                        ),
                        ephemeral: true,
                        notice: Some(EPHEMERAL_NOTICE.to_string()),
                    };
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => ThreadIndex {
                version: 1,
                ..Default::default()
            },
            Err(_) => {
                return Self {
                    dir,
                    key: None,
                    index: ThreadIndex {
                        version: 1,
                        ..Default::default()
                    },
                    memory_threads: BoundedLruCache::new(
                        MEMORY_THREADS_MAX_ENTRIES,
                        MEMORY_THREADS_MAX_BYTES,
                    ),
                    search_cache: BoundedLruCache::new(
                        SEARCH_CACHE_MAX_ENTRIES,
                        SEARCH_CACHE_MAX_BYTES,
                    ),
                    ephemeral: true,
                    notice: Some(EPHEMERAL_NOTICE.to_string()),
                };
            }
        };

        Self {
            dir,
            key: Some(key),
            index,
            memory_threads: BoundedLruCache::new(
                MEMORY_THREADS_MAX_ENTRIES,
                MEMORY_THREADS_MAX_BYTES,
            ),
            search_cache: BoundedLruCache::new(SEARCH_CACHE_MAX_ENTRIES, SEARCH_CACHE_MAX_BYTES),
            ephemeral: false,
            notice: None,
        }
    }

    pub fn is_ephemeral(&self) -> bool {
        self.ephemeral
    }

    pub fn notice(&self) -> Option<String> {
        self.notice.clone()
    }

    #[cfg(test)]
    pub fn active_thread_id(&self) -> Option<String> {
        self.index.active_thread_id.clone()
    }

    /// Carrega a conversa ativa salva no índice, se houver e puder ser decifrada.
    pub fn load_active_thread(&mut self) -> Option<StoredThread> {
        let id = self.index.active_thread_id.clone()?;
        self.read_thread(&id)
    }

    /// Lista todas as conversas salvas ordenadas da mais recente para a mais antiga.
    pub fn list(&self) -> Vec<ThreadSummary> {
        self.index.threads.clone()
    }

    /// Filtra conversas por título ou texto das mensagens (sem diferenciar maiúsculas ou acentos).
    #[cfg(test)]
    pub fn search(&mut self, query: &str) -> Vec<ThreadSummary> {
        match self.prepare_search_snapshot(query) {
            SearchSnapshot::Immediate(list) => list,
            SearchSnapshot::Pending {
                tokens,
                dir,
                key,
                uncached_ids,
            } => {
                let loaded = match key {
                    Some(k) if !uncached_ids.is_empty() => {
                        load_uncached_searchable_texts(&dir, k, &uncached_ids)
                    }
                    _ => Vec::new(),
                };
                self.commit_search(&tokens, loaded)
            }
        }
    }

    /// Executa a busca em três fases, soltando `Mutex<ThreadStore>` durante leitura e decifragem em disco.
    pub fn search_unlocked(store: &Mutex<ThreadStore>, query: &str) -> Vec<ThreadSummary> {
        let snapshot = {
            let guard = store.lock().unwrap();
            guard.prepare_search_snapshot(query)
        };
        match snapshot {
            SearchSnapshot::Immediate(list) => list,
            SearchSnapshot::Pending {
                tokens,
                dir,
                key,
                uncached_ids,
            } => {
                let loaded = match key {
                    Some(k) if !uncached_ids.is_empty() => {
                        load_uncached_searchable_texts(&dir, k, &uncached_ids)
                    }
                    _ => Vec::new(),
                };
                let mut guard = store.lock().unwrap();
                guard.commit_search(&tokens, loaded)
            }
        }
    }

    fn prepare_search_snapshot(&self, query: &str) -> SearchSnapshot {
        let folded = crate::text_fold::fold_latin_trimmed(query);
        if folded.is_empty() {
            return SearchSnapshot::Immediate(self.list());
        }
        let tokens: Vec<String> = folded.split_whitespace().map(str::to_string).collect();
        if tokens.is_empty() {
            return SearchSnapshot::Immediate(self.list());
        }
        let uncached_ids = if self.key.is_some() {
            self.index
                .threads
                .iter()
                .filter(|s| {
                    is_valid_thread_id(&s.id)
                        && !self.search_cache.contains_key(&s.id)
                        && !self.memory_threads.contains_key(&s.id)
                })
                .map(|s| s.id.clone())
                .collect()
        } else {
            Vec::new()
        };
        SearchSnapshot::Pending {
            tokens,
            dir: self.dir.clone(),
            key: self.key,
            uncached_ids,
        }
    }

    fn commit_search(
        &mut self,
        tokens: &[String],
        loaded: Vec<(String, Option<String>)>,
    ) -> Vec<ThreadSummary> {
        let mut loaded_map: HashMap<String, Option<String>> = loaded.into_iter().collect();
        let mut matches = Vec::new();
        let summaries = self.index.threads.clone();
        for summary in summaries {
            let haystack = if let Some(cached) = self.search_cache.get(&summary.id) {
                cached.clone()
            } else if let Some(maybe_text) = loaded_map.remove(&summary.id) {
                let text = maybe_text.unwrap_or_else(|| summary_fallback_text(&summary));
                let size = text.len() + summary.id.len();
                self.search_cache
                    .insert(summary.id.clone(), text.clone(), size, None, true);
                text
            } else {
                let text = self
                    .memory_threads
                    .peek(&summary.id)
                    .map(searchable_text)
                    .unwrap_or_else(|| summary_fallback_text(&summary));
                let size = text.len() + summary.id.len();
                self.search_cache
                    .insert(summary.id.clone(), text.clone(), size, None, true);
                text
            };
            if tokens.iter().all(|tok| haystack.contains(tok.as_str())) {
                matches.push(summary);
            }
        }
        matches
    }

    /// Grava ou atualiza uma conversa após um turno bem-sucedido, marcando-a como ativa.
    pub fn save_thread(
        &mut self,
        id: &str,
        provider: &str,
        turns: &[PlainTurn],
    ) -> Option<ThreadSummary> {
        if !is_valid_thread_id(id) || turns.is_empty() {
            return None;
        }
        let now = now_ms();
        let existing = self.read_thread(id);
        let (created_at, custom_title, title) = match existing {
            Some(prev) => {
                let title = if prev.custom_title && !prev.title.trim().is_empty() {
                    prev.title
                } else {
                    generate_title(turns)
                };
                (prev.created_at, prev.custom_title, title)
            }
            None => (now, false, generate_title(turns)),
        };

        let thread = StoredThread {
            id: id.to_string(),
            title: title.clone(),
            created_at,
            updated_at: now,
            last_provider: provider.to_string(),
            custom_title,
            turns: turns.to_vec(),
        };

        let summary = ThreadSummary {
            id: thread.id.clone(),
            title: thread.title.clone(),
            created_at: thread.created_at,
            updated_at: thread.updated_at,
            last_provider: thread.last_provider.clone(),
            preview: generate_preview(&thread.turns),
            message_count: thread.turns.len(),
        };

        let search_text = searchable_text(&thread);
        let search_bytes = search_text.len() + thread.id.len();
        self.search_cache
            .insert(thread.id.clone(), search_text, search_bytes, None, true);
        let thread_bytes = estimate_thread_bytes(&thread);
        self.index.active_thread_id = Some(thread.id.clone());
        self.memory_threads.insert(
            thread.id.clone(),
            thread.clone(),
            thread_bytes,
            self.index.active_thread_id.as_deref(),
            !self.ephemeral,
        );
        self.upsert_summary(summary.clone());

        if !self.ephemeral {
            let _ = self.write_thread_file(&thread);
            let _ = self.write_index_file();
        }
        Some(summary)
    }

    /// Marca uma conversa existente como ativa e devolve seus turnos.
    pub fn load_thread(&mut self, id: &str) -> Result<StoredThread, String> {
        if !is_valid_thread_id(id) {
            return Err("Conversa inválida.".to_string());
        }
        let thread = self
            .read_thread(id)
            .ok_or_else(|| "Conversa não encontrada.".to_string())?;
        self.index.active_thread_id = Some(thread.id.clone());
        if !self.ephemeral {
            let _ = self.write_index_file();
        }
        Ok(thread)
    }

    /// Limpa o ponteiro da conversa ativa sem apagar a conversa anterior já salva.
    pub fn clear_active_thread(&mut self) {
        if self.index.active_thread_id.is_some() {
            self.index.active_thread_id = None;
            if !self.ephemeral {
                let _ = self.write_index_file();
            }
        }
    }

    /// Renomeia uma conversa salva, marcando `custom_title = true`.
    pub fn rename_thread(&mut self, id: &str, new_title: &str) -> Result<ThreadSummary, String> {
        if !is_valid_thread_id(id) {
            return Err("Conversa inválida.".to_string());
        }
        let clean = normalize_title(new_title, MAX_CUSTOM_TITLE_CHARS);
        if clean.is_empty() {
            return Err("Digite um título para a conversa.".to_string());
        }
        let mut thread = self
            .read_thread(id)
            .ok_or_else(|| "Conversa não encontrada.".to_string())?;
        thread.title = clean.clone();
        thread.custom_title = true;
        thread.updated_at = now_ms();

        let summary = ThreadSummary {
            id: thread.id.clone(),
            title: thread.title.clone(),
            created_at: thread.created_at,
            updated_at: thread.updated_at,
            last_provider: thread.last_provider.clone(),
            preview: generate_preview(&thread.turns),
            message_count: thread.turns.len(),
        };

        let search_text = searchable_text(&thread);
        let search_bytes = search_text.len() + thread.id.len();
        self.search_cache
            .insert(thread.id.clone(), search_text, search_bytes, None, true);
        let thread_bytes = estimate_thread_bytes(&thread);
        self.memory_threads.insert(
            thread.id.clone(),
            thread.clone(),
            thread_bytes,
            self.index.active_thread_id.as_deref(),
            !self.ephemeral,
        );
        self.upsert_summary(summary.clone());

        if !self.ephemeral {
            self.write_thread_file(&thread)?;
            self.write_index_file()?;
        }
        Ok(summary)
    }

    /// Remove permanentemente uma conversa do índice e do disco.
    pub fn delete_thread(&mut self, id: &str) -> Result<DeleteThreadResult, String> {
        if !is_valid_thread_id(id) {
            return Err("Conversa inválida.".to_string());
        }
        let before = self.index.threads.len();
        self.index.threads.retain(|t| t.id != id);
        let removed_from_mem = self.memory_threads.remove(id).is_some();
        self.search_cache.remove(id);
        let deleted = self.index.threads.len() != before || removed_from_mem;

        let cleared_active = self.index.active_thread_id.as_deref() == Some(id);
        if cleared_active {
            self.index.active_thread_id = None;
        }

        if !self.ephemeral {
            let path = self.thread_path(id);
            if path.exists() {
                let _ = std::fs::remove_file(&path);
            }
            if deleted || cleared_active {
                self.write_index_file()?;
            }
        }

        Ok(DeleteThreadResult {
            deleted,
            cleared_active,
        })
    }

    fn upsert_summary(&mut self, summary: ThreadSummary) {
        self.index.threads.retain(|t| t.id != summary.id);
        self.index.threads.push(summary);
        self.index
            .threads
            .sort_by_key(|a| std::cmp::Reverse(a.updated_at));
    }

    fn thread_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.enc"))
    }

    fn read_thread(&mut self, id: &str) -> Option<StoredThread> {
        if !is_valid_thread_id(id) {
            return None;
        }
        if let Some(cached) = self.memory_threads.get(id) {
            return Some(cached.clone());
        }
        let key = self.key?;
        let bytes = std::fs::read(self.thread_path(id)).ok()?;
        let plain = crate::sealed_store::open_sealed(MAGIC, &key, &bytes)?;
        let thread: StoredThread = serde_json::from_slice(&plain).ok()?;
        let thread_bytes = estimate_thread_bytes(&thread);
        self.memory_threads.insert(
            id.to_string(),
            thread.clone(),
            thread_bytes,
            self.index.active_thread_id.as_deref(),
            !self.ephemeral,
        );
        Some(thread)
    }

    fn write_thread_file(&self, thread: &StoredThread) -> Result<(), String> {
        let key = self.key.ok_or_else(|| "Cofre indisponível.".to_string())?;
        let plain =
            serde_json::to_vec(thread).map_err(|_| "Falha ao serializar conversa.".to_string())?;
        let sealed = crate::sealed_store::seal(MAGIC, &key, &plain)
            .ok_or_else(|| "Falha ao cifrar conversa.".to_string())?;
        write_atomic(&self.dir, &self.thread_path(&thread.id), &sealed)
    }

    fn write_index_file(&self) -> Result<(), String> {
        let key = self.key.ok_or_else(|| "Cofre indisponível.".to_string())?;
        let plain = serde_json::to_vec(&self.index)
            .map_err(|_| "Falha ao serializar índice de conversas.".to_string())?;
        let sealed = crate::sealed_store::seal(MAGIC, &key, &plain)
            .ok_or_else(|| "Falha ao cifrar índice de conversas.".to_string())?;
        write_atomic(&self.dir, &self.dir.join(INDEX_FILE), &sealed)
    }
}

/// Gera um identificador aleatório seguro (24 caracteres hexadecimais minúsculos).
pub fn new_thread_id() -> String {
    let mut bytes = [0u8; 12];
    if SystemRandom::new().fill(&mut bytes).is_err() {
        let n = now_ms() as u64 ^ TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        bytes[..8].copy_from_slice(&n.to_le_bytes());
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Valida que o identificador contém apenas dígitos hexadecimais minúsculos (impede path traversal).
pub fn is_valid_thread_id(id: &str) -> bool {
    id.len() == 24
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn default_dir() -> PathBuf {
    crate::platform::local_dir().join("chat-threads")
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn write_atomic(dir: &Path, path: &Path, data: &[u8]) -> Result<(), String> {
    crate::platform::ensure_private_dir(dir)
        .map_err(|_| "Falha ao criar pasta de conversas.".to_string())?;
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp = path.with_extension(format!("tmp-{}-{seq}", std::process::id()));
    let written = std::fs::write(&temp, data).and_then(|()| std::fs::rename(&temp, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&temp);
        return Err("Falha ao gravar arquivo de conversas.".to_string());
    }
    Ok(())
}

/// Remove blocos de contexto externos (`<file>`, `<window>`, `<screen_capture>`, `<anexo>`) do início do prompt.
fn strip_context_prefix(raw: &str) -> &str {
    let mut rest = raw.trim();
    for tag in ["file", "window", "screen_capture", "anexo"] {
        let open = format!("<{tag}");
        let close = format!("</{tag}>");
        while rest.starts_with(&open) {
            if let Some(end) = rest.find(&close) {
                rest = rest[end + close.len()..].trim();
            } else {
                break;
            }
        }
    }
    rest
}

fn collapse_and_truncate(text: &str, max_chars: usize) -> String {
    let collapsed: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let prefix: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{}…", prefix.trim_end())
}

fn normalize_title(raw: &str, max_chars: usize) -> String {
    collapse_and_truncate(raw, max_chars)
}

/// Gera o título padrão da conversa a partir do primeiro prompt do usuário.
pub fn generate_title(turns: &[PlainTurn]) -> String {
    let first_user = turns
        .iter()
        .find(|t| t.role == "user")
        .map(|t| strip_context_prefix(&t.content))
        .unwrap_or("");
    let title = collapse_and_truncate(first_user, MAX_TITLE_CHARS);
    if title.is_empty() {
        DEFAULT_TITLE.to_string()
    } else {
        title
    }
}

/// Gera a prévia compacta da conversa a partir da última mensagem.
pub fn generate_preview(turns: &[PlainTurn]) -> String {
    let text = turns
        .last()
        .map(|t| strip_context_prefix(&t.content))
        .unwrap_or("");
    collapse_and_truncate(text, MAX_PREVIEW_CHARS)
}

enum SearchSnapshot {
    Immediate(Vec<ThreadSummary>),
    Pending {
        tokens: Vec<String>,
        dir: PathBuf,
        key: Option<[u8; 32]>,
        uncached_ids: Vec<String>,
    },
}

fn read_thread_from_disk(dir: &Path, key: &[u8; 32], id: &str) -> Option<StoredThread> {
    if !is_valid_thread_id(id) {
        return None;
    }
    let bytes = std::fs::read(dir.join(format!("{id}.enc"))).ok()?;
    let plain = crate::sealed_store::open_sealed(MAGIC, key, &bytes)?;
    serde_json::from_slice::<StoredThread>(&plain).ok()
}

fn load_uncached_searchable_texts(
    dir: &Path,
    key: [u8; 32],
    ids: &[String],
) -> Vec<(String, Option<String>)> {
    ids.iter()
        .map(|id| {
            let text = read_thread_from_disk(dir, &key, id).map(|t| searchable_text(&t));
            (id.clone(), text)
        })
        .collect()
}

fn summary_fallback_text(summary: &ThreadSummary) -> String {
    crate::text_fold::fold_latin_trimmed(&format!("{} {}", summary.title, summary.preview))
}

fn searchable_text(thread: &StoredThread) -> String {
    let mut combined = String::with_capacity(thread.title.len() + 128);
    combined.push_str(&thread.title);
    for turn in &thread.turns {
        combined.push(' ');
        combined.push_str(&turn.content);
    }
    crate::text_fold::fold_latin_trimmed(&combined)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    const KEY_A: [u8; 32] = [0x42; 32];

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-chat-threads-{name}-{}-{}",
            std::process::id(),
            TMP_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn roundtrip_encrypts_files_with_magic_and_hides_plaintext() {
        let dir = temp_dir("roundtrip");
        let mut store = ThreadStore::open_with_key(dir.clone(), Some(KEY_A));
        assert!(!store.is_ephemeral());

        let id = new_thread_id();
        let secret_msg = "PalavraSecretaUnica98765 sobre arquitetura";
        let turns = vec![
            PlainTurn {
                role: "user".into(),
                content: secret_msg.into(),
            },
            PlainTurn {
                role: "assistant".into(),
                content: "Resposta detalhada sobre arquitetura local.".into(),
            },
        ];

        let summary = store
            .save_thread(&id, "anthropic", &turns)
            .expect("save_thread deve gravar");
        assert_eq!(summary.id, id);
        assert_eq!(summary.title, secret_msg);
        assert_eq!(summary.message_count, 2);

        // Todos os arquivos em disco começam com o cabeçalho MAGIC e não contêm texto em claro.
        for entry in std::fs::read_dir(&dir).unwrap() {
            let bytes = std::fs::read(entry.unwrap().path()).unwrap();
            assert!(bytes.starts_with(MAGIC), "arquivo deve começar com MAGIC");
            let lossy = String::from_utf8_lossy(&bytes);
            assert!(
                !lossy.contains("PalavraSecretaUnica98765"),
                "texto em claro não pode aparecer em disco"
            );
            assert!(
                !lossy.contains("Resposta detalhada"),
                "resposta em claro não pode aparecer em disco"
            );
        }

        // Reabrir o store restaura a conversa ativa e o histórico.
        let mut reopened = ThreadStore::open_with_key(dir.clone(), Some(KEY_A));
        assert_eq!(reopened.active_thread_id().as_deref(), Some(id.as_str()));
        let active = reopened
            .load_active_thread()
            .expect("deve restaurar conversa ativa");
        assert_eq!(active.turns, turns);
        assert_eq!(active.last_provider, "anthropic");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn locked_credential_manager_falls_back_to_ephemeral_without_overwriting_disk() {
        let dir = temp_dir("ephemeral");
        let id = new_thread_id();
        {
            let mut store = ThreadStore::open_with_key(dir.clone(), Some(KEY_A));
            store.save_thread(
                &id,
                "openai",
                &[PlainTurn {
                    role: "user".into(),
                    content: "Conversa salva antes do cofre trancar".into(),
                }],
            );
        }
        let index_before = std::fs::read(dir.join(INDEX_FILE)).unwrap();
        let thread_before = std::fs::read(dir.join(format!("{id}.enc"))).unwrap();

        // Cofre indisponível (key = None): modo efêmero sem tocar nos arquivos existentes.
        let mut ephemeral = ThreadStore::open_with_key(dir.clone(), None);
        assert!(ephemeral.is_ephemeral());
        assert!(ephemeral.notice().is_some());
        let mem_id = new_thread_id();
        ephemeral.save_thread(
            &mem_id,
            "anthropic",
            &[PlainTurn {
                role: "user".into(),
                content: "Mensagem só em memória".into(),
            }],
        );
        assert_eq!(ephemeral.list().len(), 1);

        // Os arquivos cifrados em disco continuam intactos.
        assert_eq!(std::fs::read(dir.join(INDEX_FILE)).unwrap(), index_before);
        assert_eq!(
            std::fs::read(dir.join(format!("{id}.enc"))).unwrap(),
            thread_before
        );
        assert!(!dir.join(format!("{mem_id}.enc")).exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rename_and_delete_update_index_and_clear_active_when_deleted() {
        let dir = temp_dir("rename-delete");
        let mut store = ThreadStore::open_with_key(dir.clone(), Some(KEY_A));
        let id = new_thread_id();
        store.save_thread(
            &id,
            "anthropic",
            &[PlainTurn {
                role: "user".into(),
                content: "Primeira pergunta".into(),
            }],
        );

        let renamed = store.rename_thread(&id, "  Plano da semana  ").unwrap();
        assert_eq!(renamed.title, "Plano da semana");

        // Novo turno preserva o título renomeado pelo usuário.
        let updated = store
            .save_thread(
                &id,
                "google",
                &[
                    PlainTurn {
                        role: "user".into(),
                        content: "Primeira pergunta".into(),
                    },
                    PlainTurn {
                        role: "assistant".into(),
                        content: "Segunda resposta".into(),
                    },
                ],
            )
            .unwrap();
        assert_eq!(updated.title, "Plano da semana");
        assert_eq!(updated.last_provider, "google");

        let res = store.delete_thread(&id).unwrap();
        assert!(res.deleted);
        assert!(res.cleared_active);
        assert!(store.active_thread_id().is_none());
        assert!(store.list().is_empty());
        assert!(!dir.join(format!("{id}.enc")).exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_200_threads_by_title_or_message_under_300ms() {
        let dir = temp_dir("search-200");
        let mut store = ThreadStore::open_with_key(dir.clone(), Some(KEY_A));
        let mut target_id = String::new();
        for i in 0..200 {
            let id = new_thread_id();
            let body = if i == 137 {
                "Precisamos revisar a configuração do certificado TLS da reunião."
            } else {
                "Discussão rotineira sobre organização de tarefas e notas locais."
            };
            if i == 137 {
                target_id = id.clone();
            }
            store.save_thread(
                &id,
                "anthropic",
                &[
                    PlainTurn {
                        role: "user".into(),
                        content: format!("Assunto número {i}"),
                    },
                    PlainTurn {
                        role: "assistant".into(),
                        content: body.into(),
                    },
                ],
            );
        }

        // Reabrir para medir também a carga real dos arquivos cifrados em disco.
        let mut reopened = ThreadStore::open_with_key(dir.clone(), Some(KEY_A));
        let start = Instant::now();
        let hits = reopened.search("certificado reuniao");
        let elapsed = start.elapsed();

        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, target_id);
        assert!(
            elapsed.as_millis() < 300,
            "busca em 200 conversas levou {} ms (limite: 300 ms)",
            elapsed.as_millis()
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn list_threads_completes_without_waiting_on_cold_disk_scan() {
        use std::sync::{Arc, Barrier};

        let dir = temp_dir("search-concurrent-list");
        let mut store = ThreadStore::open_with_key(dir.clone(), Some(KEY_A));
        let mut target_id = String::new();
        for i in 0..40 {
            let id = new_thread_id();
            let body = if i == 25 {
                "Relatório sigiloso sobre latência de busca."
            } else {
                "Conversa comum de preenchimento para teste de concorrência."
            };
            if i == 25 {
                target_id = id.clone();
            }
            store.save_thread(
                &id,
                "anthropic",
                &[
                    PlainTurn {
                        role: "user".into(),
                        content: format!("Conversa {i}"),
                    },
                    PlainTurn {
                        role: "assistant".into(),
                        content: body.into(),
                    },
                ],
            );
        }

        let reopened = Arc::new(Mutex::new(ThreadStore::open_with_key(
            dir.clone(),
            Some(KEY_A),
        )));
        let entered_io = Arc::new(Barrier::new(2));
        let allow_commit = Arc::new(Barrier::new(2));

        let worker_store = Arc::clone(&reopened);
        let worker_entered = Arc::clone(&entered_io);
        let worker_commit = Arc::clone(&allow_commit);

        let search_handle = std::thread::spawn(move || {
            let snapshot = {
                let guard = worker_store.lock().unwrap();
                guard.prepare_search_snapshot("latencia busca")
            };
            let SearchSnapshot::Pending {
                tokens,
                dir,
                key,
                uncached_ids,
            } = snapshot
            else {
                panic!("esperava snapshot pendente para busca a frio");
            };
            // Mutex está livre durante a leitura e decifragem em disco.
            worker_entered.wait();
            let loaded = load_uncached_searchable_texts(&dir, key.unwrap(), &uncached_ids);
            worker_commit.wait();
            let mut guard = worker_store.lock().unwrap();
            guard.commit_search(&tokens, loaded)
        });

        // Aguarda o worker soltar o mutex e iniciar a fase sem lock; `list()` deve completar imediatamente.
        entered_io.wait();
        let listed = reopened
            .try_lock()
            .expect("mutex deve estar livre durante leitura e decifragem em disco")
            .list();
        assert_eq!(listed.len(), 40);
        allow_commit.wait();

        let hits = search_handle.join().unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, target_id);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn commit_search_respects_concurrent_delete_rename_corrupt_and_ephemeral() {
        let dir = temp_dir("search-concurrent-mutations");
        let mut store = ThreadStore::open_with_key(dir.clone(), Some(KEY_A));
        let id_deleted = new_thread_id();
        let id_renamed = new_thread_id();
        let id_corrupt = new_thread_id();

        store.save_thread(
            &id_deleted,
            "anthropic",
            &[PlainTurn {
                role: "user".into(),
                content: "TokenExcluido alpha".into(),
            }],
        );
        store.save_thread(
            &id_renamed,
            "anthropic",
            &[PlainTurn {
                role: "user".into(),
                content: "TokenOriginal beta".into(),
            }],
        );
        store.save_thread(
            &id_corrupt,
            "anthropic",
            &[PlainTurn {
                role: "user".into(),
                content: "FallbackCorrompido gama".into(),
            }],
        );
        // Corrompe o arquivo cifrado do terceiro thread para validar o fallback de título/prévia.
        std::fs::write(dir.join(format!("{id_corrupt}.enc")), b"corrompido").unwrap();

        let mut reopened = ThreadStore::open_with_key(dir.clone(), Some(KEY_A));
        let SearchSnapshot::Pending {
            tokens,
            dir: snap_dir,
            key,
            uncached_ids,
        } = reopened.prepare_search_snapshot("novo titulo")
        else {
            panic!("esperava snapshot pendente");
        };
        let loaded = load_uncached_searchable_texts(&snap_dir, key.unwrap(), &uncached_ids);

        // Mutações concorrentes enquanto o mutex estava livre:
        reopened.delete_thread(&id_deleted).unwrap();
        reopened
            .rename_thread(&id_renamed, "Novo Título Atualizado")
            .unwrap();

        let hits = reopened.commit_search(&tokens, loaded);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, id_renamed);
        assert!(
            !reopened.search_cache.contains_key(&id_deleted),
            "thread excluído não pode voltar para o search_cache"
        );

        // O arquivo corrompido ainda é encontrado pelo fallback de título/prévia do índice.
        let fallback_hits = reopened.search("fallbackcorrompido");
        assert_eq!(fallback_hits.len(), 1);
        assert_eq!(fallback_hits[0].id, id_corrupt);

        // Em modo efêmero (key == None), a busca não toca no disco e usa memory_threads.
        let mut ephemeral = ThreadStore::open_with_key(dir.clone(), None);
        let mem_id = new_thread_id();
        ephemeral.save_thread(
            &mem_id,
            "openai",
            &[PlainTurn {
                role: "user".into(),
                content: "Conversa efêmera exclusiva".into(),
            }],
        );
        ephemeral.search_cache.clear();
        let eph_hits = ephemeral.search("efemera exclusiva");
        assert_eq!(eph_hits.len(), 1);
        assert_eq!(eph_hits[0].id, mem_id);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bounded_lru_evicts_persistent_caches_preserves_search_hits_and_never_evicts_ephemeral() {
        let dir = temp_dir("bounded-lru");
        let key = [0x42_u8; 32];
        let mut store = ThreadStore::open_with_key(dir.clone(), Some(key));

        let total = SEARCH_CACHE_MAX_ENTRIES + 24;
        let mut ids = Vec::with_capacity(total);
        for i in 0..total {
            let id = new_thread_id();
            store.save_thread(
                &id,
                "claude",
                &[PlainTurn {
                    role: "user".into(),
                    content: format!("Conversa historica numero {i} marcador_global_lru"),
                }],
            );
            ids.push(id);
        }

        assert!(
            store.memory_threads.len() <= MEMORY_THREADS_MAX_ENTRIES,
            "memory_threads deve respeitar teto de entradas"
        );
        assert!(
            store.memory_threads.total_bytes() <= MEMORY_THREADS_MAX_BYTES,
            "memory_threads deve respeitar teto de bytes"
        );
        assert!(
            store.search_cache.len() <= SEARCH_CACHE_MAX_ENTRIES,
            "search_cache deve respeitar teto de entradas"
        );
        assert!(
            store.search_cache.total_bytes() <= SEARCH_CACHE_MAX_BYTES,
            "search_cache deve respeitar teto de bytes"
        );

        // Thread antigo despejado da RAM recarrega do disco normalmente.
        let oldest = &ids[0];
        assert!(!store.memory_threads.contains_key(oldest));
        let reloaded = store.load_thread(oldest).expect("reload from disk");
        assert!(reloaded.turns[0].content.contains("numero 0"));

        // Busca encontra TODAS as conversas mesmo excedendo a capacidade do search_cache.
        let hits = store.search("marcador_global_lru");
        assert_eq!(hits.len(), total);
        assert!(store.search_cache.len() <= SEARCH_CACHE_MAX_ENTRIES);

        // Modo efêmero nunca despeja conversas de memory_threads.
        let mut ephemeral = ThreadStore::open_with_key(dir.clone(), None);
        let eph_total = MEMORY_THREADS_MAX_ENTRIES + 10;
        let mut eph_ids = Vec::with_capacity(eph_total);
        for i in 0..eph_total {
            let id = new_thread_id();
            ephemeral.save_thread(
                &id,
                "openai",
                &[PlainTurn {
                    role: "user".into(),
                    content: format!("Efemera {i}"),
                }],
            );
            eph_ids.push(id);
        }
        assert_eq!(ephemeral.memory_threads.len(), eph_total);
        assert!(ephemeral.load_thread(&eph_ids[0]).is_ok());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
