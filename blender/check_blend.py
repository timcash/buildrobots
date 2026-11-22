"""Read-only dependency check for one scene. Prints a JSON line prefixed
CHECK_BLEND and exits non-zero if the scene links libraries or needs files
that are neither packed nor present. Never saves or renders.

    blender -b --disable-autoexec <scene.blend> --python-exit-code 1 --python check_blend.py
"""
import json
import os
import sys

import bpy


def external(datablocks, kind):
    missing, packed, builtin = [], 0, 0
    for block in datablocks:
        path = getattr(block, "filepath", "")
        if block.packed_file:
            packed += 1
        elif not path or path == "<builtin>" or getattr(block, "source", "") in ("GENERATED", "VIEWER"):
            builtin += 1
        elif not os.path.exists(bpy.path.abspath(path)):
            missing.append(f"{kind}:{block.name}:{path}")
    return missing, packed, builtin


missing, packed = [], 0
for blocks, kind in (
    (bpy.data.images, "image"),
    (bpy.data.fonts, "font"),
    (bpy.data.sounds, "sound"),
    (bpy.data.movieclips, "movieclip"),
    (bpy.data.volumes, "volume"),
    (bpy.data.cache_files, "cache"),
):
    m, p, _ = external(blocks, kind)
    missing += m
    packed += p

scene = bpy.context.scene
report = {
    "file": os.path.basename(bpy.data.filepath),
    "blender": bpy.app.version_string,
    "saved_with": ".".join(map(str, bpy.data.version)),
    "scene": scene.name,
    "scenes": len(bpy.data.scenes),
    "frames": [scene.frame_start, scene.frame_end],
    "fps": round(scene.render.fps / scene.render.fps_base, 3),
    "resolution": [scene.render.resolution_x, scene.render.resolution_y],
    "camera": scene.camera.name if scene.camera else None,
    "objects": len(bpy.data.objects),
    "actions": len(bpy.data.actions),
    "libraries": [lib.filepath for lib in bpy.data.libraries],
    "packed_files": packed,
    "missing_files": missing,
}
print("CHECK_BLEND " + json.dumps(report))
if report["libraries"] or missing or report["objects"] == 0:
    sys.exit(1)
