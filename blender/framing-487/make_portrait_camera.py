"""Issue #487: build the editable whole-cell portrait H-frame mission scene.

Run with the local Blender 5.1.2 (no rendering, no GPU):
  blender -b --factory-startup --disable-autoexec -t 4 \
      blender/buildrobots/white-482/scenes-flat/h-frame/h-frame-mission-white.blend \
      --python blender/buildrobots/framing-487/make_portrait_camera.py

The hash-verified white #482 mission scene is opened read-only and saved as a
separate variant with one added static orthographic camera. The camera orbits
to azimuth 280 / elevation 45 degrees, so the cell's long (X) axis reads
vertically in portrait, keeping the key light on the camera side. Ortho scale
and centre come from evaluated vertices of every visible cell object over every
final mission frame (601..1697 step 8), so the whole cell, both arms, the stands
and all motion stay inside the picture. Nothing else in the scene changes: no
geometry, material, light, timing, sample or film edits, and the original
"Hero camera" remains for reference.
"""
import hashlib
import json
import math
from pathlib import Path

import bpy
import numpy as np
from mathutils import Euler, Vector

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
SOURCE = ROOT / 'blender/buildrobots/white-482/scenes-flat/h-frame/h-frame-mission-white.blend'
SOURCE_SHA256 = '4b506bbfae44b574dc2628a0180a0dcab9836f41a9efaff48aea0c7bbec5682f'
TARGET = HERE / 'scenes-portrait/h-frame/h-frame-mission-portrait-white.blend'
RECORD = HERE / 'provenance/portrait-camera.json'
AZIMUTH, ELEVATION = 280.0, 45.0
# 900x1260 (5:7) matches the 688x964 portrait products slot, rendered ~1.3x
# larger than it is shown so composition only ever downsamples.
RESOLUTION = (900, 1260)
MARGIN = 0.035  # per side, of the larger fitted extent
FRAMES = list(range(601, 1698, 8))
CAMERA = 'Portrait whole-cell camera'


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    assert Path(bpy.data.filepath).resolve() == SOURCE.resolve(), bpy.data.filepath
    assert sha(SOURCE) == SOURCE_SHA256, 'Changed source scene'
    assert not TARGET.exists(), f'Refusing to overwrite {TARGET}'
    scene = bpy.context.scene
    hero = scene.camera
    assert hero.name == 'Hero camera' and CAMERA not in bpy.data.objects
    assert scene.render.film_transparent and scene.render.image_settings.color_mode == 'RGBA'
    studio = {o.name for o in scene.objects if any('Studio' in c.name for c in o.users_collection)}
    cell = [o for o in scene.objects if o.type in ('MESH', 'CURVE') and o.name not in studio and not o.hide_render]
    rotation = Euler((math.radians(90 - ELEVATION), 0, math.radians(AZIMUTH)), 'XYZ')
    R = np.array(rotation.to_matrix())
    per_frame = []
    lo, hi = np.full(3, np.inf), np.full(3, -np.inf)
    for frame in FRAMES:
        scene.frame_set(frame)
        graph = bpy.context.evaluated_depsgraph_get()
        flo, fhi = np.full(3, np.inf), np.full(3, -np.inf)
        for obj in cell:
            if not obj.visible_get():
                continue
            evaluated = obj.evaluated_get(graph)
            mesh = evaluated.to_mesh()
            count = len(mesh.vertices)
            if count:
                co = np.empty(count * 3, np.float32)
                mesh.vertices.foreach_get('co', co)
                co = co.reshape(-1, 3)
                matrix = np.array(evaluated.matrix_world)
                view = (co @ matrix[:3, :3].T + matrix[:3, 3]) @ R
                flo, fhi = np.minimum(flo, view.min(0)), np.maximum(fhi, view.max(0))
            evaluated.to_mesh_clear()
        per_frame.append({'frame': frame, 'viewMin': flo[:2].tolist(), 'viewMax': fhi[:2].tolist()})
        lo, hi = np.minimum(lo, flo), np.maximum(hi, fhi)
    width, height = hi[0] - lo[0], hi[1] - lo[1]
    aspect = RESOLUTION[0] / RESOLUTION[1]
    # Portrait AUTO sensor fit: ortho_scale spans the image height.
    ortho = max(height, width / aspect) * (1 + 2 * MARGIN)
    centre = (lo + hi) / 2
    data = bpy.data.cameras.new(CAMERA)
    data.type = 'ORTHO'
    data.ortho_scale = float(ortho)
    data.sensor_fit = 'AUTO'
    data.clip_start, data.clip_end = 0.1, 100.0
    camera = bpy.data.objects.new(CAMERA, data)
    for collection in hero.users_collection:
        collection.objects.link(camera)
    camera.rotation_euler = rotation
    camera.location = Vector(R @ np.array([centre[0], centre[1], hi[2] + 15.0]))
    scene.camera = camera
    scene.render.resolution_x, scene.render.resolution_y = RESOLUTION
    scene.render.resolution_percentage = 100
    for marker in scene.timeline_markers:
        assert marker.camera is None, 'Camera-bound markers would override the portrait camera'
    # build-1 receives only this file; it must not depend on external data.
    external = [i.filepath for i in bpy.data.images if i.source == 'FILE' and not i.packed_file]
    assert not external and not bpy.data.libraries, (external, list(bpy.data.libraries))
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(TARGET), copy=True, relative_remap=True)

    def image(point):
        x = (point[0] - centre[0]) / (ortho * aspect) + .5
        y = .5 - (point[1] - centre[1]) / ortho
        return [x * RESOLUTION[0], y * RESOLUTION[1]]
    for row in per_frame:
        a, b = image(row['viewMin']), image(row['viewMax'])
        row['predictedPixelBox'] = [round(a[0], 1), round(b[1], 1), round(b[0], 1), round(a[1], 1)]
    record = {
        'issue': 487, 'key': 'h-frame-mission-portrait',
        'source': {'path': str(SOURCE.relative_to(ROOT)).replace('\\', '/'), 'sha256': SOURCE_SHA256},
        'scene': {'path': str(TARGET.relative_to(ROOT)).replace('\\', '/'), 'sha256': sha(TARGET), 'bytes': TARGET.stat().st_size},
        'blender': bpy.app.version_string, 'builder': str(Path(__file__).relative_to(ROOT)).replace('\\', '/'),
        'builderSha256': sha(__file__),
        'camera': {'name': CAMERA, 'type': 'ORTHO', 'azimuthDeg': AZIMUTH, 'elevationDeg': ELEVATION,
                   'orthoScale': float(ortho), 'location': list(camera.location), 'rotationEuler': list(camera.rotation_euler),
                   'static': True, 'marginPerSide': MARGIN},
        'resolution': list(RESOLUTION), 'samples': scene.cycles.samples, 'framesMeasured': FRAMES,
        'viewUnionMeters': {'width': float(width), 'height': float(height)},
        'heroCameraKept': hero.name, 'unchanged': 'geometry, materials, lights, animation, samples, film',
        'perFrame': per_frame,
    }
    RECORD.write_text(json.dumps(record, indent=2) + '\n', encoding='utf-8', newline='\n')
    print('PORTRAIT CAMERA', json.dumps({k: record[k] for k in ('scene', 'camera', 'viewUnionMeters')}), flush=True)


main()
