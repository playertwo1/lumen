#!/usr/bin/env python3
"""
Prepara os assets de produção da Família Lumen V3 (MV3-1 e MV3-2).

- Lê as 19 pranchas originais 1254x1254 (4x4 = 16 quadros) em docs/media/personagens-v3/v3-ilustrada/.
- Nunca modifica os originais.
- Extrai cada célula com divisão inteira sem erro acumulado.
- Remove o fundo azul-marinho usando BFS flood-fill conectado às bordas da célula
  (NUNCA remoção global de pixels escuros), preservando olhos, pupilas, visores,
  penas escuras, bicos e brilhos desconectados (estrelas, bolhas, raios).
- Aplica descontaminação cromática e rampa de alfa suave nas bordas para eliminar
  halos azul-marinho sobre fundos pretos, brancos, cinza ou da ilha.
- Estabiliza os 16 quadros pela UNIÃO das bounding boxes do personagem (nunca
  centralizando quadro a quadro), preservando saltos, abertura de asas e balanços.
- Exporta atlas WebP RGBA 4x4 (192x192 por quadro -> 768x768) e manifest.json
  em windows/public/lumen/mascots-v3/.
- Gera pranchas de verificação visual (fora de windows/public/) quando --verify-dir
  é informado.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from collections import deque
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw

CHARACTERS: list[dict[str, Any]] = [
    {"id": "claude", "name": "Claude Code", "source": "claude-code.png", "kind": "agent", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "claude-desktop", "name": "Claude Desktop", "source": "claude-desktop.png", "kind": "agent", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "codex", "name": "Codex", "source": "codex.png", "kind": "agent", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "chatgpt", "name": "ChatGPT", "source": "chatgpt.png", "kind": "agent", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "antigravity", "name": "Antigravity", "source": "antigravity.png", "kind": "agent", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "gemini", "name": "Gemini CLI", "source": "gemini-cli.png", "kind": "agent", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "opencode", "name": "OpenCode", "source": "opencode.png", "kind": "agent", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "grok", "name": "Grok", "source": "grok.png", "kind": "agent", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "hermes", "name": "Hermes", "source": "hermes.png", "kind": "agent", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "youtube-music", "name": "YouTube Music", "source": "youtube-music.png", "kind": "integration", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "mail", "name": "E-mail", "source": "email.png", "kind": "integration", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "generic", "name": "Genérico", "source": "generico.png", "kind": "agent", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "whatsapp", "name": "WhatsApp", "source": "whatsapp.png", "kind": "integration", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "orca", "name": "Orca", "source": "orca.png", "kind": "agent", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": False},
    {"id": "caninde", "name": "Arara-canindé", "source": "caninde.png", "kind": "arara", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": True},
    {"id": "azul", "name": "Arara-azul", "source": "azul.png", "kind": "arara", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": True},
    {"id": "vermelha", "name": "Arara-vermelha", "source": "vermelha.png", "kind": "arara", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": True},
    {"id": "de_lear", "name": "Arara-de-lear", "source": "lear.png", "kind": "arara", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": True},
    {"id": "maracana", "name": "Maracanã", "source": "maracana.png", "kind": "arara", "idleFrame": 0, "defaultFrameMs": 80, "hasAudioFrames": True},
]

# Limiares conservadores ajustados para preservar halos/brilhos quentes,
# olhos escuros, penas azul-escuras (azul e de_lear) e remover o fundo azul-marinho.
BG_HARD_DIST = 26.0
BG_SHADOW_DIST = 34.0
ALPHA_RAMP_LOW = 18.0
ALPHA_RAMP_HIGH = 50.0


def estimate_bg_color(rgb: np.ndarray) -> np.ndarray:
    """Estima a cor do fundo usando o anel externo de 5 px da célula."""
    h, w, _ = rgb.shape
    ring = np.concatenate(
        [
            rgb[:5, :, :].reshape(-1, 3),
            rgb[-5:, :, :].reshape(-1, 3),
            rgb[:, :5, :].reshape(-1, 3),
            rgb[:, -5:, :].reshape(-1, 3),
        ],
        axis=0,
    )
    return np.median(ring, axis=0).astype(np.float32)


def key_cell_rgba(
    rgb_arr: np.ndarray,
    bg_override: np.ndarray | None = None,
    protect_dark_blue: bool = False,
) -> tuple[np.ndarray, np.ndarray, float]:
    """Remove fundo externo por flood-fill BFS + rampa suave + descontaminação."""
    h, w, _ = rgb_arr.shape
    rgb = rgb_arr.astype(np.float32)
    bg = estimate_bg_color(rgb) if bg_override is None else bg_override.astype(np.float32)

    diff = rgb - bg[None, None, :]
    dist = np.sqrt(np.sum(diff * diff, axis=2))

    # Sombra de chão / vinheta muito próxima da cor azul-marinho do fundo:
    # canal azul dominante sobre vermelho e verde, e baixa luminância absoluta.
    r = rgb[:, :, 0]
    g = rgb[:, :, 1]
    b = rgb[:, :, 2]
    luma = 0.299 * r + 0.587 * g + 0.114 * b
    bg_luma = float(0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2])
    # Flood-fill com limiar muito mais rigoroso em araras azuis para jamais comer penas.
    if protect_dark_blue:
        is_bg_like = dist <= 18.0
    else:
        is_bg_like = (dist <= BG_HARD_DIST) | (
            (dist <= BG_SHADOW_DIST)
            & (luma <= bg_luma + 14.0)
            & (b >= r + 14.0)
            & (b >= g + 10.0)
            & (r <= 36.0)
        )

    # Flood-fill BFS 4-conectado a partir de todas as bordas da célula.
    bg_mask = np.zeros((h, w), dtype=bool)
    q: deque[tuple[int, int]] = deque()
    for x in range(w):
        if is_bg_like[0, x]:
            bg_mask[0, x] = True
            q.append((0, x))
        if is_bg_like[h - 1, x] and not bg_mask[h - 1, x]:
            bg_mask[h - 1, x] = True
            q.append((h - 1, x))
    for y in range(1, h - 1):
        if is_bg_like[y, 0] and not bg_mask[y, 0]:
            bg_mask[y, 0] = True
            q.append((y, 0))
        if is_bg_like[y, w - 1] and not bg_mask[y, w - 1]:
            bg_mask[y, w - 1] = True
            q.append((y, w - 1))

    while q:
        cy, cx = q.popleft()
        if cy > 0 and not bg_mask[cy - 1, cx] and is_bg_like[cy - 1, cx]:
            bg_mask[cy - 1, cx] = True
            q.append((cy - 1, cx))
        if cy + 1 < h and not bg_mask[cy + 1, cx] and is_bg_like[cy + 1, cx]:
            bg_mask[cy + 1, cx] = True
            q.append((cy + 1, cx))
        if cx > 0 and not bg_mask[cy, cx - 1] and is_bg_like[cy, cx - 1]:
            bg_mask[cy, cx - 1] = True
            q.append((cy, cx - 1))
        if cx + 1 < w and not bg_mask[cy, cx + 1] and is_bg_like[cy, cx + 1]:
            bg_mask[cy, cx + 1] = True
            q.append((cy, cx + 1))

    # Construir canal alfa inicial: fundo conectado = 0, interior = 255.
    alpha = np.where(bg_mask, 0.0, 1.0).astype(np.float32)

    # Identificar faixa de borda de 2 px ao redor do fundo para anti-aliasing suave
    # e descontaminação de halo azul-marinho.
    dil = bg_mask.copy()
    for _ in range(2):
        nxt = dil.copy()
        nxt[1:, :] |= dil[:-1, :]
        nxt[:-1, :] |= dil[1:, :]
        nxt[:, 1:] |= dil[:, :-1]
        nxt[:, :-1] |= dil[:, 1:]
        dil = nxt
    edge_ring = dil & (~bg_mask)

    ramp = np.clip((dist - ALPHA_RAMP_LOW) / (ALPHA_RAMP_HIGH - ALPHA_RAMP_LOW), 0.0, 1.0)
    # Suavizar apenas pixels de borda que ainda carregam matiz próximo do fundo
    cool_edge = (b >= r + 4.0) & (dist < ALPHA_RAMP_HIGH + 16.0)
    soft_alpha = np.where(edge_ring & cool_edge, np.minimum(alpha, ramp), alpha)

    # Descontaminação cromática (un-premultiply do fundo azul-marinho) na faixa semitransparente
    out_rgb = rgb.copy()
    decontam = edge_ring & (soft_alpha > 0.05) & (soft_alpha < 0.99)
    if np.any(decontam):
        a = np.maximum(soft_alpha[decontam, None], 0.25)
        unmixed = (rgb[decontam] - (1.0 - a) * bg[None, :]) / a
        out_rgb[decontam] = np.clip(unmixed, 0.0, 255.0)

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[:, :, :3] = np.clip(np.round(out_rgb), 0, 255).astype(np.uint8)
    rgba[:, :, 3] = np.clip(np.round(soft_alpha * 255.0), 0, 255).astype(np.uint8)

    # Fração de pixels totalmente transparentes (métrica de qualidade)
    transparent_ratio = float(np.mean(bg_mask))
    return rgba, bg, transparent_ratio


def remove_detached_floor_shadows(rgba: np.ndarray, bg: np.ndarray) -> np.ndarray:
    """Remove pequenos fragmentos escuros azulados desconectados (restos de sombra de chão),
    preservando 100% do corpo principal e quaisquer brilhos/estrelas/raios claros."""
    alpha = rgba[:, :, 3] > 20
    h, w = alpha.shape
    rgb = rgba[:, :, :3].astype(np.float32)
    luma = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    diff = rgb - bg[None, None, :]
    dist = np.sqrt(np.sum(diff * diff, axis=2))

    visited = np.zeros((h, w), dtype=bool)
    out = rgba.copy()
    comps: list[tuple[list[tuple[int, int]], float, float, int]] = []
    for y in range(h):
        for x in range(w):
            if not alpha[y, x] or visited[y, x]:
                continue
            comp: list[tuple[int, int]] = []
            q: deque[tuple[int, int]] = deque([(y, x)])
            visited[y, x] = True
            max_l = 0.0
            mean_d = 0.0
            max_y = y
            while q:
                cy, cx = q.popleft()
                comp.append((cy, cx))
                if luma[cy, cx] > max_l:
                    max_l = float(luma[cy, cx])
                mean_d += float(dist[cy, cx])
                if cy > max_y:
                    max_y = cy
                for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                    if 0 <= ny < h and 0 <= nx < w and alpha[ny, nx] and not visited[ny, nx]:
                        visited[ny, nx] = True
                        q.append((ny, nx))
            comps.append((comp, max_l, mean_d / max(len(comp), 1), max_y))

    if not comps:
        return out
    largest = max(len(c[0]) for c in comps)
    for comp, max_l, mean_d, _max_y in comps:
        area = len(comp)
        if area == largest:
            continue
        # Remove somente ilhas minúsculas de ruído OU riscos finos muito escuros/azulados de sombra
        if area < 6 or (area < largest * 0.08 and max_l < 110.0 and mean_d < 78.0):
            for cy, cx in comp:
                out[cy, cx, 3] = 0
    return out


def compute_alpha_bbox(rgba: np.ndarray, thresh: int = 28) -> tuple[int, int, int, int] | None:
    ys, xs = np.where(rgba[:, :, 3] >= thresh)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def compute_frame_diff(a: np.ndarray, b: np.ndarray) -> float:
    fa = a.astype(np.float32)
    fb = b.astype(np.float32)
    return float(np.mean(np.abs(fa - fb)))


def process_character(
    spec: dict[str, Any],
    src_dir: Path,
    out_dir: Path,
    frame_size: int,
    quality: int,
) -> tuple[dict[str, Any], list[Image.Image]]:
    src_path = src_dir / spec["source"]
    sheet = Image.open(src_path).convert("RGB")
    sw, sh = sheet.size
    arr = np.array(sheet)

    # Fundo global da prancha (para consistência entre as 16 células)
    corner_bg = np.median(
        np.concatenate(
            [
                arr[:8, :8].reshape(-1, 3),
                arr[:8, -8:].reshape(-1, 3),
                arr[-8:, :8].reshape(-1, 3),
                arr[-8:, -8:].reshape(-1, 3),
            ],
            axis=0,
        ),
        axis=0,
    ).astype(np.float32)

    cells_rgba: list[np.ndarray] = []
    trans_ratios: list[float] = []
    bboxes: list[tuple[int, int, int, int]] = []

    for row in range(4):
        y0 = round(row * sh / 4)
        y1 = round((row + 1) * sh / 4)
        for col in range(4):
            x0 = round(col * sw / 4)
            x1 = round((col + 1) * sw / 4)
            cell_rgb = arr[y0:y1, x0:x1]
            protect = spec["id"] in ("azul", "de_lear", "orca", "hermes")
            cell_rgba, _, tr = key_cell_rgba(
                cell_rgb, bg_override=corner_bg, protect_dark_blue=protect
            )
            cell_rgba = remove_detached_floor_shadows(cell_rgba, corner_bg)
            bbox = compute_alpha_bbox(cell_rgba, thresh=24)
            cells_rgba.append(cell_rgba)
            trans_ratios.append(tr)
            if bbox is not None:
                bboxes.append(bbox)

    # Normalizar dimensões caso a divisão 1254/4 varie 1 px entre células (313 vs 314)
    ch = min(c.shape[0] for c in cells_rgba)
    cw = min(c.shape[1] for c in cells_rgba)
    # União das bounding boxes dos 16 quadros (preserva saltos, asas e balanços!)
    ux0 = max(0, min(b[0] for b in bboxes))
    uy0 = max(0, min(b[1] for b in bboxes))
    ux1 = min(cw, max(b[2] for b in bboxes))
    uy1 = min(ch, max(b[3] for b in bboxes))

    uw = max(1, ux1 - ux0)
    uh = max(1, uy1 - uy0)
    pad_frac = 0.04
    avail = frame_size * (1.0 - 2.0 * pad_frac)
    scale = min(avail / uw, avail / uh)
    tw = max(1, round(uw * scale))
    th = max(1, round(uh * scale))
    off_x = (frame_size - tw) // 2
    off_y = (frame_size - th) // 2

    atlas = Image.new("RGBA", (frame_size * 4, frame_size * 4), (0, 0, 0, 0))
    frames_out: list[Image.Image] = []
    frames_np: list[np.ndarray] = []

    for idx, cell_rgba in enumerate(cells_rgba):
        crop = cell_rgba[uy0:uy1, ux0:ux1]
        pil_crop = Image.fromarray(crop, mode="RGBA")
        resized = pil_crop.resize((tw, th), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (frame_size, frame_size), (0, 0, 0, 0))
        canvas.alpha_composite(resized, (off_x, off_y))
        frames_out.append(canvas)
        frames_np.append(np.array(canvas))

        row = idx // 4
        col = idx % 4
        atlas.alpha_composite(canvas, (col * frame_size, row * frame_size))

    out_name = f"{spec['id']}.webp"
    out_path = out_dir / out_name
    atlas.save(out_path, format="WEBP", quality=quality, method=6, alpha_quality=100)

    # Métricas de continuidade e loop (MV3-2)
    consec_diffs = [compute_frame_diff(frames_np[i], frames_np[(i + 1) % 16]) for i in range(16)]
    loop_seam_diff = consec_diffs[15]
    mean_step_diff = float(np.mean(consec_diffs[:15]))

    # SHA-256 do arquivo de produção
    sha = hashlib.sha256(out_path.read_bytes()).hexdigest()

    # Âncora centralizada na base visual útil para araras/personagens apoiados
    safe_bounds = {
        "x": round(off_x / frame_size, 4),
        "y": round(off_y / frame_size, 4),
        "w": round(tw / frame_size, 4),
        "h": round(th / frame_size, 4),
    }

    entry = {
        "id": spec["id"],
        "name": spec["name"],
        "kind": spec["kind"],
        "source": spec["source"],
        "atlas": out_name,
        "atlasWidth": frame_size * 4,
        "atlasHeight": frame_size * 4,
        "frameWidth": frame_size,
        "frameHeight": frame_size,
        "cols": 4,
        "rows": 4,
        "frameCount": 16,
        "defaultFrameMs": spec["defaultFrameMs"],
        "idleFrame": spec["idleFrame"],
        "reducedMotionFrame": spec["idleFrame"],
        "anchorX": 0.5,
        "anchorY": round((off_y + th) / frame_size, 4) if spec["kind"] == "arara" else 0.5,
        "safeBounds": safe_bounds,
        "hasAudioFrames": spec["hasAudioFrames"],
        "fileBytes": out_path.stat().st_size,
        "sha256": sha,
        "quality": {
            "bgColor": [int(round(c)) for c in corner_bg],
            "meanTransparentRatio": round(float(np.mean(trans_ratios)), 4),
            "minTransparentRatio": round(float(np.min(trans_ratios)), 4),
            "unionBoxPx": [ux0, uy0, ux1, uy1],
            "meanStepDiff": round(mean_step_diff, 3),
            "loopSeamDiff": round(loop_seam_diff, 3),
            "loopSeamRatio": round(loop_seam_diff / max(mean_step_diff, 0.001), 3),
        },
    }
    return entry, frames_out


def build_verify_sheet(entries: list[dict[str, Any]], first_frames: list[Image.Image], verify_dir: Path) -> None:
    """Cria prancha de inspeção visual sobre 4 fundos: branco, preto, cinza e ilha."""
    verify_dir.mkdir(parents=True, exist_ok=True)
    bgs = [
        ("branco", (255, 255, 255, 255)),
        ("preto", (0, 0, 0, 255)),
        ("cinza", (128, 132, 142, 255)),
        ("ilha", (20, 21, 31, 255)),
    ]
    thumb = 96
    cols = 5
    rows = math.ceil(len(first_frames) / cols)
    pad = 8
    header = 24
    cell_w = thumb + pad
    cell_h = thumb + pad

    for bg_name, rgba in bgs:
        sheet = Image.new("RGBA", (cols * cell_w + pad, rows * cell_h + pad + header), rgba)
        draw = ImageDraw.Draw(sheet)
        fg = (20, 20, 24, 255) if bg_name == "branco" else (240, 240, 248, 255)
        draw.text((pad, 6), f"MV3 V3 translucidez - fundo {bg_name}", fill=fg)
        for i, fr in enumerate(first_frames):
            r = i // cols
            c = i % cols
            t = fr.resize((thumb, thumb), Image.Resampling.LANCZOS)
            sheet.alpha_composite(t, (pad + c * cell_w, header + pad + r * cell_h))
        sheet.convert("RGB").save(verify_dir / f"verify-{bg_name}.png")

    # Prancha de tamanhos compactos (22, 28, 32, 48, 64 px) sobre fundo da ilha
    strip_w = 19 * 76 + 16
    strip_h = 22 + 28 + 32 + 48 + 64 + 60
    strip = Image.new("RGBA", (strip_w, strip_h), (20, 21, 31, 255))
    y = 10
    for sz in (22, 28, 32, 48, 64):
        x = 12
        for fr in first_frames:
            t = fr.resize((sz, sz), Image.Resampling.LANCZOS)
            strip.alpha_composite(t, (x + (64 - sz) // 2, y))
            x += 76
        y += sz + 10
    strip.convert("RGB").save(verify_dir / "verify-compact-sizes.png")


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepara atlas WebP V3 dos 19 personagens Lumen.")
    parser.add_argument("--src", type=Path, default=Path("../docs/media/personagens-v3/v3-ilustrada"))
    parser.add_argument("--out", type=Path, default=Path("public/lumen/mascots-v3"))
    parser.add_argument("--frame-size", type=int, default=192)
    parser.add_argument("--quality", type=int, default=90)
    parser.add_argument("--verify-dir", type=Path, default=None)
    parser.add_argument("--only", type=str, default=None, help="Reprocessa apenas IDs separados por virgula")
    args = parser.parse_args()

    src_dir = args.src.resolve()
    out_dir = args.out.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    only_ids = {s.strip() for s in args.only.split(",") if s.strip()} if args.only else None
    manifest_path = out_dir / "manifest.json"
    existing_chars: dict[str, Any] = {}
    if only_ids and manifest_path.exists():
        existing_chars = json.loads(manifest_path.read_text(encoding="utf-8")).get("characters", {})

    entries: list[dict[str, Any]] = []
    first_frames: list[Image.Image] = []
    total_bytes = 0

    for spec in CHARACTERS:
        if only_ids and spec["id"] not in only_ids:
            if spec["id"] in existing_chars:
                entries.append(existing_chars[spec["id"]])
                total_bytes += existing_chars[spec["id"]]["fileBytes"]
            continue
        entry, frames = process_character(spec, src_dir, out_dir, args.frame_size, args.quality)
        entries.append(entry)
        first_frames.append(frames[spec["idleFrame"]])
        total_bytes += entry["fileBytes"]
        q = entry["quality"]
        print(
            f"  OK {entry['id']:15s} {entry['fileBytes']/1024:6.1f} KB  "
            f"transp={q['meanTransparentRatio']:.2f}  "
            f"step={q['meanStepDiff']:.2f}  seam={q['loopSeamDiff']:.2f} ({q['loopSeamRatio']:.2f}x)"
        )

    manifest = {
        "version": 3,
        "format": "webp",
        "grid": {"cols": 4, "rows": 4, "frames": 16},
        "frameSize": args.frame_size,
        "quality": args.quality,
        "sourceCommit": "4ae1336b184ff041cea73f28a9263a6984d12f97",
        "totalCharacters": len(entries),
        "totalFrames": sum(e["frameCount"] for e in entries),
        "totalBytes": total_bytes,
        "characters": {e["id"]: e for e in entries},
    }
    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"\nTotal: {len(entries)} atlas, {manifest['totalFrames']} quadros, {total_bytes/1024/1024:.2f} MB")
    print(f"Manifesto: {manifest_path}")

    if args.verify_dir is not None:
        build_verify_sheet(entries, first_frames, args.verify_dir.resolve())
        print(f"Verificação visual salva em: {args.verify_dir.resolve()}")


if __name__ == "__main__":
    main()
