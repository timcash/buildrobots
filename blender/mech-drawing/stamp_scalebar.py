"""Stamp a razor-sharp, mathematically calibrated lower-left engineering scale bar
onto rendered mechanical-drawing PNGs using render-meta.json.

Reads scaleBarPx, scaleBarM, minorGridM, majorGridM, and label from render-meta.json
so 100% of the scale bar matches the exact orthographic camera scale of the 3D scene.
"""

import json
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont


def load_mono_font(size: int):
    for candidate in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf",
        "/System/Library/Fonts/Menlo.ttc",
    ):
        if Path(candidate).is_file():
            try:
                return ImageFont.truetype(candidate, size)
            except Exception:
                pass
    return ImageFont.load_default()


def format_mm(meters: float) -> str:
    return f"{round(meters * 1000)} mm"


def stamp_dir(out_dir: Path):
    meta = json.loads((out_dir / "render-meta.json").read_text())
    bar_px = int(meta["scaleBarPx"])
    bar_m = float(meta["scaleBarM"])
    minor_m = float(meta["minorGridM"])
    major_m = float(meta["majorGridM"])
    label = (meta.get("label") or "").strip().upper()

    font_lbl = load_mono_font(13)
    font_cap = load_mono_font(12)

    ink = (20, 20, 22, 255)
    muted = (84, 90, 98, 255)
    white = (255, 255, 255, 238)
    border = (20, 20, 22, 255)

    caption = f"GRID {format_mm(minor_m)} / {format_mm(major_m)}"
    if label:
        caption = f"{label}  |  {caption}"

    for png_path in sorted(out_dir.glob("frame_*.png")):
        im = Image.open(png_path).convert("RGBA")
        w, h = im.size
        overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        d = ImageDraw.Draw(overlay)

        margin_x = int(w * 0.032)
        margin_y = int(h * 0.042)
        bar_h = 10
        bx0 = margin_x
        by1 = h - margin_y
        by0 = by1 - bar_h

        # Measure caption width so white backing card frames both caption & bar cleanly
        cap_bbox = d.textbbox((0, 0), caption, font=font_cap)
        cap_w = cap_bbox[2] - cap_bbox[0]
        box_w = max(bar_px, cap_w) + 24
        box_h = bar_h + 52

        d.rectangle([bx0 - 12, by1 - box_h + 8, bx0 - 12 + box_w, by1 + 10], fill=white, outline=(210, 214, 220, 255), width=1)

        # Caption line at top of card
        d.text((bx0, by0 - 38), caption, fill=muted, font=font_cap)

        # Tick marks and numeric labels (0, half, full)
        ticks = [
            (0.0, "0", "la"),
            (0.5, str(round(bar_m * 500)), "ma"),
            (1.0, format_mm(bar_m), "ra"),
        ]
        for frac, txt, anchor in ticks:
            tx = bx0 + int(round(frac * bar_px))
            d.line([(tx, by0 - 5), (tx, by0)], fill=ink, width=2)
            d.text((tx, by0 - 20), txt, fill=ink, font=font_lbl, anchor=anchor)

        # 4 alternating black/white subdivisions inside crisp black border
        segs = 4
        for s in range(segs):
            sx0 = bx0 + int(round(s * bar_px / segs))
            sx1 = bx0 + int(round((s + 1) * bar_px / segs))
            fill = ink if s % 2 == 0 else (255, 255, 255, 255)
            d.rectangle([sx0, by0, sx1, by1], fill=fill)
        d.rectangle([bx0, by0, bx0 + bar_px, by1], outline=border, width=2)

        out = Image.alpha_composite(im, overlay).convert("RGB")
        out.save(png_path, optimize=True)
    print(f"STAMPED scale bar ({bar_px}px = {format_mm(bar_m)}) on {out_dir}", flush=True)


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        stamp_dir(Path(arg))
