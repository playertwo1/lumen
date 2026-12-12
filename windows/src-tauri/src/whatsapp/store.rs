// O armazenamento cifrado das conversas lidas do WhatsApp pessoal (J1.4, D24): as mensagens das
// conversas que o dono deixou o Lumen ler e, depois, o que o Lumen tira delas (promessas,
// pendências, resumos). É o único lugar em disco onde texto de conversa pode estar, e só cifrado.
//
// Cifra: AES-256-GCM da crate `ring`, que o projeto já usa (HMAC do webhook, TLS do celular).
// Nada de cripto caseira: um nonce aleatório de 96 bits novo a cada gravação do arquivo inteiro, o
// cabeçalho do arquivo como dado autenticado. A chave de 32 bytes fica no Credential Manager
// (`secrets::PESSOAL_INTERNAL_KEYS`), nunca em disco. Sem a chave, o arquivo é lixo: perdê-la
// equivale a apagar a cópia, e a ponte continua tendo as mensagens para ler de novo.
//
// Nada daqui vai para log: quem chama só registra ids opacos (`tag`) e contagens.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};

/// Cabeçalho do arquivo (e dado autenticado da cifra): formato e versão.
const MAGIC: &[u8; 8] = b"LUMENPS1";
/// Quantas mensagens ficam por conversa: as mais novas.
pub const MAX_PER_CHAT: usize = 500;
/// Teto de itens extraídos guardados.
pub const MAX_ITEMS: usize = 2_000;
/// Nome da entrada no Credential Manager.
pub const KEY_NAME: &str = "pessoal-store-key";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredMessage {
    pub id: String,
    pub sender: String,
    pub sender_name: String,
    /// O texto; de mídia sem texto, o rótulo ("[imagem]").
    pub text: String,
    /// Milissegundos desde 1970.
    pub ts: i64,
    pub from_me: bool,
    /// O tipo da mídia ("image", "sticker", "audio", "voice"), vazio sem mídia que o painel mostre.
    /// Cópias antigas não têm o campo: ficam vazias.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub media: String,
}

/// Algo tirado de uma conversa (promessa, pendência, resumo…): preenchido a partir da J2.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub chat: String,
    pub kind: String,
    pub text: String,
    pub ts: i64,
}

/// O que a janela de leitura deixou de fora de uma conversa (J1.5): quantas mensagens, quando a
/// ponte deixou contar, ou só "tem mais" quando não deixou (a ponte não informa o total de uma
/// conversa; só devolve até 500 mensagens por pedido). Só contagem, nunca texto.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct More {
    pub count: u32,
    /// O pedido bateu no teto da ponte: há mais do que `count`, sem saber quanto.
    pub unknown: bool,
}

impl More {
    pub fn is_none(&self) -> bool {
        self.count == 0 && !self.unknown
    }

    pub fn add(&mut self, other: More) {
        self.count = self.count.saturating_add(other.count);
        self.unknown |= other.unknown;
    }

    /// O marcador, no mesmo estilo dos rótulos de mídia ("[imagem]"). Vazio quando nada ficou de fora.
    pub fn label(&self) -> String {
        match (self.count, self.unknown) {
            (0, false) => String::new(),
            (_, true) => "e mais mensagens".to_string(),
            (1, false) => "e mais 1 mensagem".to_string(),
            (n, false) => format!("e mais {n} mensagens"),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatCopy {
    pub name: String,
    /// A mensagem mais nova já copiada (ms): a próxima leitura pede só o que veio depois.
    pub cursor_ms: i64,
    pub messages: Vec<StoredMessage>,
    /// O que ficou de fora da janela de 48 h / 50 mensagens ("e mais N mensagens").
    pub more: More,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Data {
    version: u32,
    chats: BTreeMap<String, ChatCopy>,
    items: Vec<Item>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StoreError {
    /// O arquivo existe mas não abre: chave outra, arquivo cortado ou adulterado.
    Unreadable,
    Io,
}

pub struct Store {
    path: PathBuf,
    key: [u8; 32],
    data: Data,
    dirty: bool,
}

/// Cópia imutável pronta para serializar, cifrar e gravar fora do lock do `STATE`.
pub struct StoreSnapshot {
    path: PathBuf,
    key: [u8; 32],
    data: Data,
}

impl StoreSnapshot {
    /// Grava o arquivo inteiro de novo, por um temporário e uma troca (nunca um arquivo pela metade).
    pub fn write(&self) -> Result<(), StoreError> {
        let plain = serde_json::to_vec(&self.data).map_err(|_| StoreError::Io)?;
        let sealed = seal(&self.key, &plain).ok_or(StoreError::Io)?;
        let dir = self.path.parent().ok_or(StoreError::Io)?;
        crate::platform::ensure_private_dir(dir).map_err(|_| StoreError::Io)?;
        let temp = self
            .path
            .with_extension(format!("tmp-{}", std::process::id()));
        let written =
            std::fs::write(&temp, sealed).and_then(|()| std::fs::rename(&temp, &self.path));
        if written.is_err() {
            let _ = std::fs::remove_file(&temp);
            return Err(StoreError::Io);
        }
        Ok(())
    }
}

fn seal(key: &[u8; 32], plain: &[u8]) -> Option<Vec<u8>> {
    let mut nonce = [0u8; NONCE_LEN];
    SystemRandom::new().fill(&mut nonce).ok()?;
    let sealing = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).ok()?);
    let mut buffer = plain.to_vec();
    sealing
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(MAGIC),
            &mut buffer,
        )
        .ok()?;
    let mut out = Vec::with_capacity(MAGIC.len() + NONCE_LEN + buffer.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&buffer);
    Some(out)
}

fn open_sealed(key: &[u8; 32], file: &[u8]) -> Option<Vec<u8>> {
    let rest = file.strip_prefix(MAGIC.as_slice())?;
    if rest.len() < NONCE_LEN + AES_256_GCM.tag_len() {
        return None;
    }
    let (nonce, cipher) = rest.split_at(NONCE_LEN);
    let opening = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).ok()?);
    let mut buffer = cipher.to_vec();
    let plain = opening
        .open_in_place(
            Nonce::try_assume_unique_for_key(nonce).ok()?,
            Aad::from(MAGIC),
            &mut buffer,
        )
        .ok()?;
    Some(plain.to_vec())
}

impl Store {
    /// Abre o arquivo (ou começa vazio quando ele não existe).
    pub fn open(path: &Path, key: [u8; 32]) -> Result<Store, StoreError> {
        let data = match std::fs::read(path) {
            Ok(bytes) => {
                let plain = open_sealed(&key, &bytes).ok_or(StoreError::Unreadable)?;
                serde_json::from_slice::<Data>(&plain).map_err(|_| StoreError::Unreadable)?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Data {
                version: 1,
                ..Data::default()
            },
            Err(_) => return Err(StoreError::Io),
        };
        Ok(Store {
            path: path.to_path_buf(),
            key,
            data,
            dirty: false,
        })
    }

    /// Devolve um snapshot imutável para gravação fora do lock, só quando houve mudança desde o
    /// último snapshot.
    pub fn take_dirty_snapshot(&mut self) -> Option<StoreSnapshot> {
        if !self.dirty {
            return None;
        }
        self.dirty = false;
        Some(StoreSnapshot {
            path: self.path.clone(),
            key: self.key,
            data: self.data.clone(),
        })
    }

    /// Grava o arquivo inteiro de novo, por um temporário e uma troca (nunca um arquivo pela metade).
    #[cfg(test)]
    pub fn save(&self) -> Result<(), StoreError> {
        StoreSnapshot {
            path: self.path.clone(),
            key: self.key,
            data: self.data.clone(),
        }
        .write()
    }

    /// Junta mensagens a uma conversa (as repetidas por id são trocadas), mantém as mais novas e
    /// avança o cursor. `name` só troca quando vier preenchido. Devolve quantas mensagens são novas.
    pub fn upsert(&mut self, chat: &str, name: &str, messages: Vec<StoredMessage>) -> usize {
        let mut changed = !self.data.chats.contains_key(chat);
        let copy = self.data.chats.entry(chat.to_string()).or_default();
        if !name.is_empty() && copy.name != name {
            copy.name = name.to_string();
            changed = true;
        }
        let mut added = 0;
        for message in messages {
            if message.ts > copy.cursor_ms {
                copy.cursor_ms = message.ts;
                changed = true;
            }
            match copy.messages.iter_mut().find(|m| m.id == message.id) {
                Some(old) => {
                    if *old != message {
                        *old = message;
                        changed = true;
                    }
                }
                None => {
                    copy.messages.push(message);
                    added += 1;
                    changed = true;
                }
            }
        }
        if changed {
            copy.messages.sort_by_key(|m| m.ts);
            let extra = copy.messages.len().saturating_sub(MAX_PER_CHAT);
            copy.messages.drain(..extra);
            self.dirty = true;
        }
        added
    }

    /// Soma ao marcador "e mais N mensagens" da conversa o que a janela deixou de fora. Só vale para
    /// uma conversa que já tem cópia (ou que está sendo criada pelo `upsert` logo antes).
    pub fn note_more(&mut self, chat: &str, more: More) {
        if more.is_none() {
            return;
        }
        if let Some(copy) = self.data.chats.get_mut(chat) {
            let before = copy.more;
            copy.more.add(more);
            if copy.more != before {
                self.dirty = true;
            }
        }
    }

    /// Anda o cursor de uma conversa já copiada até `ms` (nunca para trás).
    pub fn advance_cursor(&mut self, chat: &str, ms: i64) {
        if let Some(copy) = self.data.chats.get_mut(chat) {
            if ms > copy.cursor_ms {
                copy.cursor_ms = ms;
                self.dirty = true;
            }
        }
    }

    /// Troca o texto de uma mensagem já copiada (a transcrição de um áudio, J1.6). Falso quando a
    /// conversa ou a mensagem não está mais na cópia (apagada enquanto o áudio era transcrito).
    pub fn set_text(&mut self, chat: &str, message_id: &str, text: String) -> bool {
        let Some(message) = self
            .data
            .chats
            .get_mut(chat)
            .and_then(|c| c.messages.iter_mut().find(|m| m.id == message_id))
        else {
            return false;
        };
        if message.text != text {
            message.text = text;
            self.dirty = true;
        }
        true
    }

    pub fn has_message(&self, chat: &str, message_id: &str) -> bool {
        self.data
            .chats
            .get(chat)
            .is_some_and(|c| c.messages.iter().any(|m| m.id == message_id))
    }

    /// Apaga a cópia de uma conversa: as mensagens, o cursor e o que foi tirado dela.
    pub fn delete_chat(&mut self, chat: &str) -> bool {
        let had = self.data.chats.remove(chat).is_some();
        let before = self.data.items.len();
        self.data.items.retain(|i| i.chat != chat);
        let changed = had || self.data.items.len() != before;
        if changed {
            self.dirty = true;
        }
        changed
    }

    /// Mantém só as conversas que a regra ainda deixa ler; apaga a cópia do resto.
    pub fn retain_chats(&mut self, keep: impl Fn(&str) -> bool) -> usize {
        let drop: Vec<String> = self
            .data
            .chats
            .keys()
            .filter(|c| !keep(c))
            .cloned()
            .collect();
        let n = drop.len();
        for chat in drop {
            self.delete_chat(&chat);
        }
        n
    }

    pub fn put_item(&mut self, item: Item) {
        if self.data.items.last() == Some(&item) {
            return;
        }
        self.data.items.retain(|i| i.id != item.id);
        self.data.items.push(item);
        let extra = self.data.items.len().saturating_sub(MAX_ITEMS);
        self.data.items.drain(..extra);
        self.dirty = true;
    }

    /// Apaga um item (o rascunho que expirou ou já foi usado). `true` se existia.
    pub fn remove_item(&mut self, id: &str) -> bool {
        let before = self.data.items.len();
        self.data.items.retain(|i| i.id != id);
        let removed = self.data.items.len() != before;
        if removed {
            self.dirty = true;
        }
        removed
    }

    pub fn item(&self, id: &str) -> Option<&Item> {
        self.data.items.iter().find(|i| i.id == id)
    }

    pub fn items(&self, chat: Option<&str>) -> Vec<&Item> {
        self.data
            .items
            .iter()
            .filter(|i| chat.is_none_or(|c| i.chat == c))
            .collect()
    }

    #[allow(dead_code)]
    pub fn cursor(&self, chat: &str) -> i64 {
        self.data.chats.get(chat).map_or(0, |c| c.cursor_ms)
    }

    /// O cursor de cada conversa copiada (ms).
    pub fn cursors(&self) -> std::collections::HashMap<String, i64> {
        self.data
            .chats
            .iter()
            .map(|(k, c)| (k.clone(), c.cursor_ms))
            .collect()
    }

    pub fn chat(&self, chat: &str) -> Option<&ChatCopy> {
        self.data.chats.get(chat)
    }

    pub fn chat_ids(&self) -> Vec<String> {
        self.data.chats.keys().cloned().collect()
    }

    /// (conversa, quantas mensagens): o que a tela dos Ajustes mostra, sem texto nenhum.
    pub fn counts(&self) -> Vec<(String, usize)> {
        self.data
            .chats
            .iter()
            .map(|(k, c)| (k.clone(), c.messages.len()))
            .collect()
    }

    pub fn total_messages(&self) -> usize {
        self.data.chats.values().map(|c| c.messages.len()).sum()
    }
}

/// Um id opaco e curto de uma conversa para o log: os 4 primeiros bytes do SHA-256 do id dela, em
/// hexadecimal. Não revela o número nem o nome, e serve para ligar duas linhas do mesmo log.
pub fn tag(chat: &str) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, chat.as_bytes());
    digest.as_ref()[..4]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn decode_key(hex: &str) -> Option<[u8; 32]> {
    if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

/// A chave do Credential Manager; criada (32 bytes aleatórios) só quando o cofre diz com certeza
/// que não há uma. Cofre trancado ou com erro: None, e nada é criado por cima de uma chave que pode
/// existir (a lição da ponte: gerar outra deixaria o arquivo ilegível para sempre).
pub fn load_or_create_key() -> Option<[u8; 32]> {
    match crate::secrets::read_internal(KEY_NAME) {
        Ok(Some(hex)) => decode_key(&hex),
        Ok(None) => {
            let mut bytes = [0u8; 32];
            SystemRandom::new().fill(&mut bytes).ok()?;
            let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
            crate::secrets::set_internal(KEY_NAME, &hex).ok()?;
            // Só vale se o cofre devolve o que guardou.
            (crate::secrets::read_internal(KEY_NAME)
                .ok()
                .flatten()
                .as_deref()
                == Some(hex.as_str()))
            .then_some(bytes)
        }
        Err(_) => None,
    }
}

pub fn path() -> PathBuf {
    crate::platform::local_dir().join("pessoal.lumen")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Frase sintética conhecida: nunca pode aparecer no arquivo em disco.
    pub const SYNTHETIC: &str =
        "Frase sintetica de teste: a reuniao do projeto Alfa-Zeta fica para quinta";

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lumen-store-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("pessoal.lumen")
    }

    fn msg(id: &str, text: &str, ts: i64) -> StoredMessage {
        StoredMessage {
            id: id.into(),
            sender: "5500000000001@s.whatsapp.net".into(),
            sender_name: "Contato Teste".into(),
            text: text.into(),
            ts,
            from_me: false,
            media: String::new(),
        }
    }

    const KEY: [u8; 32] = [7u8; 32];

    #[test]
    fn what_is_saved_comes_back_and_the_file_has_no_readable_text() {
        let path = temp("roundtrip");
        let mut store = Store::open(&path, KEY).unwrap();
        assert_eq!(
            store.upsert(
                "5500000000001@s.whatsapp.net",
                "Contato Teste",
                vec![msg("A", SYNTHETIC, 1_000)]
            ),
            1
        );
        store.save().unwrap();
        let bytes = std::fs::read(&path).unwrap();
        let hay = String::from_utf8_lossy(&bytes);
        for needle in [
            SYNTHETIC,
            "Alfa-Zeta",
            "Contato Teste",
            "5500000000001",
            "whatsapp.net",
        ] {
            assert!(
                !hay.contains(needle),
                "o arquivo em disco contém {needle:?}"
            );
        }
        let again = Store::open(&path, KEY).unwrap();
        assert_eq!(
            again.chat("5500000000001@s.whatsapp.net").unwrap().messages[0].text,
            SYNTHETIC
        );
        assert_eq!(again.cursor("5500000000001@s.whatsapp.net"), 1_000);
    }

    #[test]
    fn another_key_or_a_damaged_file_does_not_open() {
        let path = temp("wrongkey");
        let mut store = Store::open(&path, KEY).unwrap();
        store.upsert("c", "n", vec![msg("A", "oi", 1)]);
        store.save().unwrap();
        assert_eq!(
            Store::open(&path, [8u8; 32]).err(),
            Some(StoreError::Unreadable)
        );
        let mut bytes = std::fs::read(&path).unwrap();
        let last = bytes.len() - 1;
        bytes[last] ^= 0xFF;
        std::fs::write(&path, &bytes).unwrap();
        assert_eq!(Store::open(&path, KEY).err(), Some(StoreError::Unreadable));
        std::fs::write(&path, b"texto solto").unwrap();
        assert_eq!(Store::open(&path, KEY).err(), Some(StoreError::Unreadable));
    }

    #[test]
    fn each_save_uses_a_new_nonce() {
        let path = temp("nonce");
        let store = Store::open(&path, KEY).unwrap();
        store.save().unwrap();
        let a = std::fs::read(&path).unwrap();
        store.save().unwrap();
        let b = std::fs::read(&path).unwrap();
        assert_ne!(a[8..8 + NONCE_LEN], b[8..8 + NONCE_LEN]);
    }

    #[test]
    fn deleting_a_chat_deletes_its_copy_and_its_items() {
        let path = temp("delete");
        let mut store = Store::open(&path, KEY).unwrap();
        store.upsert("a", "A", vec![msg("1", SYNTHETIC, 1)]);
        store.upsert("b", "B", vec![msg("2", "outra", 2)]);
        store.put_item(Item {
            id: "i1".into(),
            chat: "a".into(),
            kind: "promessa".into(),
            text: "x".into(),
            ts: 1,
        });
        store.put_item(Item {
            id: "i2".into(),
            chat: "b".into(),
            kind: "promessa".into(),
            text: "y".into(),
            ts: 2,
        });
        assert!(store.delete_chat("a"));
        assert!(!store.delete_chat("a"));
        store.save().unwrap();
        let again = Store::open(&path, KEY).unwrap();
        assert_eq!(again.chat_ids(), ["b"]);
        assert_eq!(again.items(None).len(), 1);
        assert_eq!(again.items(Some("b"))[0].id, "i2");
        assert!(!String::from_utf8_lossy(&std::fs::read(&path).unwrap()).contains("outra"));
    }

    #[test]
    fn duplicates_are_replaced_and_only_the_newest_are_kept() {
        let path = temp("cap");
        let mut store = Store::open(&path, KEY).unwrap();
        let many: Vec<StoredMessage> = (0..(MAX_PER_CHAT as i64 + 25))
            .map(|i| msg(&format!("M{i}"), "t", i))
            .collect();
        store.upsert("c", "", many);
        assert_eq!(store.chat("c").unwrap().messages.len(), MAX_PER_CHAT);
        assert_eq!(store.chat("c").unwrap().messages[0].id, "M25");
        assert_eq!(store.upsert("c", "", vec![msg("M30", "editada", 30)]), 0);
        assert_eq!(
            store
                .chat("c")
                .unwrap()
                .messages
                .iter()
                .find(|m| m.id == "M30")
                .unwrap()
                .text,
            "editada"
        );
        assert_eq!(store.cursor("c"), MAX_PER_CHAT as i64 + 24);
    }

    #[test]
    fn the_log_tag_hides_the_number() {
        let t = tag("5500000000001@s.whatsapp.net");
        assert_eq!(t.len(), 8);
        assert!(t.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_eq!(t, tag("5500000000001@s.whatsapp.net"));
        assert_ne!(t, tag("5500000000002@s.whatsapp.net"));
        assert!(!t.contains("5500"));
    }

    #[test]
    fn what_the_window_left_out_is_a_marker_that_survives_a_restart_and_goes_with_the_chat() {
        let path = temp("more");
        let chat = "5500000000001@s.whatsapp.net";
        let mut store = Store::open(&path, KEY).unwrap();
        store.upsert(chat, "Contato Teste", vec![msg("A", "oi", 1_000)]);
        store.note_more(
            chat,
            More {
                count: 12,
                unknown: false,
            },
        );
        store.note_more(
            chat,
            More {
                count: 3,
                unknown: false,
            },
        );
        store.note_more(chat, More::default());
        assert_eq!(
            store.chat(chat).unwrap().more,
            More {
                count: 15,
                unknown: false
            }
        );
        assert_eq!(
            store.chat(chat).unwrap().more.label(),
            "e mais 15 mensagens"
        );
        // Uma conversa sem cópia não ganha marcador.
        store.note_more(
            "5500000000002@s.whatsapp.net",
            More {
                count: 4,
                unknown: false,
            },
        );
        assert!(store.chat("5500000000002@s.whatsapp.net").is_none());
        store.save().unwrap();
        let mut again = Store::open(&path, KEY).unwrap();
        assert_eq!(again.chat(chat).unwrap().more.count, 15);
        // Sem número quando a ponte não deixou contar; o "sem número" não some ao somar.
        again.note_more(
            chat,
            More {
                count: 0,
                unknown: true,
            },
        );
        assert_eq!(again.chat(chat).unwrap().more.label(), "e mais mensagens");
        assert_eq!(
            More {
                count: 1,
                unknown: false
            }
            .label(),
            "e mais 1 mensagem"
        );
        assert_eq!(More::default().label(), "");
        // O marcador vai embora com a cópia da conversa.
        again.delete_chat(chat);
        assert!(again.chat(chat).is_none());
        // Arquivo da parte A (sem o campo) continua abrindo.
        let old: ChatCopy =
            serde_json::from_str(r#"{"name":"x","cursorMs":5,"messages":[]}"#).unwrap();
        assert!(old.more.is_none());
    }

    #[test]
    fn a_transcript_replaces_the_text_of_one_stored_message_only() {
        let path = temp("settext");
        let chat = "5500000000001@s.whatsapp.net";
        let mut store = Store::open(&path, KEY).unwrap();
        store.upsert(
            chat,
            "",
            vec![msg("A", "[áudio]", 1_000), msg("B", "outra", 2_000)],
        );
        assert!(store.has_message(chat, "A"));
        assert!(store.set_text(chat, "A", "[áudio] texto transcrito".into()));
        assert_eq!(
            store.chat(chat).unwrap().messages[0].text,
            "[áudio] texto transcrito"
        );
        assert_eq!(store.chat(chat).unwrap().messages[1].text, "outra");
        // Apagada a conversa durante a transcrição: nada a trocar.
        store.delete_chat(chat);
        assert!(!store.set_text(chat, "A", "x".into()));
        assert!(!store.has_message(chat, "A"));
    }

    #[test]
    fn the_key_is_32_bytes_of_hex() {
        assert_eq!(decode_key(&"ab".repeat(32)), Some([0xab; 32]));
        assert_eq!(decode_key("abc"), None);
        assert_eq!(decode_key(&"zz".repeat(32)), None);
    }

    #[test]
    fn dirty_snapshot_tracks_real_mutations_and_skips_no_ops() {
        let path = temp("dirty");
        let chat = "5500000000001@s.whatsapp.net";
        let mut store = Store::open(&path, KEY).unwrap();

        // Recém aberto: limpo.
        assert!(store.take_dirty_snapshot().is_none());

        // No-ops em conversa inexistente.
        store.note_more(chat, More::default());
        store.note_more(
            chat,
            More {
                count: 2,
                unknown: false,
            },
        );
        store.advance_cursor(chat, 500);
        assert!(!store.set_text(chat, "A", "x".into()));
        assert!(!store.delete_chat(chat));
        assert!(!store.remove_item("i1"));
        assert_eq!(store.retain_chats(|_| true), 0);
        assert!(store.take_dirty_snapshot().is_none());

        // Inserção de mensagem marca sujo; segundo take devolve None.
        assert_eq!(
            store.upsert(chat, "Contato Teste", vec![msg("A", SYNTHETIC, 1_000)]),
            1
        );
        let snap1 = store
            .take_dirty_snapshot()
            .expect("insert deve marcar dirty");
        assert!(store.take_dirty_snapshot().is_none());

        // Upsert idêntico não marca sujo.
        assert_eq!(
            store.upsert(chat, "Contato Teste", vec![msg("A", SYNTHETIC, 1_000)]),
            0
        );
        assert_eq!(store.upsert(chat, "", vec![]), 0);
        assert!(store.take_dirty_snapshot().is_none());

        // Edição de mensagem marca sujo.
        assert_eq!(store.upsert(chat, "", vec![msg("A", "editada", 1_000)]), 0);
        let snap2 = store.take_dirty_snapshot().expect("edit deve marcar dirty");
        assert!(store.take_dirty_snapshot().is_none());

        // AES-256-GCM round-trip e nonce novo a cada snapshot gravado.
        snap1.write().unwrap();
        let bytes1 = std::fs::read(&path).unwrap();
        assert!(!String::from_utf8_lossy(&bytes1).contains(SYNTHETIC));
        assert_eq!(
            Store::open(&path, KEY)
                .unwrap()
                .chat(chat)
                .unwrap()
                .messages[0]
                .text,
            SYNTHETIC
        );

        snap2.write().unwrap();
        let bytes2 = std::fs::read(&path).unwrap();
        assert_ne!(bytes1[8..8 + NONCE_LEN], bytes2[8..8 + NONCE_LEN]);
        assert_eq!(
            Store::open(&path, KEY)
                .unwrap()
                .chat(chat)
                .unwrap()
                .messages[0]
                .text,
            "editada"
        );

        // note_more: no-op vs mutação real.
        store.note_more(chat, More::default());
        assert!(store.take_dirty_snapshot().is_none());
        store.note_more(
            chat,
            More {
                count: 3,
                unknown: false,
            },
        );
        assert!(store.take_dirty_snapshot().is_some());
        store.note_more(
            chat,
            More {
                count: 0,
                unknown: true,
            },
        );
        assert!(store.take_dirty_snapshot().is_some());
        store.note_more(
            chat,
            More {
                count: 0,
                unknown: true,
            },
        );
        assert!(store.take_dirty_snapshot().is_none());

        // advance_cursor: no-op vs avanço real.
        store.advance_cursor(chat, 1_000);
        store.advance_cursor(chat, 500);
        assert!(store.take_dirty_snapshot().is_none());
        store.advance_cursor(chat, 2_000);
        assert!(store.take_dirty_snapshot().is_some());

        // set_text: mesmo texto não marca sujo; texto novo marca.
        assert!(store.set_text(chat, "A", "editada".into()));
        assert!(store.take_dirty_snapshot().is_none());
        assert!(store.set_text(chat, "A", "transcrita".into()));
        assert!(store.take_dirty_snapshot().is_some());

        // put_item e remove_item: no-op vs mutação real.
        let item = Item {
            id: "i1".into(),
            chat: chat.into(),
            kind: "promessa".into(),
            text: "x".into(),
            ts: 1,
        };
        store.put_item(item.clone());
        assert!(store.take_dirty_snapshot().is_some());
        store.put_item(item);
        assert!(store.take_dirty_snapshot().is_none());
        assert!(!store.remove_item("inexistente"));
        assert!(store.take_dirty_snapshot().is_none());
        assert!(store.remove_item("i1"));
        assert!(store.take_dirty_snapshot().is_some());

        // delete_chat: mutação real e depois no-op.
        assert!(store.delete_chat(chat));
        assert!(store.take_dirty_snapshot().is_some());
        assert!(!store.delete_chat(chat));
        assert!(store.take_dirty_snapshot().is_none());
    }
}
