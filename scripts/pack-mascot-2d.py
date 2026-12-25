#!/usr/bin/env python3
"""Slice, matte, foot-align, and pack 2x2 mascot sprite sheets into a multi-frame .mascot.json bundle."""

from __future__ import annotations

import base64
import collections
import hashlib
import io
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from PIL import Image, ImageDraw, ImageFilter

CANVAS_SIZE = 256
FOOT_BASELINE_Y = 242
REF_CHAR_HEIGHT = 212  # target height of standing mascot inside 256x256 canvas


def normalize_canonical_json(value: Any) -> Any:
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, float):
        if value.is_integer():
            return int(value)
        return value
    if isinstance(value, dict):
        return {k: normalize_canonical_json(v) for k, v in value.items()}
    if isinstance(value, list):
        return [normalize_canonical_json(v) for v in value]
    return value


def remove_white_bg_clean(img: Image.Image) -> Image.Image:
    """Flood-fill remove exterior solid white background + decontaminate anti-aliased fringes."""
    rgba = img.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()

    def is_bg_candidate(r: int, g: int, b: int) -> bool:
        hi = max(r, g, b)
        lo = min(r, g, b)
        return lo >= 230 and (hi - lo) <= 24

    visited = bytearray(w * h)
    bg_mask = bytearray(w * h)
    q: collections.deque[Tuple[int, int]] = collections.deque()

    for x in range(w):
        for y in (0, h - 1):
            idx = y * w + x
            if not visited[idx]:
                r, g, b, _ = px[x, y]
                if is_bg_candidate(r, g, b):
                    visited[idx] = 1
                    bg_mask[idx] = 1
                    q.append((x, y))
    for y in range(h):
        for x in (0, w - 1):
            idx = y * w + x
            if not visited[idx]:
                r, g, b, _ = px[x, y]
                if is_bg_candidate(r, g, b):
                    visited[idx] = 1
                    bg_mask[idx] = 1
                    q.append((x, y))

    while q:
        cx, cy = q.popleft()
        for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                idx = ny * w + nx
                if not visited[idx]:
                    r, g, b, _ = px[nx, ny]
                    if is_bg_candidate(r, g, b):
                        visited[idx] = 1
                        bg_mask[idx] = 1
                        q.append((nx, ny))

    # Zero out confirmed exterior background pixels
    for y in range(h):
        row = y * w
        for x in range(w):
            if bg_mask[row + x]:
                px[x, y] = (0, 0, 0, 0)

    # Identify 2-ring boundary pixels adjacent to exterior background and feather/decontaminate white halo
    ring1 = bytearray(w * h)
    for y in range(h):
        row = y * w
        for x in range(w):
            idx = row + x
            if bg_mask[idx]:
                continue
            near_bg = False
            for nx, ny in (
                (x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1),
                (x - 1, y - 1), (x + 1, y - 1), (x - 1, y + 1), (x + 1, y + 1),
            ):
                if 0 <= nx < w and 0 <= ny < h and bg_mask[ny * w + nx]:
                    near_bg = True
                    break
            if near_bg:
                ring1[idx] = 1

    ring2 = bytearray(w * h)
    for y in range(h):
        row = y * w
        for x in range(w):
            idx = row + x
            if bg_mask[idx] or ring1[idx]:
                continue
            for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if 0 <= nx < w and 0 <= ny < h and ring1[ny * w + nx]:
                    ring2[idx] = 1
                    break

    for ring_level, mask in ((1, ring1), (2, ring2)):
        for y in range(h):
            row = y * w
            for x in range(w):
                idx = row + x
                if not mask[idx]:
                    continue
                r, g, b, _ = px[x, y]
                lo = min(r, g, b)
                hi = max(r, g, b)
                chroma = hi - lo
                # Estimate whiteness contamination (white background has lo=255, chroma=0)
                if lo >= 200 and chroma <= 65:
                    # Stronger alpha drop on outer ring
                    white_dist = (255 - lo) + chroma * 0.85
                    max_dist = 82.0 if ring_level == 1 else 48.0
                    alpha_f = max(0.0, min(1.0, white_dist / max_dist))
                    if alpha_f < 0.08:
                        px[x, y] = (0, 0, 0, 0)
                    else:
                        # Un-premultiply white halo: C = alpha * F + (1 - alpha) * 255
                        inv = 1.0 - alpha_f
                        nr = max(0, min(255, int(round((r - 255.0 * inv) / alpha_f))))
                        ng = max(0, min(255, int(round((g - 255.0 * inv) / alpha_f))))
                        nb = max(0, min(255, int(round((b - 255.0 * inv) / alpha_f))))
                        px[x, y] = (nr, ng, nb, int(round(alpha_f * 255)))
                elif ring_level == 1 and lo >= 180 and chroma <= 90:
                    # Subtle edge smoothing
                    px[x, y] = (r, g, b, 228)

    # Remove tiny isolated stray dust specks (1-4 px) outside main body
    return rgba


def split_2x2(path: str) -> List[Image.Image]:
    img = Image.open(path).convert("RGB")
    w, h = img.size
    hw, hh = w // 2, h // 2
    # Inset slightly by 4px to avoid any edge compression seam
    pad = 4
    return [
        img.crop((pad, pad, hw - pad, hh - pad)),
        img.crop((hw + pad, pad, w - pad, hh - pad)),
        img.crop((pad, hh + pad, hw - pad, h - pad)),
        img.crop((hw + pad, hh + pad, w - pad, h - pad)),
    ]


def alpha_bbox(img: Image.Image, threshold: int = 24) -> Tuple[int, int, int, int]:
    alpha = img.getchannel("A")
    mask = alpha.point(lambda a: 255 if a >= threshold else 0)
    bbox = mask.getbbox()
    if bbox is None:
        return (0, 0, img.width, img.height)
    return bbox


def place_aligned(
    img: Image.Image,
    scale: float,
    foot_y: int = FOOT_BASELINE_Y,
    canvas_size: int = CANVAS_SIZE,
) -> Image.Image:
    x0, y0, x1, y1 = alpha_bbox(img)
    cropped = img.crop((x0, y0, x1, y1))
    nw = max(1, int(round(cropped.width * scale)))
    nh = max(1, int(round(cropped.height * scale)))
    # Clamp width/height if a pose stretches unusually wide (e.g. wide airplane arms)
    max_dim = canvas_size - 14
    if nw > max_dim or nh > max_dim:
        shrink = min(max_dim / nw, max_dim / nh)
        nw = max(1, int(round(nw * shrink)))
        nh = max(1, int(round(nh * shrink)))
    resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)

    canvas = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    px = (canvas_size - nw) // 2
    py = min(canvas_size - nh - 2, max(4, foot_y - nh))
    canvas.alpha_composite(resized, (px, py))
    return canvas


def to_webp_data_url(img: Image.Image, quality: int = 86) -> str:
    buf = io.BytesIO()
    img.save(buf, format="WEBP", quality=quality, method=6)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/webp;base64,{b64}"


def build_contact_sheet(
    rows: List[Tuple[str, List[Image.Image]]],
    out_path: str,
) -> None:
    cell = 160
    pad = 12
    label_w = 136
    max_cols = max(len(frames) for _, frames in rows)
    total_w = label_w + max_cols * (cell + pad) + pad
    total_h = len(rows) * (cell + pad) + pad
    sheet = Image.new("RGBA", (total_w, total_h), (24, 28, 38, 255))
    draw = ImageDraw.Draw(sheet)

    for r_idx, (label, frames) in enumerate(rows):
        y = pad + r_idx * (cell + pad)
        draw.text((16, y + cell // 2 - 8), label, fill=(235, 240, 248, 255))
        for c_idx, frame in enumerate(frames):
            x = label_w + c_idx * (cell + pad)
            # Dark card + subtle baseline guide so alignment & zero-halo are immediately visible
            draw.rounded_rectangle((x, y, x + cell, y + cell), radius=12, fill=(36, 42, 56, 255), outline=(66, 76, 98, 255))
            base_line = y + int(FOOT_BASELINE_Y / CANVAS_SIZE * cell)
            draw.line((x + 12, base_line, x + cell - 12, base_line), fill=(90, 108, 140, 120), width=1)
            thumb = frame.resize((cell, cell), Image.Resampling.LANCZOS)
            sheet.alpha_composite(thumb, (x, y))

    sheet.convert("RGB").save(out_path, format="PNG")


def build_demo_gif(
    clips: List[Tuple[str, List[Image.Image]]],
    out_path: str,
) -> None:
    cell = 200
    pad = 16
    w = len(clips) * (cell + pad) + pad
    h = cell + pad * 2 + 24
    max_frames = 12
    gif_frames: List[Image.Image] = []
    for tick in range(max_frames):
        canvas = Image.new("RGBA", (w, h), (26, 31, 43, 255))
        draw = ImageDraw.Draw(canvas)
        for i, (label, frames) in enumerate(clips):
            x = pad + i * (cell + pad)
            y = pad
            draw.rounded_rectangle((x, y, x + cell, y + cell), radius=14, fill=(39, 46, 62, 255), outline=(72, 84, 108, 255))
            f = frames[tick % len(frames)].resize((cell, cell), Image.Resampling.LANCZOS)
            canvas.alpha_composite(f, (x, y))
            draw.text((x + 10, y + cell + 6), label, fill=(230, 236, 245, 255))
        gif_frames.append(canvas.convert("RGB"))
    gif_frames[0].save(
        out_path,
        save_all=True,
        append_images=gif_frames[1:],
        duration=125,
        loop=0,
    )


def main() -> None:
    brain = Path("/Users/gd/.gemini/antigravity-cli/brain/0cf53300-dfda-4e91-9ef3-2e3aecf83f3b")
    sheets = {
        "stand": brain / "tangerine_idle_spritesheet_2x2_1798170209026.jpg",
        "run": brain / "running_sprite_sheet_v3_1798170274109.jpg",
        "dribble": brain / "dribble_sprite_sheet_v3_1798170290688.jpg",
        "dance": brain / "dance_sprite_sheet_2x2_1798170210552.jpg",
        "toss_balance": brain / "toss_balance_spritesheet_v2_1798170229496.jpg",
        "reactions": brain / "tangerine_mascot_reactions_2x2_1798170227147.jpg",
    }

    matted: Dict[str, List[Image.Image]] = {}
    for key, p in sheets.items():
        cells = split_2x2(str(p))
        matted[key] = [remove_white_bg_clean(c) for c in cells]
        print(f"Matted {key}: 4 frames")

    # Compute reference height from stand[0] (clean front standing pose)
    _, sy0, _, sy1 = alpha_bbox(matted["stand"][0])
    ref_raw_h = max(1, sy1 - sy0)
    base_scale = REF_CHAR_HEIGHT / ref_raw_h

    # Per-sheet scale normalization so every action matches stand[0] visual head/body proportion
    def sheet_scale(sample_img: Image.Image, target_ratio: float = 1.0) -> float:
        _, y0, _, y1 = alpha_bbox(sample_img)
        raw_h = max(1, y1 - y0)
        return (REF_CHAR_HEIGHT * target_ratio) / raw_h

    s_stand = base_scale
    s_run = sheet_scale(matted["run"][3], 0.98)
    s_dribble = sheet_scale(matted["dribble"][0], 0.99)
    s_dance = sheet_scale(matted["dance"][1], 1.02)
    s_toss = sheet_scale(matted["toss_balance"][2], 1.00)
    s_react = sheet_scale(matted["reactions"][0], 1.00)

    stand_frames = [
        place_aligned(matted["stand"][0], s_stand, FOOT_BASELINE_Y),
        place_aligned(matted["stand"][1], s_stand, FOOT_BASELINE_Y),
        place_aligned(matted["stand"][2], s_stand, FOOT_BASELINE_Y),
        place_aligned(matted["stand"][3], s_stand, FOOT_BASELINE_Y),
    ]
    # Run cycle: stride -> mid-air hop (lifted 10px!) -> landing push-off -> mid-air hop
    run_f0 = place_aligned(matted["run"][0], s_run, FOOT_BASELINE_Y - 4)
    run_f1 = place_aligned(matted["run"][1], s_run, FOOT_BASELINE_Y - 12)
    run_f3 = place_aligned(matted["run"][3], s_run, FOOT_BASELINE_Y)
    run_frames = [run_f0, run_f1, run_f3, run_f1]

    dribble_frames = [
        place_aligned(matted["dribble"][0], s_dribble, FOOT_BASELINE_Y),
        place_aligned(matted["dribble"][1], s_dribble, FOOT_BASELINE_Y),
        place_aligned(matted["dribble"][2], s_dribble, FOOT_BASELINE_Y),
        place_aligned(matted["dribble"][3], s_dribble, FOOT_BASELINE_Y),
    ]
    dance_frames = [
        place_aligned(matted["dance"][0], s_dance, FOOT_BASELINE_Y),
        place_aligned(matted["dance"][1], s_dance, FOOT_BASELINE_Y - 10),
        place_aligned(matted["dance"][2], s_dance, FOOT_BASELINE_Y),
        place_aligned(matted["dance"][3], s_dance, FOOT_BASELINE_Y - 4),
    ]
    toss_crouch = place_aligned(matted["toss_balance"][0], s_toss, FOOT_BASELINE_Y)
    toss_launch = place_aligned(matted["toss_balance"][1], s_toss, FOOT_BASELINE_Y - 8)
    hb_left = place_aligned(matted["toss_balance"][2], s_toss, FOOT_BASELINE_Y)
    hb_right = place_aligned(matted["toss_balance"][3], s_toss, FOOT_BASELINE_Y)

    giggle_1 = place_aligned(matted["reactions"][0], s_react, FOOT_BASELINE_Y)
    giggle_2 = place_aligned(matted["reactions"][1], s_react, FOOT_BASELINE_Y - 4)
    sleepy_1 = place_aligned(matted["reactions"][2], s_react, FOOT_BASELINE_Y)
    peek_1 = place_aligned(matted["reactions"][3], s_react, FOOT_BASELINE_Y)

    # Save visual verification artifacts
    preview_png = str(brain / "mascot_2d_v3_sheet_preview.png")
    demo_gif = str(brain / "mascot_2d_v3_demo.gif")
    build_contact_sheet(
        [
            ("stand_idle (4)", stand_frames),
            ("chase_run (4)", [run_f0, run_f1, run_f3]),
            ("dribble (4)", dribble_frames),
            ("dance (4)", dance_frames),
            ("toss + balance", [toss_crouch, toss_launch, hb_left, hb_right]),
            ("giggle/sleep/peek", [giggle_1, giggle_2, sleepy_1, peek_1]),
        ],
        preview_png,
    )
    build_demo_gif(
        [
            ("stand_idle", [stand_frames[0], stand_frames[0], stand_frames[1], stand_frames[2], stand_frames[0], stand_frames[3]]),
            ("chase_run", run_frames),
            ("dribble", dribble_frames),
            ("dance", dance_frames),
        ],
        demo_gif,
    )
    print(f"Saved preview sheet: {preview_png}")
    print(f"Saved animated GIF:  {demo_gif}")

    # Encode WebP data URLs
    w_stand = [to_webp_data_url(f) for f in stand_frames]
    w_run = [to_webp_data_url(run_f0), to_webp_data_url(run_f1), to_webp_data_url(run_f3)]
    w_dribble = [to_webp_data_url(f) for f in dribble_frames]
    w_dance = [to_webp_data_url(f) for f in dance_frames]
    w_toss_crouch = to_webp_data_url(toss_crouch)
    w_toss_launch = to_webp_data_url(toss_launch)
    w_hb_left = to_webp_data_url(hb_left)
    w_hb_right = to_webp_data_url(hb_right)
    w_giggle_1 = to_webp_data_url(giggle_1)
    w_giggle_2 = to_webp_data_url(giggle_2)
    w_sleepy_1 = to_webp_data_url(sleepy_1)
    w_peek_1 = to_webp_data_url(peek_1)

    # Backward-compatible single-frame assets + new multi-frame animations dictionary
    assets = {
        "stand_idle": w_stand[0],
        "stand_blink": w_stand[2],
        "hold_idle": w_stand[0],
        "hold_happy": w_giggle_2,
        "cradle_up": w_toss_launch,
        "head_balance": w_hb_left,
        "sleepy": w_sleepy_1,
        "peek_edge": w_peek_1,
        "dribble": w_dribble[1],
        "dance": w_dance[0],
        "chase_run": w_run[0],
    }

    animations = {
        "stand_idle": {
            "fps": 3.5,
            "loop": True,
            "frames": [w_stand[0], w_stand[0], w_stand[1], w_stand[0], w_stand[2], w_stand[0], w_stand[3], w_stand[0]],
        },
        "chase_run": {
            "fps": 9,
            "loop": True,
            "frames": [w_run[0], w_run[1], w_run[2], w_run[1]],
        },
        "dribble": {
            "fps": 9.6,
            "loop": True,
            "frames": [w_dribble[0], w_dribble[1], w_dribble[2], w_dribble[3]],
        },
        "dance": {
            "fps": 6.5,
            "loop": True,
            "frames": [w_dance[0], w_dance[1], w_dance[2], w_dance[3]],
        },
        "toss": {
            "fps": 6,
            "loop": False,
            "frames": [w_toss_crouch, w_toss_launch, w_toss_launch, w_giggle_2],
        },
        "head_balance": {
            "fps": 3.5,
            "loop": True,
            "frames": [w_hb_left, w_hb_right],
        },
        "poke_giggle": {
            "fps": 6.5,
            "loop": True,
            "frames": [w_giggle_1, w_giggle_2],
        },
        "sleepy": {
            "fps": 2.2,
            "loop": True,
            "frames": [w_sleepy_1, w_stand[2]],
        },
        "peek_edge": {
            "fps": 2.5,
            "loop": True,
            "frames": [w_peek_1, w_peek_1, w_stand[2]],
        },
    }

    layout = {
        "offsetX": 0,
        "offsetY": 0,
        "mascotWidthRatio": 1,
        "anchors": {
            "stand_idle": {"cubeOffsetY": -0.36},
            "hold_idle": {"cubeOffsetY": -0.36},
            "peek_hover": {"cubeOffsetY": -0.34},
            "toss": {"cubeOffsetY": -0.44},
            "head_balance": {"cubeOffsetY": -0.22},
            "dribble": {"cubeOffsetY": -0.36},
            "dance": {"cubeOffsetY": -0.38},
            "poke_giggle": {"cubeOffsetY": -0.36},
            "sleepy": {"cubeOffsetY": -0.38},
        },
    }

    pack_id = "orange-buddy-v1"
    name = "可爱噜噜小助手"
    version = "3.0.0"
    min_client_version = "0.31.3-mascot.3"
    default_scale = 1.0

    canonical = normalize_canonical_json({
        "packId": pack_id,
        "version": version,
        "defaultScale": default_scale,
        "layout": layout,
        "assets": assets,
        "animations": animations,
    })
    digest_bytes = json.dumps(canonical, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")
    sha256 = hashlib.sha256(digest_bytes).hexdigest()

    pack = {
        "packId": pack_id,
        "name": name,
        "description": "多帧 2D 序列动画版可爱噜噜小助手（支持自然垂手待机眨眼、3/4 侧身迈腿追击、弯腰拍篮球、欢快跳舞、蓄力抛接、顶头平衡与害羞大笑）",
        "version": version,
        "minClientVersion": min_client_version,
        "defaultScale": default_scale,
        "assets": assets,
        "animations": animations,
        "layout": layout,
        "sha256": sha256,
    }

    out_dir = Path("/Users/gd/Git/t-cube/build/mascot-packs/orange-buddy-v1")
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "orange-buddy-v1-v3.mascot.json"
    out_json = json.dumps(pack, ensure_ascii=False, separators=(",", ":"))
    out_file.write_text(out_json, encoding="utf-8")
    print(f"Wrote pack: {out_file} ({len(out_json):,} bytes / {len(out_json)/1024:.1f} KiB, sha256={sha256})")


if __name__ == "__main__":
    main()
