// The clipboard history's list: a ring of the last 50 copies, newest first, with the rules for
// what is skipped, what is the same copy again, what stays pinned and what goes when it is full.
// Pure data: no clipboard, no disk, no window. Reading the clipboard is watch.rs, saving is mod.rs.
//
// The exclusion rule (`skip`) is ported from BrimDeck's src/BrimDeck/Native/ClipboardWatch.cs
// (Apache-2.0): a copy that carries ExcludeClipboardContentFromMonitorProcessing, or
// CanIncludeInClipboardHistory = 0, is never read. Rewritten in Rust, not copied.

use serde::{Deserialize, Serialize};

/// Default maximum items kept, pinned ones included.
pub const MAX_ITEMS: usize = 50;
/// Lowest configurable retention limit.
pub const MIN_MAX_ITEMS: usize = 50;
/// Highest configurable retention limit.
pub const MAX_MAX_ITEMS: usize = 500;
/// Maximum file paths kept for a single `Kind::Files` copy.
pub const MAX_FILES: usize = 50;
/// Pinned items never fall out of the ring; this many at most, so there is always room for new copies.
pub const MAX_PINNED: usize = 20;
/// A text longer than this (in characters) is not kept.
pub const MAX_TEXT_CHARS: usize = 100_000;
/// One picture, as PNG bytes.
pub const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
/// All the pictures together, as PNG bytes (unpinned ones live in memory only).
pub const MAX_IMAGES_TOTAL: usize = 48 * 1024 * 1024;

/// Clamps the retention limit to the supported `[50, 500]` range.
pub fn clamp_max_items(limit: usize) -> usize {
    limit.clamp(MIN_MAX_ITEMS, MAX_MAX_ITEMS)
}

/// Extracts the file or folder basename from a Windows or POSIX path.
pub fn file_basename(path: &str) -> &str {
    let trimmed = path.trim().trim_end_matches(['\\', '/']);
    trimmed
        .rsplit(['\\', '/'])
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(trimmed)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Text,
    Image,
    Files,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KindFilter {
    #[default]
    All,
    Text,
    Image,
    Files,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    pub id: u64,
    pub kind: Kind,
    /// The copied text; empty for a picture or file list.
    pub text: String,
    /// A picture's small preview, as a `data:image/png;base64,…` address; empty for text or files.
    pub thumb: String,
    pub width: u32,
    pub height: u32,
    /// What tells one picture from another (a hash of its bytes); 0 for text or files.
    pub key: u64,
    /// A picture's PNG size, for the memory budget; 0 for text or files.
    pub bytes: usize,
    pub pinned: bool,
    pub at_ms: u64,
    /// Human-readable source application name (e.g. "Figma", "VS Code"), if known.
    pub source_app: Option<String>,
    /// Normalized lowercase source application identifier (process stem), if known.
    pub source_app_id: Option<String>,
    /// Copied file paths for `Kind::Files` entries (paths only, capped at `MAX_FILES`).
    pub files: Vec<String>,
}

/// What the clipboard says about the copy's privacy (see `skip`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HistoryMark {
    /// No `CanIncludeInClipboardHistory` format on the clipboard.
    Absent,
    /// The format is there, with this value (0: do not keep, 1: may be kept).
    Value(u32),
    /// The format is there but could not be read: treated as private.
    Unreadable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Marks {
    /// `ExcludeClipboardContentFromMonitorProcessing` is on the clipboard: what password managers set.
    pub exclude_monitor: bool,
    pub history: HistoryMark,
    /// Files copied in the Explorer (`CF_HDROP`). Recorded as `Kind::Files` unless privacy marks block it.
    pub has_files: bool,
}

/// Whether this copy must not be recorded: a password manager asked for it
/// (`ExcludeClipboardContentFromMonitorProcessing`, `CanIncludeInClipboardHistory` = 0 or unreadable).
pub fn skip(marks: &Marks) -> bool {
    marks.exclude_monitor
        || matches!(
            marks.history,
            HistoryMark::Value(0) | HistoryMark::Unreadable
        )
}

#[derive(Debug)]
pub struct History {
    /// Newest first.
    items: Vec<Item>,
    next_id: u64,
    max_items: usize,
}

impl Default for History {
    fn default() -> Self {
        Self::new()
    }
}

impl History {
    pub fn new() -> Self {
        Self::with_max_items(MAX_ITEMS)
    }

    pub fn with_max_items(max_items: usize) -> Self {
        History {
            items: Vec::new(),
            next_id: 1,
            max_items: clamp_max_items(max_items),
        }
    }

    pub fn max_items(&self) -> usize {
        self.max_items
    }

    pub fn set_max_items(&mut self, max_items: usize) {
        self.max_items = clamp_max_items(max_items);
        self.trim();
    }

    /// Newest first, in the order they were last copied.
    #[allow(dead_code)]
    pub fn items(&self) -> &[Item] {
        &self.items
    }

    /// What the list shows: pinned first, then by recency.
    pub fn display_order(&self) -> Vec<&Item> {
        let mut out: Vec<&Item> = self.items.iter().collect();
        out.sort_by_key(|item| !item.pinned);
        out
    }

    pub fn get(&self, id: u64) -> Option<&Item> {
        self.items.iter().find(|item| item.id == id)
    }

    pub fn contains(&self, id: u64) -> bool {
        self.get(id).is_some()
    }

    fn new_id(&mut self) -> u64 {
        let id = self.next_id.max(1);
        self.next_id = id + 1;
        id
    }

    /// A text copy. None when it is blank or too long to keep. The same text again moves to the front
    /// (keeping its pin) instead of making a second item.
    #[allow(dead_code)]
    pub fn add_text(&mut self, text: &str, now_ms: u64) -> Option<u64> {
        self.add_text_with_source(text, now_ms, None, None)
    }

    /// A text copy with optional source application metadata.
    pub fn add_text_with_source(
        &mut self,
        text: &str,
        now_ms: u64,
        source_app: Option<String>,
        source_app_id: Option<String>,
    ) -> Option<u64> {
        if text.trim().is_empty() || text.chars().count() > MAX_TEXT_CHARS {
            return None;
        }
        if let Some(pos) = self
            .items
            .iter()
            .position(|i| i.kind == Kind::Text && i.text == text)
        {
            return Some(self.bring_to_front_with_source(pos, now_ms, source_app, source_app_id));
        }
        let id = self.new_id();
        self.items.insert(
            0,
            Item {
                id,
                kind: Kind::Text,
                text: text.to_string(),
                thumb: String::new(),
                width: 0,
                height: 0,
                key: 0,
                bytes: 0,
                pinned: false,
                at_ms: now_ms,
                source_app,
                source_app_id,
                files: Vec::new(),
            },
        );
        self.trim();
        Some(id)
    }

    /// A picture copy (its PNG bytes are kept by the caller under the returned id).
    #[allow(dead_code)]
    pub fn add_image(
        &mut self,
        key: u64,
        bytes: usize,
        width: u32,
        height: u32,
        thumb: String,
        now_ms: u64,
    ) -> Option<u64> {
        self.add_image_with_source(key, bytes, width, height, thumb, now_ms, None, None)
    }

    /// A picture copy with optional source application metadata.
    #[allow(clippy::too_many_arguments)]
    pub fn add_image_with_source(
        &mut self,
        key: u64,
        bytes: usize,
        width: u32,
        height: u32,
        thumb: String,
        now_ms: u64,
        source_app: Option<String>,
        source_app_id: Option<String>,
    ) -> Option<u64> {
        if bytes == 0 || bytes > MAX_IMAGE_BYTES {
            return None;
        }
        if let Some(pos) = self
            .items
            .iter()
            .position(|i| i.kind == Kind::Image && i.key == key)
        {
            return Some(self.bring_to_front_with_source(pos, now_ms, source_app, source_app_id));
        }
        let id = self.new_id();
        self.items.insert(
            0,
            Item {
                id,
                kind: Kind::Image,
                text: String::new(),
                thumb,
                width,
                height,
                key,
                bytes,
                pinned: false,
                at_ms: now_ms,
                source_app,
                source_app_id,
                files: Vec::new(),
            },
        );
        self.trim();
        Some(id)
    }

    /// A `CF_HDROP` file-list copy (paths only, capped at `MAX_FILES`).
    pub fn add_files(
        &mut self,
        files: Vec<String>,
        now_ms: u64,
        source_app: Option<String>,
        source_app_id: Option<String>,
    ) -> Option<u64> {
        let cleaned: Vec<String> = files
            .into_iter()
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .take(MAX_FILES)
            .collect();
        if cleaned.is_empty() {
            return None;
        }
        if let Some(pos) = self
            .items
            .iter()
            .position(|i| i.kind == Kind::Files && i.files == cleaned)
        {
            return Some(self.bring_to_front_with_source(pos, now_ms, source_app, source_app_id));
        }
        let id = self.new_id();
        self.items.insert(
            0,
            Item {
                id,
                kind: Kind::Files,
                text: String::new(),
                thumb: String::new(),
                width: 0,
                height: 0,
                key: 0,
                bytes: 0,
                pinned: false,
                at_ms: now_ms,
                source_app,
                source_app_id,
                files: cleaned,
            },
        );
        self.trim();
        Some(id)
    }

    fn bring_to_front(&mut self, pos: usize, now_ms: u64) -> u64 {
        let mut item = self.items.remove(pos);
        item.at_ms = now_ms;
        let id = item.id;
        self.items.insert(0, item);
        id
    }

    fn bring_to_front_with_source(
        &mut self,
        pos: usize,
        now_ms: u64,
        source_app: Option<String>,
        source_app_id: Option<String>,
    ) -> u64 {
        let mut item = self.items.remove(pos);
        item.at_ms = now_ms;
        if source_app.is_some() {
            item.source_app = source_app;
        }
        if source_app_id.is_some() {
            item.source_app_id = source_app_id;
        }
        let id = item.id;
        self.items.insert(0, item);
        id
    }

    /// An item copied back by the user: it is the newest again.
    pub fn touch(&mut self, id: u64, now_ms: u64) {
        if let Some(pos) = self.items.iter().position(|i| i.id == id) {
            self.bring_to_front(pos, now_ms);
        }
    }

    /// False when there is no such item, or 20 are pinned already.
    pub fn set_pinned(&mut self, id: u64, pinned: bool) -> bool {
        let others = self.items.iter().filter(|i| i.pinned && i.id != id).count();
        if pinned && others >= MAX_PINNED {
            return false;
        }
        match self.items.iter_mut().find(|i| i.id == id) {
            Some(item) => {
                item.pinned = pinned;
                true
            }
            None => false,
        }
    }

    pub fn remove(&mut self, id: u64) -> bool {
        let before = self.items.len();
        self.items.retain(|i| i.id != id);
        self.items.len() != before
    }

    pub fn clear(&mut self) {
        self.items.clear();
    }

    /// Removes all unpinned items while preserving every pinned item in order.
    /// Returns how many items were removed.
    pub fn clear_unpinned(&mut self) -> usize {
        let before = self.items.len();
        self.items.retain(|i| i.pinned);
        before - self.items.len()
    }

    /// Searches all stored items (full in-memory text up to `MAX_TEXT_CHARS`, image dimensions,
    /// file basenames, and source app names) in display order (pinned first, then newest),
    /// filtered by `kind` and `pinned_only`.
    pub fn search(&self, query: &str, kind: KindFilter, pinned_only: bool) -> Vec<&Item> {
        let needle = query.trim().to_lowercase();
        self.display_order()
            .into_iter()
            .filter(|item| {
                if pinned_only && !item.pinned {
                    return false;
                }
                match kind {
                    KindFilter::All => true,
                    KindFilter::Text => item.kind == Kind::Text,
                    KindFilter::Image => item.kind == Kind::Image,
                    KindFilter::Files => item.kind == Kind::Files,
                }
            })
            .filter(|item| {
                if needle.is_empty() {
                    return true;
                }
                let app_matches = item
                    .source_app
                    .as_deref()
                    .is_some_and(|app| app.to_lowercase().contains(&needle))
                    || item
                        .source_app_id
                        .as_deref()
                        .is_some_and(|id| id.to_lowercase().contains(&needle));
                if app_matches {
                    return true;
                }
                match item.kind {
                    Kind::Text => item.text.to_lowercase().contains(&needle),
                    Kind::Image => {
                        let meta = format!(
                            "imagem {}x{} {}×{}",
                            item.width, item.height, item.width, item.height
                        );
                        meta.contains(&needle)
                    }
                    Kind::Files => {
                        let meta = format!("{} arquivos arquivo", item.files.len());
                        meta.contains(&needle)
                            || item
                                .files
                                .iter()
                                .any(|p| file_basename(p).to_lowercase().contains(&needle))
                    }
                }
            })
            .collect()
    }

    pub fn images_total(&self) -> usize {
        self.items.iter().map(|i| i.bytes).sum()
    }

    /// Drops the oldest unpinned items past `max_items`, and the oldest unpinned pictures past the memory budget.
    fn trim(&mut self) {
        while self.items.len() > self.max_items {
            match self.items.iter().rposition(|i| !i.pinned) {
                Some(pos) => {
                    self.items.remove(pos);
                }
                None => break,
            }
        }
        while self.images_total() > MAX_IMAGES_TOTAL {
            match self
                .items
                .iter()
                .rposition(|i| !i.pinned && i.kind == Kind::Image)
            {
                Some(pos) => {
                    self.items.remove(pos);
                }
                None => break,
            }
        }
    }

    /// The text items, newest first (legacy helper).
    #[allow(dead_code)]
    pub fn stored_texts(&self) -> Vec<StoredText> {
        self.items
            .iter()
            .filter(|i| i.kind == Kind::Text)
            .map(|i| StoredText {
                text: i.text.clone(),
                pinned: i.pinned,
                at_ms: i.at_ms,
                source_app: i.source_app.clone(),
                source_app_id: i.source_app_id.clone(),
            })
            .collect()
    }

    /// Full serializable snapshot: texts, file lists, and metadata for pinned images.
    pub fn stored_history(&self) -> StoredHistory {
        let mut texts = Vec::new();
        let mut pinned_images = Vec::new();
        let mut files = Vec::new();
        for i in &self.items {
            match i.kind {
                Kind::Text => texts.push(StoredText {
                    text: i.text.clone(),
                    pinned: i.pinned,
                    at_ms: i.at_ms,
                    source_app: i.source_app.clone(),
                    source_app_id: i.source_app_id.clone(),
                }),
                Kind::Image if i.pinned => pinned_images.push(StoredPinnedImage {
                    key: i.key,
                    width: i.width,
                    height: i.height,
                    at_ms: i.at_ms,
                    source_app: i.source_app.clone(),
                    source_app_id: i.source_app_id.clone(),
                }),
                Kind::Image => {}
                Kind::Files => files.push(StoredFiles {
                    files: i.files.clone(),
                    pinned: i.pinned,
                    at_ms: i.at_ms,
                    source_app: i.source_app.clone(),
                    source_app_id: i.source_app_id.clone(),
                }),
            }
        }
        StoredHistory {
            version: 2,
            texts,
            pinned_images,
            files,
        }
    }

    /// Rebuilds the list from legacy `Vec<StoredText>` (newest first). Anything that no longer passes the rules is left out.
    #[allow(dead_code)]
    pub fn from_stored(stored: Vec<StoredText>) -> Self {
        Self::from_stored_with_limit(stored, MAX_ITEMS)
    }

    /// Rebuilds the list from legacy `Vec<StoredText>` with a configurable retention limit.
    #[allow(dead_code)]
    pub fn from_stored_with_limit(stored: Vec<StoredText>, max_items: usize) -> Self {
        let limit = clamp_max_items(max_items);
        let mut history = History::with_max_items(limit);
        // Oldest first, so each add lands in front of the older ones.
        for entry in stored.into_iter().take(limit).rev() {
            if let Some(id) = history.add_text_with_source(
                &entry.text,
                entry.at_ms,
                entry.source_app,
                entry.source_app_id,
            ) {
                if entry.pinned {
                    history.set_pinned(id, true);
                }
            }
        }
        history
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredText {
    pub text: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_app: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_app_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredPinnedImage {
    pub key: u64,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_app: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_app_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredFiles {
    pub files: Vec<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_app: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_app_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredHistory {
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub texts: Vec<StoredText>,
    #[serde(default)]
    pub pinned_images: Vec<StoredPinnedImage>,
    #[serde(default)]
    pub files: Vec<StoredFiles>,
}

impl StoredHistory {
    /// Parses either the v2 `StoredHistory` object or a legacy `Vec<StoredText>` array.
    pub fn from_json_slice(plain: &[u8]) -> Option<Self> {
        if let Ok(stored) = serde_json::from_slice::<StoredHistory>(plain) {
            return Some(stored);
        }
        serde_json::from_slice::<Vec<StoredText>>(plain)
            .ok()
            .map(|texts| StoredHistory {
                version: 1,
                texts,
                pinned_images: Vec::new(),
                files: Vec::new(),
            })
    }

    pub fn is_empty(&self) -> bool {
        self.texts.is_empty() && self.pinned_images.is_empty() && self.files.is_empty()
    }
}

/// Counts non-empty lines in `text`.
pub fn text_lines(text: &str) -> usize {
    text.lines().filter(|line| !line.trim().is_empty()).count()
}

/// Builds a UTF-8-safe preview snippet of at most `max_chars` characters (plus optional `…`
/// markers), centered around the first case-insensitive occurrence of `query` when it falls past
/// the beginning of `text`.
pub fn match_snippet(text: &str, query: &str, max_chars: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    let total = chars.len();
    let needle_chars: Vec<char> = query.trim().to_lowercase().chars().collect();
    if needle_chars.is_empty() || total <= max_chars {
        let mut out: String = chars.iter().take(max_chars).collect();
        if total > max_chars {
            out.push('…');
        }
        return out;
    }

    // Map each lowercased char back to its originating char index in `chars` so Unicode case
    // expansion (e.g. 'İ' -> "i\u{307}") never panics or misaligns boundaries.
    let mut lower_chars: Vec<char> = Vec::with_capacity(total);
    let mut orig_idx: Vec<usize> = Vec::with_capacity(total);
    for (idx, &ch) in chars.iter().enumerate() {
        for lc in ch.to_lowercase() {
            lower_chars.push(lc);
            orig_idx.push(idx);
        }
    }

    let match_start_char = lower_chars
        .windows(needle_chars.len())
        .position(|w| w == needle_chars.as_slice())
        .map(|pos| orig_idx[pos]);

    let start = match match_start_char {
        Some(pos) if pos + needle_chars.len() > max_chars => {
            let lead = max_chars / 3;
            pos.saturating_sub(lead)
                .min(total.saturating_sub(max_chars))
        }
        _ => 0,
    };
    let end = (start + max_chars).min(total);

    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.extend(&chars[start..end]);
    if end < total {
        out.push('…');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(h: &History) -> Vec<&str> {
        h.items().iter().map(|i| i.text.as_str()).collect()
    }

    #[test]
    fn the_newest_copy_comes_first() {
        let mut h = History::new();
        h.add_text("um", 1);
        h.add_text("dois", 2);
        assert_eq!(texts(&h), ["dois", "um"]);
    }

    #[test]
    fn blank_and_huge_texts_are_not_kept() {
        let mut h = History::new();
        assert_eq!(h.add_text("   \n\t", 1), None);
        assert_eq!(h.add_text("", 1), None);
        assert_eq!(h.add_text(&"a".repeat(MAX_TEXT_CHARS + 1), 1), None);
        assert!(h.add_text(&"a".repeat(MAX_TEXT_CHARS), 1).is_some());
        assert_eq!(h.items().len(), 1);
    }

    #[test]
    fn the_same_text_again_moves_up_and_keeps_its_pin_and_id() {
        let mut h = History::new();
        let a = h.add_text("a", 1).unwrap();
        h.add_text("b", 2);
        assert!(h.set_pinned(a, true));
        assert_eq!(h.add_text("a", 3), Some(a));
        assert_eq!(texts(&h), ["a", "b"]);
        assert!(h.get(a).unwrap().pinned);
        assert_eq!(h.get(a).unwrap().at_ms, 3);
        assert_eq!(h.items().len(), 2);
    }

    #[test]
    fn a_picture_is_the_same_by_its_key_and_a_text_is_never_a_picture() {
        let mut h = History::new();
        let a = h.add_image(7, 100, 10, 10, "x".into(), 1).unwrap();
        h.add_text("t", 2);
        assert_eq!(h.add_image(7, 100, 10, 10, "x".into(), 3), Some(a));
        assert_eq!(h.items().len(), 2);
        assert_eq!(h.items()[0].id, a);
        assert!(h
            .add_image(8, MAX_IMAGE_BYTES + 1, 1, 1, String::new(), 4)
            .is_none());
        assert!(h.add_image(9, 0, 1, 1, String::new(), 4).is_none());
    }

    #[test]
    fn the_ring_keeps_fifty_and_drops_the_oldest() {
        let mut h = History::new();
        for n in 0..60 {
            h.add_text(&format!("item {n}"), n);
        }
        assert_eq!(h.items().len(), MAX_ITEMS);
        assert_eq!(h.items()[0].text, "item 59");
        assert_eq!(h.items().last().unwrap().text, "item 10");
    }

    #[test]
    fn pinned_items_survive_the_ring() {
        let mut h = History::new();
        let first = h.add_text("fixo", 0).unwrap();
        assert!(h.set_pinned(first, true));
        for n in 1..80 {
            h.add_text(&format!("item {n}"), n);
        }
        assert_eq!(h.items().len(), MAX_ITEMS);
        assert!(h.contains(first));
        assert_eq!(
            h.display_order()[0].id,
            first,
            "pinned come first in the list"
        );
    }

    #[test]
    fn at_most_twenty_can_be_pinned() {
        let mut h = History::new();
        let ids: Vec<u64> = (0..25)
            .map(|n| h.add_text(&format!("t{n}"), n).unwrap())
            .collect();
        for id in &ids[..MAX_PINNED] {
            assert!(h.set_pinned(*id, true));
        }
        assert!(!h.set_pinned(ids[MAX_PINNED], true));
        // Pinning one that is pinned already is not "one more".
        assert!(h.set_pinned(ids[0], true));
        assert!(h.set_pinned(ids[0], false));
        assert!(h.set_pinned(ids[MAX_PINNED], true));
        assert!(!h.set_pinned(9999, true));
    }

    #[test]
    fn pictures_past_the_memory_budget_drop_the_oldest_unpinned() {
        let mut h = History::new();
        let size = MAX_IMAGE_BYTES;
        let ids: Vec<u64> = (0..8)
            .map(|n| h.add_image(n, size, 1, 1, String::new(), n).unwrap())
            .collect();
        // 8 × 8 MB = 64 MB > 48 MB: the oldest ones went.
        assert!(h.images_total() <= MAX_IMAGES_TOTAL);
        assert!(!h.contains(ids[0]));
        assert!(h.contains(ids[7]));
    }

    #[test]
    fn remove_and_clear() {
        let mut h = History::new();
        let a = h.add_text("a", 1).unwrap();
        h.add_text("b", 2);
        assert!(h.remove(a));
        assert!(!h.remove(a));
        assert_eq!(texts(&h), ["b"]);
        h.clear();
        assert!(h.items().is_empty());
    }

    #[test]
    fn touch_makes_an_item_the_newest() {
        let mut h = History::new();
        let a = h.add_text("a", 1).unwrap();
        h.add_text("b", 2);
        h.touch(a, 5);
        assert_eq!(texts(&h), ["a", "b"]);
    }

    #[test]
    fn a_password_manager_copy_is_skipped() {
        let open = Marks {
            exclude_monitor: false,
            history: HistoryMark::Absent,
            has_files: false,
        };
        assert!(!skip(&open));
        assert!(skip(&Marks {
            exclude_monitor: true,
            ..open
        }));
        assert!(skip(&Marks {
            history: HistoryMark::Value(0),
            ..open
        }));
        assert!(skip(&Marks {
            history: HistoryMark::Unreadable,
            ..open
        }));
        assert!(!skip(&Marks {
            history: HistoryMark::Value(1),
            ..open
        }));
        // CF_HDROP files are now recorded unless OS privacy marks block them.
        assert!(!skip(&Marks {
            has_files: true,
            ..open
        }));
        assert!(skip(&Marks {
            exclude_monitor: true,
            has_files: true,
            ..open
        }));
    }

    #[test]
    fn only_texts_are_saved_and_they_come_back_in_order_with_their_pins() {
        let mut h = History::new();
        let a = h.add_text("a", 1).unwrap();
        h.add_image(1, 10, 1, 1, "t".into(), 2);
        h.add_text("b", 3);
        h.set_pinned(a, true);
        let stored = h.stored_texts();
        assert_eq!(stored.len(), 2);
        let back = History::from_stored(stored);
        assert_eq!(texts(&back), ["b", "a"]);
        assert!(back.items()[1].pinned);
        assert_eq!(back.items()[1].at_ms, 1);
    }

    #[test]
    fn a_file_with_junk_in_it_cannot_break_the_rules() {
        let junk = vec![
            StoredText {
                text: "  ".into(),
                pinned: true,
                at_ms: 0,
                source_app: None,
                source_app_id: None,
            },
            StoredText {
                text: "ok".into(),
                pinned: false,
                at_ms: 0,
                source_app: None,
                source_app_id: None,
            },
        ];
        let h = History::from_stored(junk);
        assert_eq!(texts(&h), ["ok"]);
        let many: Vec<StoredText> = (0..200)
            .map(|n| StoredText {
                text: format!("{n}"),
                pinned: false,
                at_ms: 0,
                source_app: None,
                source_app_id: None,
            })
            .collect();
        assert_eq!(History::from_stored(many).items().len(), MAX_ITEMS);
    }

    #[test]
    fn max_items_clamps_between_50_and_500_and_trims_when_lowered() {
        assert_eq!(clamp_max_items(10), MIN_MAX_ITEMS);
        assert_eq!(clamp_max_items(200), 200);
        assert_eq!(clamp_max_items(9999), MAX_MAX_ITEMS);

        let mut h = History::with_max_items(200);
        assert_eq!(h.max_items(), 200);
        let pinned = h.add_text("fixo", 0).unwrap();
        assert!(h.set_pinned(pinned, true));
        for n in 1..120 {
            h.add_text(&format!("item {n}"), n);
        }
        assert_eq!(h.items().len(), 120);

        h.set_max_items(50);
        assert_eq!(h.max_items(), 50);
        assert_eq!(h.items().len(), 50);
        assert!(
            h.contains(pinned),
            "pinned item survives lowering max_items"
        );
    }

    #[test]
    fn files_items_dedupe_cap_at_50_and_search_by_basename_and_source_app() {
        let mut h = History::new();
        let many: Vec<String> = (0..70)
            .map(|i| format!(r"C:\Users\Public\doc-{i}.pdf"))
            .collect();
        let id = h
            .add_files(many, 10, Some("Explorer".into()), Some("explorer".into()))
            .unwrap();
        let item = h.get(id).unwrap();
        assert_eq!(item.kind, Kind::Files);
        assert_eq!(item.files.len(), MAX_FILES);
        assert_eq!(item.source_app.as_deref(), Some("Explorer"));

        // Duplicate list moves to front keeping same id
        let dup = h
            .add_files(
                item.files.clone(),
                20,
                Some("Explorer".into()),
                Some("explorer".into()),
            )
            .unwrap();
        assert_eq!(dup, id);
        assert_eq!(h.items().len(), 1);

        // Search by basename, source app, and kind filter
        assert_eq!(h.search("doc-49.pdf", KindFilter::All, false).len(), 1);
        assert_eq!(h.search("explorer", KindFilter::All, false).len(), 1);
        assert_eq!(h.search("", KindFilter::Files, false).len(), 1);
        assert_eq!(h.search("", KindFilter::Text, false).len(), 0);
    }

    #[test]
    fn stored_history_parses_v2_and_legacy_vec_stored_text() {
        let legacy_json = br#"[{"text":"legado","pinned":true,"atMs":42}]"#;
        let migrated = StoredHistory::from_json_slice(legacy_json).unwrap();
        assert_eq!(migrated.version, 1);
        assert_eq!(migrated.texts.len(), 1);
        assert_eq!(migrated.texts[0].text, "legado");
        assert!(migrated.texts[0].pinned);
        assert_eq!(migrated.texts[0].at_ms, 42);
        assert!(migrated.pinned_images.is_empty());
        assert!(migrated.files.is_empty());

        let mut h = History::new();
        let img = h
            .add_image_with_source(
                99,
                100,
                640,
                480,
                "thumb".into(),
                10,
                Some("Figma".into()),
                Some("figma".into()),
            )
            .unwrap();
        h.set_pinned(img, true);
        h.add_files(
            vec![r"C:\relatorio.pdf".into()],
            11,
            Some("Explorer".into()),
            Some("explorer".into()),
        );
        let snap = h.stored_history();
        let json = serde_json::to_vec(&snap).unwrap();
        let parsed = StoredHistory::from_json_slice(&json).unwrap();
        assert_eq!(parsed, snap);
        assert_eq!(parsed.pinned_images.len(), 1);
        assert_eq!(parsed.files.len(), 1);
    }

    #[test]
    fn clear_unpinned_keeps_pinned_items_and_removes_rest() {
        let mut h = History::new();
        let a = h.add_text("fixo um", 1).unwrap();
        h.add_text("temporario", 2);
        let b = h.add_text("fixo dois", 3).unwrap();
        h.add_image(42, 100, 10, 10, "t".into(), 4);
        assert!(h.set_pinned(a, true));
        assert!(h.set_pinned(b, true));

        let removed = h.clear_unpinned();
        assert_eq!(removed, 2);
        assert_eq!(texts(&h), ["fixo dois", "fixo um"]);
        assert!(h.get(a).unwrap().pinned);
        assert!(h.get(b).unwrap().pinned);
    }

    #[test]
    fn search_matches_past_preview_limit_and_respects_filters() {
        let mut h = History::new();
        let long = format!("{}deploy_prod_token{}", "x".repeat(400), "y".repeat(40));
        let long_id = h.add_text(&long, 1).unwrap();
        let pinned_id = h.add_text("SELECT * FROM deploy_prod", 2).unwrap();
        assert!(h.set_pinned(pinned_id, true));
        let img_id = h.add_image(9, 100, 1280, 720, "thumb".into(), 3).unwrap();

        let hits = h.search("DEPLOY_PROD", KindFilter::All, false);
        let ids: Vec<u64> = hits.iter().map(|i| i.id).collect();
        assert_eq!(ids, vec![pinned_id, long_id]);

        let pinned_hits = h.search("deploy_prod", KindFilter::All, true);
        assert_eq!(pinned_hits.len(), 1);
        assert_eq!(pinned_hits[0].id, pinned_id);

        let img_hits = h.search("", KindFilter::Image, false);
        assert_eq!(img_hits.len(), 1);
        assert_eq!(img_hits[0].id, img_id);

        let img_query = h.search("1280", KindFilter::All, false);
        assert_eq!(img_query.len(), 1);
        assert_eq!(img_query[0].id, img_id);
    }

    #[test]
    fn match_snippet_centers_around_match_past_preview_limit() {
        let long = format!("{}deploy_prod{}", "a".repeat(500), "b".repeat(80));
        let snip = match_snippet(&long, "deploy_prod", 120);
        assert!(snip.starts_with('…'));
        assert!(snip.contains("deploy_prod"));
        assert!(snip.chars().count() <= 122);
    }

    #[test]
    fn text_lines_counts_non_empty_lines() {
        assert_eq!(text_lines(""), 0);
        assert_eq!(text_lines("uma linha"), 1);
        assert_eq!(text_lines("a\n\nb\r\nc"), 3);
    }
}
