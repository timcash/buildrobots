"""Build a CadQuery coupon and drawing from the recorded weld timeline.

Adapted from Deploy Robotic's cad/build.py pattern: parametric named parts,
STEP/GLB exports, a drawing, and an output manifest. Run through Pixi.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path

import cadquery as cq
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle
from PIL import Image


VIDEO = Path(__file__).resolve().parents[1]
SITE = VIDEO.parent
PROGRAM = SITE / "src" / "models" / "data" / "weld-program.json"
SHOTS = VIDEO / "shots.json"
COLORS = ["#c51920", "#e28b37", "#2459a8", "#8e48a6", "#07958b"]


def sampled(points: list[tuple[float, float, float]], maximum: int = 41):
    """Bound CAD segment count while retaining each path's full drawing trace."""
    stride = max(1, math.ceil((len(points) - 1) / (maximum - 1)))
    result = points[::stride]
    if result[-1] != points[-1]:
        result.append(points[-1])
    return result


def raster_point(point: tuple[float, float, float]) -> tuple[int, int]:
    """Project a table-local tip position to the crate's 16x16 grayscale input."""
    x, y, _ = point
    col = round(2 + (x + 95) / 190 * 11)
    row = round(2 + (y + 1207) / 1170 * 11)
    return max(2, min(13, col)), max(2, min(13, row))


def draw_line(pixels: bytearray, start: tuple[int, int], end: tuple[int, int]) -> None:
    steps = max(abs(end[0] - start[0]), abs(end[1] - start[1]), 1)
    for i in range(steps + 1):
        x = round(start[0] + (end[0] - start[0]) * i / steps)
        y = round(start[1] + (end[1] - start[1]) * i / steps)
        pixels[y * 16 + x] = 255


def export_solidcv_frames(output: Path, paths: list[dict], source_sha: str) -> dict:
    """Render the actual recorded tip traces over the simulated plate for SolidCV CAD."""
    frame_dir = output / "solidcv-input"
    frame_dir.mkdir(parents=True, exist_ok=True)
    files = []
    samples = [("unwelded_plate", None, 0)]
    for path in paths:
        for fraction in (0.25, 0.5, 1.0):
            count = max(2, round((len(path["points"]) - 1) * fraction) + 1)
            samples.append((path["id"], path, min(count, len(path["points"]))))
    for index, (segment, current_path, count) in enumerate(samples):
        pixels = bytearray([0] * 256)
        for row in range(2, 14):
            for col in range(2, 14):
                pixels[row * 16 + col] = 160
        for path in paths:
            if current_path is None:
                break
            n = count if path is current_path else len(path["points"])
            projected = [raster_point(point) for point in path["points"][:n]]
            for start, end in zip(projected, projected[1:]):
                draw_line(pixels, start, end)
            if path is current_path:
                break
        name = f"{index:03d}.pgm"
        (frame_dir / name).write_bytes(b"P5\n16 16\n255\n" + pixels)
        files.append({"file": name, "segment": segment, "beadPixels": pixels.count(255)})
        if index in (0, len(samples) - 1):
            Image.frombytes("L", (16, 16), bytes(pixels)).resize((512, 512), Image.Resampling.NEAREST).save(
                frame_dir / ("unwelded.png" if index == 0 else "welded.png")
            )
    manifest = {
        "schema": "deployrobotic.weld-plate.solidcv-input.v1",
        "sourceProgram": "buildrobots/v1/src/models/data/weld-program.json",
        "sourceSha256": source_sha,
        "referenceCad": "weld-timeline-coupon.step",
        "width": 16, "height": 16,
        "plateGray": 160, "beadGray": 255, "foregroundThreshold": 100,
        "frames": files,
        "note": "Orthographic synthetic grayscale render of the simulated plate and accumulated recorded weld paths; the crate downsamples to an 8x8 XY voxel grid.",
    }
    (frame_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    return manifest


def build(output: Path, width: int, height: int) -> None:
    data = json.loads(PROGRAM.read_text())
    shots = json.loads(SHOTS.read_text())
    columns = data["columns"]
    if columns[:3] != ["timeS", "weldOn", "segment"]:
        raise ValueError("unexpected weld-program column layout")
    x_at, y_at, z_at = (columns.index(name) for name in ("tipX", "tipY", "tipZ"))

    # Matches the illustrative workpiece in src/models/weld-program.ts, in mm.
    coupon = cq.Workplane("XY").box(190, 1170, 96).translate((0, -622, 148)).val()
    assembly = cq.Assembly(name="weld_timeline_coupon")
    assembly.add(coupon, name="coupon_plate", color=cq.Color("#b8bcc1"))
    paths = []
    for shot, color in zip(shots, COLORS):
        segment = data["segments"].index(shot["id"])
        rows = [row for row in data["rows"] if row[2] == segment and row[1] == 1]
        if len(rows) < 2:
            raise ValueError(f"no active weld path for {shot['id']}")
        points = [(row[x_at] * 1000, row[y_at] * 1000, row[z_at] * 1000) for row in rows]
        solids = []
        cad_points = sampled(points)
        for start, end in zip(cad_points, cad_points[1:]):
            direction = cq.Vector(*(b - a for a, b in zip(start, end)))
            if direction.Length > 1e-6:
                solids.append(cq.Solid.makeCylinder(1.8, direction.Length, cq.Vector(*start), direction.normalized()))
        if not solids:
            raise ValueError(f"degenerate CAD path for {shot['id']}")
        assembly.add(cq.Compound.makeCompound(solids), name=shot["id"], color=cq.Color(color))
        length_mm = sum(math.dist(a, b) for a, b in zip(points, points[1:]))
        paths.append({
            "id": shot["id"], "title": shot["title"], "color": color,
            "sourceStartS": rows[0][0], "sourceEndS": rows[-1][0],
            "sourcePoints": len(points), "cadSegments": len(solids),
            "pathLengthMm": round(length_mm, 3),
            "points": points,
        })

    output.mkdir(parents=True, exist_ok=True)
    step = output / "weld-timeline-coupon.step"
    glb = output / "weld-timeline-coupon.glb"
    assembly.export(str(step))
    assembly.export(str(glb))
    if not step.read_bytes().startswith(b"ISO-10303-21;") or not glb.read_bytes().startswith(b"glTF"):
        raise ValueError("CAD exports have unexpected headers")

    fig = plt.figure(figsize=(width / 100, height / 100), dpi=100, facecolor="#fbfaf6")
    ax = fig.add_axes([0.08, 0.22, 0.84, 0.53])
    ax.set_facecolor("#fbfaf6")
    bounds = coupon.BoundingBox()
    ax.add_patch(Rectangle((bounds.ymin, bounds.xmin), bounds.ylen, bounds.xlen,
                           facecolor="#edf0f2", edgecolor="#1d2430", linewidth=1.5))
    for path in paths:
        ax.plot([point[1] for point in path["points"]],
                [point[0] for point in path["points"]],
                color=path["color"], linewidth=2.5, label=path["title"])
    ax.set_xlim(bounds.ymin - 30, bounds.ymax + 30)
    ax.set_ylim(bounds.xmin - 18, bounds.xmax + 18)
    ax.set_aspect("auto")
    ax.axis("off")
    fig.text(0.08, 0.88, "WELD PATHS / CAD COUPON", fontsize=25, weight="bold", color="#1d2430")
    fig.text(0.08, 0.815, "Five paths from the recorded two-arm simulation · top view", fontsize=11, color="#43505b")
    fig.legend(*ax.get_legend_handles_labels(), loc="lower center", bbox_to_anchor=(0.5, 0.11),
               ncol=5, frameon=False, fontsize=9)
    fig.text(0.08, 0.04, "CAD-EX-01  ·  190 × 1170 × 96 mm illustrative workpiece  ·  SIMULATION ONLY",
             fontsize=8, color="#43505b")
    png = output / "weld-cad-card.png"
    jpg = output / "weld-cad-card.jpg"
    fig.savefig(png, dpi=100, facecolor="#fbfaf6")
    plt.close(fig)
    with Image.open(png) as image:
        if image.size != (width, height):
            raise ValueError(f"unexpected drawing size {image.size}")
        image.convert("RGB").save(jpg, quality=88)

    manifest = {
        "schema": "buildrobots.weld-cad-example.v1",
        "cadProgramPattern": "timcash/deployrobotic/cad/build.py: CadQuery assembly, STEP/GLB, drawing, manifest",
        "source": "buildrobots/v1/src/models/data/weld-program.json",
        "sourceSha256": hashlib.sha256(PROGRAM.read_bytes()).hexdigest(),
        "units": "mm",
        "workpieceMm": [190, 1170, 96],
        "parts": ["coupon_plate", *[path["id"] for path in paths]],
        "paths": [{key: value for key, value in path.items() if key != "points"} for path in paths],
        "stepBytes": step.stat().st_size, "glbBytes": glb.stat().st_size,
        "note": "Illustrative CAD derived from simulated tip paths; not a weld procedure or fabrication drawing.",
    }
    (output / "weld-cad-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    frames = export_solidcv_frames(output, paths, manifest["sourceSha256"])
    print(f"CadQuery: {len(paths)} named paths, STEP {manifest['stepBytes']} bytes, GLB {manifest['glbBytes']} bytes")
    print(f"SolidCV input: {len(frames['frames'])} recorded-program frames in {output / 'solidcv-input'}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--width", type=int, default=960)
    parser.add_argument("--height", type=int, default=540)
    args = parser.parse_args()
    build(args.output, args.width, args.height)
