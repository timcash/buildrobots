"""Composite ONLY the factory zone callouts & BOM part counts onto the 3D factory render.

Removes the baked top-left title so Tim can edit all titles & subtext natively in Google Slides!
"""

import argparse
import json
import subprocess
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

LANCZOS = getattr(getattr(Image, "Resampling", Image), "LANCZOS")

RED = (217, 45, 32, 255)
INK = (24, 27, 32, 255)
HAIRLINE = (155, 162, 172, 180)
CARD_BG = (252, 252, 253, 242)
WHITE = (255, 255, 255, 255)

BOM_ITEMS = [
    ("12×", "ROBOTIC CELLS"),
    ("18×", "ROBOT ARMS"),
    ("108×", "AC SERVOS"),
    ("108×", "STRAINWAVE GEARS"),
    ("108×", "ETHERCAT DRIVES"),
    ("72×", "CNC BILLET LINKS"),
    ("24×", "VISION CAMERAS"),
    ("18×", "EDGE AI CHIPS"),
    ("6×", "BATTERY PACKS"),
    ("4×", "FIBER LASERS"),
    ("3×", "H-FRAME CELLS"),
    ("2×", "GAS GENERATORS"),
]

ZONE_PINS = [
    ("h_frame", "3× DUAL-ARM H-FRAME CELLS", "6 ARMS · MIG WELD", (0.50, 0.085)),
    ("fiber_laser", "4× FIBER LASERS", "OPTICAL WELD + CUT", (0.80, 0.11)),
    ("cnc_links", "2× CNC LINK CELLS", "72 BILLET LINKS", (0.095, 0.36)),
    ("paint_cut", "PAINT + CUT CELLS", "SEQUENTIAL END-EFFECTORS", (0.895, 0.34)),
    ("actuators", "ACTUATOR BAY", "108 SERVOS · 108 GEARS · 108 DRIVES", (0.145, 0.72)),
    ("vision_ai", "VISION + AI BAY", "24 CAMERAS · 18 AI CHIPS", (0.37, 0.80)),
    ("cmm_hub", "1× SHARED CMM METROLOGY HUB", "CLOSED-LOOP ALL 12 CELLS", (0.56, 0.84)),
    ("power_bay", "POWER & MICRO-GRID", "6 BATTERY PACKS · 2 GAS GENS", (0.885, 0.68)),
]


def load_font(candidates, size):
    for p in candidates:
        if p and Path(p).exists():
            try:
                return ImageFont.truetype(str(p), size)
            except Exception:
                pass
    return ImageFont.load_default()


def render_overlay(raw_path, out_path, uvs, saira_path, include_bom=True):
    base = Image.open(raw_path).convert("RGBA")
    W0, H0 = base.size
    S = 2 if W0 <= 1280 else 1
    W, H = W0 * S, H0 * S
    sc = H / 1440.0

    dejavu_b = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")
    dejavu_mb = Path("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf")
    dejavu_mr = Path("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf")
    mac_sans = Path("/System/Library/Fonts/Supplemental/Arial Bold.ttf")
    mac_mono = Path("/System/Library/Fonts/Menlo.ttc")

    fonts = {
        "pin_h": load_font([dejavu_mb, mac_mono, dejavu_b, mac_sans], max(11, int(17 * sc))),
        "pin_s": load_font([dejavu_mr, mac_mono, dejavu_mb], max(10, int(14 * sc))),
        "bom_n": load_font([saira_path, dejavu_b, mac_sans], max(16, int(26 * sc))),
        "bom_l": load_font([dejavu_mb, mac_mono, dejavu_mr], max(11, int(15 * sc))),
    }

    ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(ov)
    m = int(24 * sc)

    # Draw ONLY callout pins & leader lines (NO baked top-left title so Slide title is 100% editable!)
    for key, heading, sub, (bx_norm, by_norm) in ZONE_PINS:
        if key not in uvs:
            continue
        u, v = uvs[key]
        px, py = int(u * W), int((1.0 - v) * H)
        bx, by = int(bx_norm * W), int(by_norm * H)

        hb = draw.textbbox((0, 0), heading, font=fonts["pin_h"])
        sb = draw.textbbox((0, 0), sub, font=fonts["pin_s"])
        cw = max(hb[2] - hb[0], sb[2] - sb[0]) + int(28 * sc)
        ch = (hb[3] - hb[1]) + (sb[3] - sb[1]) + int(22 * sc)
        cx0 = max(m + int(12 * sc), min(W - m - int(12 * sc) - cw, bx - cw // 2))
        cy0 = max(m + int(12 * sc), min(H - m - int(165 * sc) - ch, by - ch // 2))
        cx1, cy1 = cx0 + cw, cy0 + ch

        attach_x = cx0 + cw // 2
        attach_y = cy1 if py > cy1 else cy0
        if px < cx0:
            attach_x, attach_y = cx0, cy0 + ch // 2
        elif px > cx1:
            attach_x, attach_y = cx1, cy0 + ch // 2

        pts = [(px, py), (attach_x, attach_y)]
        draw.line(pts, fill=(255, 255, 255, 215), width=max(3, int(5.5 * sc)))
        draw.line(pts, fill=RED, width=max(2, int(2.6 * sc)))

        r1, r2 = int(11 * sc), int(4.5 * sc)
        draw.ellipse([px - r1, py - r1, px + r1, py + r1], outline=WHITE, width=max(2, int(3.5 * sc)))
        draw.ellipse([px - r1, py - r1, px + r1, py + r1], outline=RED, width=max(2, int(2.2 * sc)))
        draw.ellipse([px - r2, py - r2, px + r2, py + r2], fill=RED)

        draw.rectangle([cx0, cy0, cx1, cy1], fill=CARD_BG, outline=(46, 52, 62, 220), width=max(1, int(1.6 * sc)))
        draw.rectangle([cx0, cy0, cx0 + int(6 * sc), cy1], fill=RED)
        draw.text((cx0 + int(14 * sc), cy0 + int(7 * sc)), heading, font=fonts["pin_h"], fill=INK)
        draw.text((cx0 + int(14 * sc), cy0 + int(7 * sc) + (hb[3] - hb[1]) + int(5 * sc)), sub, font=fonts["pin_s"], fill=RED)

    if include_bom:
        strip_h = int(116 * sc)
        sy0 = H - m - strip_h
        sy1 = H - m
        sx0 = m
        sx1 = W - m
        draw.rectangle([sx0, sy0, sx1, sy1], fill=CARD_BG, outline=(46, 52, 62, 220), width=max(1, int(1.8 * sc)))
        draw.rectangle([sx0, sy0, sx1, sy0 + int(5 * sc)], fill=RED)

        cols = 6
        rows = 2
        cell_w = (sx1 - sx0) / cols
        cell_h = (sy1 - sy0 - int(8 * sc)) / rows
        for idx, (cnt, lbl) in enumerate(BOM_ITEMS):
            c = idx % cols
            r = idx // cols
            x = int(sx0 + c * cell_w + int(16 * sc))
            y = int(sy0 + int(12 * sc) + r * cell_h)
            if c > 0:
                vx = int(sx0 + c * cell_w)
                draw.line([(vx, sy0 + int(12 * sc)), (vx, sy1 - int(10 * sc))], fill=HAIRLINE, width=max(1, int(1.2 * sc)))
            draw.text((x, y), cnt, font=fonts["bom_n"], fill=RED)
            nb = draw.textbbox((0, 0), cnt, font=fonts["bom_n"])
            draw.text((x + (nb[2] - nb[0]) + int(10 * sc), y + int(7 * sc)), lbl, font=fonts["bom_l"], fill=INK)

    if S > 1:
        ov = ov.resize((W0, H0), LANCZOS)
    composed = Image.alpha_composite(base, ov).convert("RGB")
    composed.save(out_path, format="PNG", compress_level=3)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--outdir", type=Path, required=True)
    ap.add_argument("--saira", type=Path, required=True)
    ap.add_argument("--no-bom", action="store_true")
    args = ap.parse_args()

    tel = json.loads((args.outdir / "factory_telemetry.json").read_text(encoding="utf-8"))
    render_overlay(
        args.outdir / "factory-hero-raw.png",
        args.outdir / "factory-ecosystem-hero.png",
        tel["hero_uvs"],
        args.saira,
        include_bom=not args.no_bom,
    )
    print(f"SAVED {args.outdir / 'factory-ecosystem-hero.png'}", flush=True)


if __name__ == "__main__":
    main()
