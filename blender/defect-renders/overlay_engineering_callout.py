"""Composite ONLY the razor-sharp engineering defect callout onto rendered 16:9 PNG frames.

No baked-in slide titles, subtitles, outer drawing borders, or footers — all titles and
subtext live directly in editable Google Slides textboxes!
"""

import argparse
import json
import math
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))
from defect_specs import SPECS_BY_SLUG  # noqa: E402

LANCZOS = getattr(getattr(Image, "Resampling", Image), "LANCZOS")

RED = (217, 45, 32, 255)
RED_FILL = (217, 45, 32, 32)
RED_BADGE = (217, 45, 32, 255)
INK = (24, 27, 32, 255)
INK_MUTED = (88, 96, 108, 255)
BORDER = (46, 52, 62, 215)
HAIRLINE = (155, 162, 172, 165)
CARD_BG = (252, 252, 253, 245)
WHITE = (255, 255, 255, 255)


def load_font(candidates, size):
    for p in candidates:
        if p and Path(p).exists():
            try:
                return ImageFont.truetype(str(p), size)
            except Exception:
                pass
    return ImageFont.load_default()


def smoothstep(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3.0 - 2.0 * t)


def window_alpha(frame, window):
    f_in, f_on, f_off, f_out = window
    if frame <= f_in or frame >= f_out:
        return 0.0
    if f_on <= frame <= f_off:
        return 1.0
    if frame < f_on:
        return smoothstep((frame - f_in) / max(1, f_on - f_in))
    return 1.0 - smoothstep((frame - f_off) / max(1, f_out - f_off))


def with_alpha(rgba, mult):
    return (rgba[0], rgba[1], rgba[2], int(round(rgba[3] * max(0.0, min(1.0, mult)))))


def draw_defect_callout(draw, W, H, s, defect, anchor_px, alpha, fonts, corner="br"):
    """Draw ONLY the razor-sharp red target reticle, CAD leader line, and GD&T defect callout."""
    if alpha <= 0.01:
        return

    m = int(20 * s)
    card_w = int(435 * s)
    pad_x = int(16 * s)
    pad_y = int(12 * s)
    bar_w = int(6 * s)
    badge_h = int(26 * s)
    head_h = int(31 * s)
    row_h = int(22 * s)
    card_h = pad_y + badge_h + int(8 * s) + head_h + int(8 * s) + len(defect["rows"]) * row_h + pad_y

    if corner == "tr":
        cx0 = W - m - card_w
        cy0 = m
    else:  # "br" bottom-right clear studio zone (keeps top-left 100% open for editable Slide title!)
        cx0 = W - m - card_w
        cy0 = H - m - card_h
    cx1 = cx0 + card_w
    cy1 = cy0 + card_h

    px = max(m + int(30 * s), min(W - m - int(30 * s), int(anchor_px[0])))
    py = max(m + int(30 * s), min(H - m - int(30 * s), int(anchor_px[1])))

    shelf_y = cy0 + int(card_h * 0.42)
    shelf_stub = int(32 * s)
    if corner == "br" and px >= cx0 - int(10 * s) and py < cy0:
        attach_x = max(cx0 + int(28 * s), min(cx1 - int(28 * s), px))
        attach_y = cy0
        elbow_y = max(py + int(24 * s), cy0 - int(28 * s))
        leader_pts = [(px, py), (attach_x, elbow_y), (attach_x, attach_y)]
    else:
        attach_x = cx0
        elbow_x = min(cx0 - int(24 * s), max(px + int(24 * s), cx0 - shelf_stub))
        leader_pts = [(px, py), (elbow_x, shelf_y), (attach_x, shelf_y)]

    # Crisp white halo + red CAD leader line
    draw.line(leader_pts, fill=(255, 255, 255, int(215 * alpha)), width=max(3, int(5.4 * s)), joint="curve")
    draw.line(leader_pts, fill=with_alpha(RED, alpha), width=max(2, int(2.6 * s)), joint="curve")

    # Precision target reticle
    r_outer = int(17 * s)
    r_inner = int(5.5 * s)
    ch = int(24 * s)
    draw.ellipse([px - r_outer, py - r_outer, px + r_outer, py + r_outer], fill=with_alpha(RED_FILL, alpha))
    draw.ellipse([px - r_outer, py - r_outer, px + r_outer, py + r_outer], outline=with_alpha(WHITE, 0.9 * alpha), width=int(3.6 * s))
    draw.ellipse([px - r_outer, py - r_outer, px + r_outer, py + r_outer], outline=with_alpha(RED, alpha), width=int(2.2 * s))
    draw.ellipse([px - r_inner, py - r_inner, px + r_inner, py + r_inner], fill=with_alpha(RED, alpha))
    for dx0, dy0, dx1, dy1 in (
        (-ch, 0, -r_outer - int(3 * s), 0),
        (r_outer + int(3 * s), 0, ch, 0),
        (0, -ch, 0, -r_outer - int(3 * s)),
        (0, r_outer + int(3 * s), 0, ch),
    ):
        draw.line([(px + dx0, py + dy0), (px + dx1, py + dy1)], fill=with_alpha(RED, alpha), width=int(1.8 * s))

    # Crisp engineering defect card
    sh = int(4 * s)
    draw.rectangle([cx0 + sh, cy0 + sh, cx1 + sh, cy1 + sh], fill=(20, 24, 30, int(30 * alpha)))
    draw.rectangle([cx0, cy0, cx1, cy1], fill=with_alpha(CARD_BG, alpha), outline=with_alpha(BORDER, alpha), width=max(1, int(1.5 * s)))
    draw.rectangle([cx0, cy0, cx0 + bar_w, cy1], fill=with_alpha(RED, alpha))

    ix = cx0 + bar_w + pad_x
    iy = cy0 + pad_y
    badge_w = card_w - bar_w - pad_x * 2
    draw.rectangle([ix, iy, ix + badge_w, iy + badge_h], fill=with_alpha(RED_BADGE, alpha))
    draw.text((ix + int(9 * s), iy + int(5 * s)), defect["badge"], font=fonts["badge"], fill=with_alpha(WHITE, alpha))

    hy = iy + badge_h + int(9 * s)
    draw.text((ix, hy), defect["heading"], font=fonts["heading"], fill=with_alpha(INK, alpha))

    dy_line = hy + head_h + int(2 * s)
    draw.line([(ix, dy_line), (cx1 - pad_x, dy_line)], fill=with_alpha(HAIRLINE, alpha), width=max(1, int(1.1 * s)))

    ry = dy_line + int(8 * s)
    val_x = ix + int(106 * s)
    for row in defect["rows"]:
        key, val = row[0], row[1]
        is_alert = len(row) > 2 and row[2]
        draw.text((ix, ry), f"{key:<8}:", font=fonts["mono_key"], fill=with_alpha(INK_MUTED, alpha))
        draw.text(
            (val_x, ry),
            val,
            font=fonts["mono_bold"] if is_alert else fonts["mono_val"],
            fill=with_alpha(RED if is_alert else INK, alpha),
        )
        ry += row_h


def process_component(slug, outdir, encode_mp4=True, encode_gif=False, gif_width=920):
    spec = SPECS_BY_SLUG[slug]
    tel = json.loads((outdir / "telemetry.json").read_text(encoding="utf-8"))
    raw_dir = outdir / "raw"
    comp_dir = outdir / "frames"
    comp_dir.mkdir(parents=True, exist_ok=True)

    W0, H0 = tel["res"]
    S = 2
    W, H = W0 * S, H0 * S
    scale = (H0 / 900.0) * S

    saira = outdir.parent / "Saira.ttf"
    dejavu_b = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")
    dejavu_mb = Path("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf")
    dejavu_mr = Path("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf")
    mac_sans = Path("/System/Library/Fonts/Supplemental/Arial Bold.ttf")
    mac_mono = Path("/System/Library/Fonts/Menlo.ttc")

    fonts = {
        "badge": load_font([dejavu_mb, dejavu_b, mac_mono], max(11, int(15.5 * scale))),
        "heading": load_font([saira, dejavu_b, mac_sans], max(15, int(24 * scale))),
        "mono_key": load_font([dejavu_mr, dejavu_mb, mac_mono], max(10, int(14.5 * scale))),
        "mono_val": load_font([dejavu_mr, dejavu_b, mac_mono], max(10, int(15 * scale))),
        "mono_bold": load_font([dejavu_mb, dejavu_b, mac_mono], max(10, int(15 * scale))),
    }

    frames = tel["frames"]
    n_frames = len(frames)
    smoothed_uv = []
    for idx, finfo in enumerate(frames):
        u, v = finfo["anchor_uv"]
        if n_frames > 12 and idx > 0 and finfo["phase_idx"] == frames[idx - 1]["phase_idx"]:
            pu, pv = smoothed_uv[-1]
            u = pu * 0.45 + u * 0.55
            v = pv * 0.45 + v * 0.55
        smoothed_uv.append((u, v))

    # Pick mid-window peak frame (fully expanded!) for poster
    peak_candidates = []
    for idx, finfo in enumerate(frames):
        frame_num = finfo["frame"]
        if "sequential_phases" in spec:
            ph = spec["sequential_phases"][finfo["phase_idx"]]
            a = window_alpha(frame_num, ph["defect_window"])
        else:
            a = window_alpha(frame_num, spec["defect_window"])
        if a >= 0.99:
            peak_candidates.append(idx)
    peak_idx = peak_candidates[len(peak_candidates) // 2] if peak_candidates else n_frames // 2

    for idx, finfo in enumerate(frames):
        raw_img = Image.open(raw_dir / finfo["file"]).convert("RGBA")
        overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        draw = ImageDraw.Draw(overlay)

        frame_num = finfo["frame"]
        if "sequential_phases" in spec:
            ph = spec["sequential_phases"][finfo["phase_idx"]]
            alpha = window_alpha(frame_num, ph["defect_window"])
            defect = ph["defect"]
            corner = ph.get("callout_corner", "br")
        else:
            alpha = window_alpha(frame_num, spec["defect_window"])
            defect = spec["defect"]
            corner = spec.get("callout_corner", "br")

        u, v = smoothed_uv[idx]
        anchor_px = (u * W, (1.0 - v) * H)
        draw_defect_callout(draw, W, H, scale, defect, anchor_px, alpha, fonts, corner=corner)

        down = overlay.resize((W0, H0), LANCZOS)
        composed = Image.alpha_composite(raw_img, down).convert("RGB")
        composed.save(comp_dir / finfo["file"], format="PNG", compress_level=3)

    # Save crisp full-expanded poster
    Image.open(comp_dir / frames[peak_idx]["file"]).save(outdir / f"{slug}-poster.png", format="PNG")

    # 3-panel contact sheet (Assembled | Mid-Explode | Fully Expanded Peak Defect)
    if n_frames <= 6:
        pick_indices = list(range(n_frames))
    elif "sequential_phases" in spec:
        pick_indices = [int(n_frames * 0.20), int(n_frames * 0.53), int(n_frames * 0.86)]
    else:
        pick_indices = [0, int(n_frames * 0.22), peak_idx]

    cols = min(3, len(pick_indices))
    rows = math.ceil(len(pick_indices) / cols)
    tw, th = 640, int(640 * H0 / W0)
    sheet = Image.new("RGB", (cols * tw, rows * th), (235, 235, 235))
    for i, pidx in enumerate(pick_indices):
        tile = Image.open(comp_dir / frames[pidx]["file"]).resize((tw, th), LANCZOS)
        sheet.paste(tile, ((i % cols) * tw, (i // cols) * th))
    sheet.save(outdir / f"{slug}-contact.jpg", format="JPEG", quality=92)

    if encode_mp4 and n_frames > 10:
        mp4_path = outdir / f"{slug}.mp4"
        subprocess.run(
            [
                "ffmpeg", "-nostdin", "-y",
                "-framerate", str(spec["fps"]),
                "-i", str(comp_dir / "frame_%04d.png"),
                "-c:v", "libx264", "-crf", "17", "-preset", "medium",
                "-pix_fmt", "yuv420p", "-movflags", "+faststart",
                str(mp4_path),
            ],
            stdin=subprocess.DEVNULL,
            check=True,
        )
        print(f"[{slug}] Encoded MP4 -> {mp4_path} ({mp4_path.stat().st_size // 1024} KB)", flush=True)

        if encode_gif:
            gif_path = outdir / f"{slug}.gif"
            subprocess.run(
                [
                    "ffmpeg", "-nostdin", "-y", "-i", str(mp4_path),
                    "-vf",
                    f"fps=12,scale={gif_width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=192:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3",
                    str(gif_path),
                ],
                stdin=subprocess.DEVNULL,
                check=True,
            )
            print(f"[{slug}] Encoded GIF -> {gif_path} ({gif_path.stat().st_size // 1024} KB)", flush=True)
    else:
        print(f"[{slug}] Composited {n_frames} preview frames -> {outdir}", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--slug", required=True)
    ap.add_argument("--outdir", type=Path, required=True)
    ap.add_argument("--no-mp4", action="store_true")
    ap.add_argument("--gif", action="store_true")
    ap.add_argument("--gif-width", type=int, default=920)
    args = ap.parse_args()
    process_component(args.slug, args.outdir, encode_mp4=not args.no_mp4, encode_gif=args.gif, gif_width=args.gif_width)


if __name__ == "__main__":
    main()
