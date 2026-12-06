"""Per-scene cached mechanical-drawing render manifest & local reel stitcher.

Each scene renders independently into:
  blender/mech-drawing/cache/<scene-id>/
    frames/frame_0001.png ...
    clip.mp4
    cache-key.json   (sha256 of source .blend + apply_mech_style.py + render params)

When stitching the composite reel locally, unchanged scenes reuse their cached
clip.mp4 directly without re-rendering on Vast.ai.

Usage:
  python3 blender/mech-drawing/stitch_cache.py --scenes rosie-tasks,rosie,servomotor --out v1/public/media/buildrobots-reel-landscape.mp4
"""

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CACHE_DIR = Path(__file__).resolve().parent / "cache"
STYLE_SCRIPT = Path(__file__).resolve().parent / "apply_mech_style.py"

SCENE_CATALOG = {
    "rosie-tasks": {
        "label": "AMR WORKCELL (WELD / CLEAN / CUT)",
        "blend": "blender/components/rosie-tasks/rosie-tasks-clean.blend",
        "fps": 24,
    },
    "rosie": {
        "label": "ROSIE 1400 6-DOF ARM",
        "blend": "blender/white-482/scenes-flat/rosie/rosie-white.blend",
        "fps": 24,
    },
    "servomotor": {
        "label": "SERVOMOTOR",
        "blend": "blender/white-482/scenes-flat/servomotor/servomotor-white.blend",
        "fps": 24,
    },
    "reducer": {
        "label": "STRAIN-WAVE REDUCER",
        "blend": "blender/white-482/scenes-flat/reducer/reducer-white.blend",
        "fps": 24,
    },
    "ethercat-servo-drive": {
        "label": "ETHERCAT SERVO DRIVE",
        "blend": "blender/white-482/scenes-flat/ethercat-servo-drive/ethercat-servo-drive-white.blend",
        "fps": 24,
    },
    "industrial-camera": {
        "label": "INDUSTRIAL CAMERA",
        "blend": "blender/white-482/scenes-flat/industrial-camera/industrial-camera-white.blend",
        "fps": 24,
    },
    "industrial-fiber-laser": {
        "label": "INDUSTRIAL FIBER LASER",
        "blend": "blender/white-482/scenes-flat/industrial-fiber-laser/industrial-fiber-laser-white.blend",
        "fps": 24,
    },
    "ai-chips": {
        "label": "EDGE AI MODULE",
        "blend": "blender/white-482/scenes-flat/ai-chips/ai-chips-white.blend",
        "fps": 24,
    },
    "batteries": {
        "label": "BATTERY PACK",
        "blend": "blender/white-482/scenes-flat/batteries/batteries-white.blend",
        "fps": 24,
    },
    "h-frame": {
        "label": "H-FRAME WELDING CELL",
        "blend": "blender/white-482/scenes-flat/h-frame/h-frame-loop-white.blend",
        "fps": 24,
    },
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def scene_cache_key(scene_id: str, width: int, height: int, samples: int) -> dict:
    entry = SCENE_CATALOG[scene_id]
    blend_path = ROOT / entry["blend"]
    return {
        "sceneId": scene_id,
        "blendSha256": sha256_file(blend_path) if blend_path.exists() else "",
        "styleSha256": sha256_file(STYLE_SCRIPT),
        "width": width,
        "height": height,
        "samples": samples,
    }


def is_scene_cached(scene_id: str, width: int, height: int, samples: int) -> bool:
    scene_dir = CACHE_DIR / scene_id
    clip = scene_dir / "clip.mp4"
    receipt = scene_dir / "cache-key.json"
    if not (clip.is_file() and receipt.is_file()):
        return False
    try:
        saved = json.loads(receipt.read_text())
        return saved == scene_cache_key(scene_id, width, height, samples)
    except Exception:
        return False


def encode_scene_clip(scene_id: str, fps: int = 24) -> Path:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg not found on PATH; install ffmpeg to encode/stitch cached clips locally")
    scene_dir = CACHE_DIR / scene_id
    frames_dir = scene_dir / "frames"
    clip_path = scene_dir / "clip.mp4"
    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-framerate",
            str(fps),
            "-pattern_type",
            "glob",
            "-i",
            str(frames_dir / "frame_*.png"),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "20",
            "-movflags",
            "+faststart",
            str(clip_path),
        ],
        check=True,
    )
    return clip_path


def stitch_clips(scene_ids: list[str], out_mp4: Path):
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg not found on PATH; install ffmpeg to stitch cached clips locally")
    concat_file = CACHE_DIR / "concat-list.txt"
    lines = []
    for sid in scene_ids:
        clip = (CACHE_DIR / sid / "clip.mp4").resolve()
        if not clip.is_file():
            raise FileNotFoundError(f"Missing cached clip for {sid}: {clip}")
        lines.append(f"file '{clip}'")
    concat_file.write_text("\n".join(lines) + "\n")
    out_mp4.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(concat_file),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "20",
            "-movflags",
            "+faststart",
            str(out_mp4),
        ],
        check=True,
    )
    print(f"STITCHED {len(scene_ids)} cached scene(s) -> {out_mp4}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenes", required=True, help="Comma-separated scene IDs to stitch in order")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--encode-missing", action="store_true", help="Encode clip.mp4 from cached frames/ if missing")
    args = ap.parse_args()
    scene_ids = [s.strip() for s in args.scenes.split(",") if s.strip()]
    for sid in scene_ids:
        if args.encode_missing and not (CACHE_DIR / sid / "clip.mp4").is_file():
            encode_scene_clip(sid, fps=SCENE_CATALOG[sid]["fps"])
    stitch_clips(scene_ids, args.out)


if __name__ == "__main__":
    main()
