// Reads GOWA's published zip via the `zip` crate: central directory listing and strict bounded
// extraction for stored and deflated entries (no encryption). The zip's SHA-256 has already been
// checked against GOWA's own when this runs; the reader is still strict, because it faces a
// downloaded file.

use std::io::{Cursor, Read};
use zip::{CompressionMethod, ZipArchive};

/// No binary Coucou unpacks is bigger than this (GOWA's are about 40 MB).
pub const MAX_ENTRY: usize = 200 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    index: usize,
    size: u64,
}

/// The entries of the central directory, in order.
pub fn entries(zip: &[u8]) -> Option<Vec<Entry>> {
    let mut archive = ZipArchive::new(Cursor::new(zip)).ok()?;
    let mut out = Vec::with_capacity(archive.len());
    for index in 0..archive.len() {
        let file = archive.by_index_raw(index).ok()?;
        if file.encrypted() {
            return None;
        }
        out.push(Entry {
            name: file.name().to_string(),
            index,
            size: file.size(),
        });
    }
    Some(out)
}

/// The bytes of one entry, inflated; None when it is damaged, too big, or not stored/deflated.
pub fn read(zip: &[u8], entry: &Entry) -> Option<Vec<u8>> {
    if entry.size > MAX_ENTRY as u64 {
        return None;
    }
    let mut archive = ZipArchive::new(Cursor::new(zip)).ok()?;
    let file = archive.by_index(entry.index).ok()?;
    if file.encrypted()
        || !matches!(
            file.compression(),
            CompressionMethod::Stored | CompressionMethod::Deflated
        )
        || file.size() != entry.size
        || file.size() > MAX_ENTRY as u64
    {
        return None;
    }
    let mut data = Vec::with_capacity(usize::try_from(entry.size).ok()?);
    file.take(entry.size + 1).read_to_end(&mut data).ok()?;
    (data.len() as u64 == entry.size).then_some(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    /// A zip as `zip` makes it: stored and deflated entries.
    fn build(files: &[(&str, &[u8], bool)]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut cursor);
            for (name, data, deflate) in files {
                let method = if *deflate {
                    CompressionMethod::Deflated
                } else {
                    CompressionMethod::Stored
                };
                writer
                    .start_file(
                        *name,
                        SimpleFileOptions::default().compression_method(method),
                    )
                    .unwrap();
                writer.write_all(data).unwrap();
            }
            writer.finish().unwrap();
        }
        cursor.into_inner()
    }

    #[test]
    fn reads_stored_and_deflated_entries() {
        let binary: Vec<u8> = (0..50_000u32).map(|i| (i % 251) as u8).collect();
        let zip = build(&[
            ("README.md", b"hello", false),
            ("linux-amd64", &binary, true),
        ]);
        let list = entries(&zip).unwrap();
        assert_eq!(
            list.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(),
            ["README.md", "linux-amd64"]
        );
        assert_eq!(read(&zip, &list[0]).unwrap(), b"hello");
        assert_eq!(read(&zip, &list[1]).unwrap(), binary);
    }

    #[test]
    fn refuses_what_is_not_a_clean_zip() {
        assert_eq!(entries(b""), None);
        assert_eq!(entries(b"not a zip at all, just text"), None);
        let zip = build(&[("a", b"abcdef", true)]);
        let list = entries(&zip).unwrap();
        // Cut short.
        assert_eq!(entries(&zip[..zip.len() - 5]), None);
        // A size that lies.
        let mut lying = list[0].clone();
        lying.size = 3;
        assert_eq!(read(&zip, &lying), None);
        lying.size = (MAX_ENTRY + 1) as u64;
        assert_eq!(read(&zip, &lying), None);
        // A damaged body.
        let mut broken = zip.clone();
        let start = 30 + 1;
        for b in &mut broken[start..start + 4] {
            *b ^= 0xFF;
        }
        assert_eq!(read(&broken, &list[0]), None);
        // An unknown compression method (patch local + central directory method bytes to 12 = BZip2).
        let mut other = zip.clone();
        other[8] = 12;
        other[9] = 0;
        let cd = other
            .windows(4)
            .position(|w| w == 0x0201_4b50u32.to_le_bytes())
            .unwrap();
        other[cd + 10] = 12;
        other[cd + 11] = 0;
        assert_eq!(read(&other, &list[0]), None);
    }
}
