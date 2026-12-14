// Pictures on the clipboard: reading a PNG's size without decoding it, turning a Windows bitmap (CF_DIB)
// into a PNG, and the small preview the list shows. Pure bytes in, bytes out.
//
// The PNG header check and the "take a bitmap whose alpha is all 0 as opaque" rule are ported from
// BrimDeck's src/BrimDeck/Native/ClipboardWatch.cs (Apache-2.0); rewritten in Rust, not copied.

use std::hash::{Hash, Hasher};

use base64::Engine;

/// The largest picture read, in pixels on one side and in all.
pub const MAX_SIDE: u32 = 8192;
pub const MAX_PIXELS: u64 = 16_777_216;
/// The preview's longest side.
pub const THUMB_SIDE: u32 = 96;

/// The width and height in a PNG's IHDR, when the bytes start like a PNG.
pub fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 33 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return None;
    }
    if u32::from_be_bytes(bytes[8..12].try_into().ok()?) != 13 || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let height = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    Some((width, height))
}

/// Whether a picture of this size may be kept.
pub fn size_ok(width: u32, height: u32) -> bool {
    width > 0
        && height > 0
        && width <= MAX_SIDE
        && height <= MAX_SIDE
        && u64::from(width) * u64::from(height) <= MAX_PIXELS
}

/// What tells one picture from another.
pub fn content_key(bytes: &[u8]) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

/// A Windows bitmap (CF_DIB: a BITMAPINFOHEADER and the pixels) as RGBA, every pixel opaque
/// (screenshots copied as a bitmap carry alpha 0, which would paste as transparent).
/// 24 and 32 bits, uncompressed (BI_RGB or BI_BITFIELDS with the usual BGRA masks) only.
pub fn dib_to_rgba(dib: &[u8]) -> Option<(Vec<u8>, u32, u32)> {
    if dib.len() < 40 {
        return None;
    }
    let header = u32::from_le_bytes(dib[0..4].try_into().ok()?) as usize;
    let width = i32::from_le_bytes(dib[4..8].try_into().ok()?);
    let height = i32::from_le_bytes(dib[8..12].try_into().ok()?);
    let bits = u16::from_le_bytes(dib[14..16].try_into().ok()?);
    let compression = u32::from_le_bytes(dib[16..20].try_into().ok()?);
    if header < 40
        || width <= 0
        || height == 0
        || !(bits == 24 || bits == 32)
        || !(compression == 0 || compression == 3)
    {
        return None;
    }
    let top_down = height < 0;
    let (w, h) = (width as u32, height.unsigned_abs());
    if !size_ok(w, h) {
        return None;
    }
    // BI_BITFIELDS with a 40-byte header keeps three masks right after it.
    let masks = if compression == 3 && header == 40 {
        12
    } else {
        0
    };
    let start = header + masks;
    let bytes_per_pixel = (bits / 8) as usize;
    let stride = (w as usize * bits as usize).div_ceil(32) * 4;
    let needed = start.checked_add(stride.checked_mul(h as usize)?)?;
    if dib.len() < needed {
        return None;
    }
    let mut rgba = vec![0u8; w as usize * h as usize * 4];
    for row in 0..h as usize {
        let src_row = if top_down { row } else { h as usize - 1 - row };
        let src = &dib[start + src_row * stride..start + src_row * stride + stride];
        let dst = &mut rgba[row * w as usize * 4..(row + 1) * w as usize * 4];
        for x in 0..w as usize {
            let p = &src[x * bytes_per_pixel..x * bytes_per_pixel + bytes_per_pixel];
            dst[x * 4] = p[2];
            dst[x * 4 + 1] = p[1];
            dst[x * 4 + 2] = p[0];
            dst[x * 4 + 3] = 255;
        }
    }
    Some((rgba, w, h))
}

/// RGBA pixels as a PNG file.
pub fn encode_png(rgba: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(rgba).ok()?;
    }
    Some(out)
}

/// A PNG decoded to 8-bit RGBA.
pub fn decode_png(bytes: &[u8]) -> Option<(Vec<u8>, u32, u32)> {
    let (w, h) = png_size(bytes)?;
    if !size_ok(w, h) {
        return None;
    }
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().ok()?;
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).ok()?;
    let data = &buf[..info.buffer_size()];
    let pixels = info.width as usize * info.height as usize;
    let mut rgba = Vec::with_capacity(pixels * 4);
    match info.color_type {
        png::ColorType::Rgba => rgba.extend_from_slice(data),
        png::ColorType::Rgb => data
            .as_chunks::<3>()
            .0
            .iter()
            .for_each(|p| rgba.extend_from_slice(&[p[0], p[1], p[2], 255])),
        png::ColorType::GrayscaleAlpha => data
            .as_chunks::<2>()
            .0
            .iter()
            .for_each(|p| rgba.extend_from_slice(&[p[0], p[0], p[0], p[1]])),
        png::ColorType::Grayscale => data
            .iter()
            .for_each(|g| rgba.extend_from_slice(&[*g, *g, *g, 255])),
        png::ColorType::Indexed => return None,
    }
    (rgba.len() == pixels * 4).then_some((rgba, info.width, info.height))
}

/// The picture shrunk (box average) so its longest side is at most `max`. Smaller pictures stay as they are.
pub fn shrink(rgba: &[u8], width: u32, height: u32, max: u32) -> (Vec<u8>, u32, u32) {
    let longest = width.max(height);
    if longest <= max || width == 0 || height == 0 {
        return (rgba.to_vec(), width, height);
    }
    let w2 = ((u64::from(width) * u64::from(max)) / u64::from(longest)).max(1) as u32;
    let h2 = ((u64::from(height) * u64::from(max)) / u64::from(longest)).max(1) as u32;
    let mut out = vec![0u8; w2 as usize * h2 as usize * 4];
    for y in 0..h2 {
        let y0 = (u64::from(y) * u64::from(height) / u64::from(h2)) as usize;
        let y1 = ((u64::from(y + 1) * u64::from(height) / u64::from(h2)) as usize)
            .max(y0 + 1)
            .min(height as usize);
        for x in 0..w2 {
            let x0 = (u64::from(x) * u64::from(width) / u64::from(w2)) as usize;
            let x1 = ((u64::from(x + 1) * u64::from(width) / u64::from(w2)) as usize)
                .max(x0 + 1)
                .min(width as usize);
            let mut sum = [0u32; 4];
            for yy in y0..y1 {
                for xx in x0..x1 {
                    let i = (yy * width as usize + xx) * 4;
                    for c in 0..4 {
                        sum[c] += u32::from(rgba[i + c]);
                    }
                }
            }
            let n = ((y1 - y0) * (x1 - x0)) as u32;
            let o = (y as usize * w2 as usize + x as usize) * 4;
            for c in 0..4 {
                out[o + c] = (sum[c] / n) as u8;
            }
        }
    }
    (out, w2, h2)
}

/// The list's preview of a PNG, as a `data:` address. None when the bytes are not a PNG this app reads.
pub fn thumbnail_data_url(png_bytes: &[u8]) -> Option<String> {
    let (rgba, w, h) = decode_png(png_bytes)?;
    let (small, w2, h2) = shrink(&rgba, w, h, THUMB_SIDE);
    let thumb = encode_png(&small, w2, h2)?;
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(thumb)
    ))
}

/// Encodes full-resolution PNG bytes as a `data:image/png;base64,...` URL on demand.
pub fn png_data_url(png_bytes: &[u8]) -> Option<String> {
    png_size(png_bytes)?;
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png_bytes)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(w: u32, h: u32, rgba: [u8; 4]) -> Vec<u8> {
        std::iter::repeat_n(rgba, (w * h) as usize)
            .flatten()
            .collect()
    }

    #[test]
    fn a_png_header_gives_its_size_and_other_bytes_give_none() {
        let png = encode_png(&solid(7, 3, [1, 2, 3, 255]), 7, 3).unwrap();
        assert_eq!(png_size(&png), Some((7, 3)));
        assert_eq!(png_size(b"not a png at all, not at all, not at all"), None);
        assert_eq!(png_size(&png[..20]), None);
    }

    #[test]
    fn size_limits() {
        assert!(size_ok(1920, 1080));
        assert!(!size_ok(0, 10));
        assert!(!size_ok(MAX_SIDE + 1, 10));
        assert!(!size_ok(8000, 8000));
    }

    #[test]
    fn a_png_round_trips_through_decode() {
        let rgba = solid(4, 2, [10, 20, 30, 255]);
        let png = encode_png(&rgba, 4, 2).unwrap();
        let (back, w, h) = decode_png(&png).unwrap();
        assert_eq!((w, h), (4, 2));
        assert_eq!(back, rgba);
    }

    #[test]
    fn shrinking_keeps_the_ratio_and_averages() {
        let (small, w, h) = shrink(&solid(400, 200, [100, 0, 0, 255]), 400, 200, 96);
        assert_eq!((w, h), (96, 48));
        assert!(small
            .as_chunks::<4>()
            .0
            .iter()
            .all(|p| p == &[100, 0, 0, 255]));
        let (same, w, h) = shrink(&solid(10, 10, [1, 1, 1, 255]), 10, 10, 96);
        assert_eq!((w, h, same.len()), (10, 10, 400));
    }

    #[test]
    fn the_preview_is_a_small_png_data_address() {
        let png = encode_png(&solid(300, 300, [0, 120, 0, 255]), 300, 300).unwrap();
        let url = thumbnail_data_url(&png).unwrap();
        assert!(url.starts_with("data:image/png;base64,"));
        let raw = base64::engine::general_purpose::STANDARD
            .decode(&url["data:image/png;base64,".len()..])
            .unwrap();
        assert_eq!(png_size(&raw), Some((96, 96)));
        assert_eq!(thumbnail_data_url(b"nope"), None);
    }

    fn dib(width: i32, height: i32, bits: u16, compression: u32, pixels: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&40u32.to_le_bytes());
        out.extend_from_slice(&width.to_le_bytes());
        out.extend_from_slice(&height.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&bits.to_le_bytes());
        out.extend_from_slice(&compression.to_le_bytes());
        out.extend_from_slice(&[0u8; 20]);
        if compression == 3 {
            out.extend_from_slice(&[0u8; 12]);
        }
        out.extend_from_slice(pixels);
        out
    }

    #[test]
    fn a_bottom_up_32_bit_bitmap_is_flipped_and_made_opaque() {
        // 1×2, bottom row first: blue (BGRA 255,0,0,0 = B) then red.
        let pixels = [
            255, 0, 0, 0, /* bottom: blue */ 0, 0, 255, 0, /* top: red */
        ];
        let (rgba, w, h) = dib_to_rgba(&dib(1, 2, 32, 0, &pixels)).unwrap();
        assert_eq!((w, h), (1, 2));
        assert_eq!(&rgba[0..4], [255, 0, 0, 255], "the top row is red");
        assert_eq!(&rgba[4..8], [0, 0, 255, 255], "the bottom row is blue");
    }

    #[test]
    fn a_24_bit_bitmap_pads_its_rows_to_four_bytes() {
        // 1×2, top-down, each row 3 bytes + 1 of padding.
        let pixels = [
            0, 255, 0, 9, /* green */ 255, 255, 255, 9, /* white */
        ];
        let (rgba, _, _) = dib_to_rgba(&dib(1, -2, 24, 0, &pixels)).unwrap();
        assert_eq!(&rgba[0..4], [0, 255, 0, 255]);
        assert_eq!(&rgba[4..8], [255, 255, 255, 255]);
    }

    #[test]
    fn bitfields_masks_are_skipped_and_odd_bitmaps_are_refused() {
        let ok = dib(1, 1, 32, 3, &[1, 2, 3, 0]);
        assert_eq!(dib_to_rgba(&ok).unwrap().0, [3, 2, 1, 255]);
        assert!(dib_to_rgba(&dib(1, 1, 16, 0, &[0; 4])).is_none());
        assert!(dib_to_rgba(&dib(1, 1, 32, 1, &[0; 4])).is_none());
        assert!(
            dib_to_rgba(&dib(2, 2, 32, 0, &[0; 4])).is_none(),
            "pixels cut short"
        );
        assert!(dib_to_rgba(b"short").is_none());
    }

    #[test]
    fn the_same_bytes_have_the_same_key() {
        assert_eq!(content_key(b"abc"), content_key(b"abc"));
        assert_ne!(content_key(b"abc"), content_key(b"abd"));
    }

    #[test]
    fn png_data_url_preserves_full_resolution_bytes() {
        let png = encode_png(&solid(300, 150, [20, 40, 60, 255]), 300, 150).unwrap();
        let url = png_data_url(&png).unwrap();
        assert!(url.starts_with("data:image/png;base64,"));
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(&url["data:image/png;base64,".len()..])
            .unwrap();
        assert_eq!(decoded, png);
        assert_eq!(png_size(&decoded), Some((300, 150)));
        assert_eq!(png_data_url(b"not-a-png"), None);
    }
}
