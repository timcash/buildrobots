"""Reframe the 12-cell Factory Ecosystem for clean 2/3-right slide layout (Slides 1 & 10).

Reuses `auto_frame_camera_for_slide` from `render_defect_scene.py` so the factory sits
centered vertically with top/bottom padding and 2/3 to the right, leaving an open 1/3
studio column on the left for editable dark slide typography (no dark banners needed!).
"""

import argparse
import sys
from pathlib import Path

import bpy

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))
from render_defect_scene import auto_frame_camera_for_slide, configure_gpu  # noqa: E402


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :]
    ap = argparse.ArgumentParser()
    ap.add_argument("--blend", type=Path, required=True)
    ap.add_argument("--outdir", type=Path, required=True)
    ap.add_argument("--preview", action="store_true")
    args = ap.parse_args(argv)

    bpy.ops.wm.open_mainfile(filepath=str(args.blend), load_ui=False)
    scene = bpy.context.scene
    args.outdir.mkdir(parents=True, exist_ok=True)

    # Apply the exact same 2/3-right vertical-center framing heuristic!
    report = auto_frame_camera_for_slide(
        scene,
        frame_start=1,
        frame_end=144,
        res=(1280, 720),
        u_bounds=(0.34, 0.97),
        v_bounds=(0.10, 0.90),
        max_zoom_ratio=1.10,
        sample_count=24,
    )
    print(f"[factory-slide] FRAMING: {report}", flush=True)

    # 1. Render crisp 2560x1440 hero still for Slide 1
    dev = configure_gpu(scene, 16 if args.preview else 40, (1280, 720) if args.preview else (2560, 1440))
    print(f"[factory-slide] Device={dev}", flush=True)
    scene.frame_set(1)
    hero_out = args.outdir / "factory-hero-slide1.png"
    scene.render.filepath = str(hero_out)
    bpy.ops.render.render(write_still=True)
    print(f"[factory-slide] Saved hero -> {hero_out}", flush=True)

    if args.preview:
        return

    # 2. Render 144-frame 1280x720 smooth orbiting factory loop for Slide 10
    raw_dir = args.outdir / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    configure_gpu(scene, 14, (1280, 720))
    for f in range(1, 145):
        scene.frame_set(f)
        out_png = raw_dir / f"frame_{f:04d}.png"
        scene.render.filepath = str(out_png)
        bpy.ops.render.render(write_still=True)
        if f % 24 == 0:
            print(f"[factory-slide] Rendered {f}/144", flush=True)
    print("[factory-slide] DONE", flush=True)


if __name__ == "__main__":
    main()
