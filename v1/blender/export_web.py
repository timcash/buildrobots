"""Export the saved War Machine rig as one self-contained animated browser asset.

blender --background --disable-autoexec blender/war-machine.blend --python blender/export_web.py
The authoring file is read only; export modifications are never saved to it.
"""
import hashlib
import json
import struct
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parent.parent
source = ROOT / "blender/war-machine.blend"
scene = bpy.data.scenes["22 - War Machine ISO"]
bpy.context.window.scene = scene
duration = float(scene["Animation loop seconds"])
scene.frame_end = round(duration * scene.render.fps / scene.render.fps_base) + 1
# Blender 5.1's glTF exporter multiplies fps by fps_base when writing seconds.
# Invert the base for export only so the saved rig's exact timing is retained.
scene.render.fps_base = 1 / scene.render.fps_base
scene.frame_set(1)

# Select this scene's visible geometry and its complete native control hierarchy.
# Hidden construction poses, cameras, lights and the starter scene stay out.
for obj in scene.objects:
    obj.select_set(obj.type in {"MESH", "EMPTY", "CURVE"} and not obj.hide_render and not obj.hide_get())

target = ROOT / "public/models/war-machine.glb"
target.parent.mkdir(parents=True, exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=str(target),
    export_format="GLB",
    use_selection=True,
    use_active_scene=True,
    export_cameras=False,
    export_lights=False,
    export_extras=True,
    export_animations=True,
    export_animation_mode="ACTIVE_ACTIONS",
    export_nla_strips_merged_animation_name="War Machine production loop",
    export_force_sampling=False,
    export_frame_range=True,
    export_anim_slide_to_zero=True,
    export_optimize_animation_size=True,
    export_yup=True,
    export_draco_mesh_compression_enable=True,
    export_draco_mesh_compression_level=6,
)

raw = target.read_bytes()
size = struct.unpack_from("<I", raw, 12)[0]
gltf = json.loads(raw[20:20 + size])
assert len(gltf["animations"]) == 1, "Expected one synchronized production loop"
assert not any("uri" in buffer for buffer in gltf["buffers"]), "Asset must be self contained"
# Active-actions export retains the one-based Blender frame origin. Normalize
# only time accessors to [0, loop_seconds]; keep every exported pose unchanged.
binary = bytearray(raw[20 + size + 8:])
inputs = {sampler["input"] for sampler in gltf["animations"][0]["samplers"]}
for index in inputs:
    accessor = gltf["accessors"][index]
    # Sampled tracks slide to zero, while direct F-curves keep frame 1.
    origin, end = accessor["min"][0], accessor["max"][0]
    assert abs((end - origin) - duration) < 0.001, "Export must preserve the native frame rate"
    view = gltf["bufferViews"][accessor["bufferView"]]
    offset = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
    stride = view.get("byteStride", 4)
    values = []
    for i in range(accessor["count"]):
        at = offset + i * stride
        time = (struct.unpack_from("<f", binary, at)[0] - origin) * duration / (end - origin)
        time = max(0, min(duration, time))
        if i == 0:
            time = 0
        elif i == accessor["count"] - 1:
            time = duration
        struct.pack_into("<f", binary, at, time)
        values.append(time)
    accessor["min"], accessor["max"] = [min(values)], [max(values)]
document = json.dumps(gltf, separators=(",", ":")).encode()
document += b" " * (-len(document) % 4)
raw = (struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(document) + 8 + len(binary))
       + struct.pack("<II", len(document), 0x4E4F534A) + document
       + struct.pack("<II", len(binary), 0x004E4942) + binary)
target.write_bytes(raw)
record = {
    "name": "War Machine v3",
    "file": "models/war-machine.glb",
    "source": "blender/war-machine.blend",
    "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
    "sha256": hashlib.sha256(raw).hexdigest(),
    "bytes": len(raw),
    "loop_seconds": duration,
    "animation": gltf["animations"][0]["name"],
    "channels": len(gltf["animations"][0]["channels"]),
    "nodes": len(gltf["nodes"]),
    "includes_mig_head": any("MIG welding head" in node.get("name", "") for node in gltf["nodes"]),
    "motion_source": "advanced-metal-research/amr-cad-work/war-machine-enclosure/anim/cycle.js",
    "reference": "https://advancedmetalresearch.com/",
}
assert record["includes_mig_head"], "The original MIG head must be included"
(ROOT / "blender/web-model.json").write_text(json.dumps(record, indent=2) + "\n")
print(json.dumps(record, indent=2))
