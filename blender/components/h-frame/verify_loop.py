"""Read-only structural/motion checks. Does not render or save Blender scenes.

blender -b --disable-autoexec --python-exit-code 1 --python verify_loop.py -- \
  --source h-frame.blend --loop h-frame-loop.blend --output scene-validation.json
"""
import argparse
import array
import hashlib
import json
from pathlib import Path
import sys

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def production_signature():
    scene = bpy.context.scene
    scene.frame_set(1018)
    camera = scene.camera
    objects = {}
    actions = {}
    for obj in scene.objects:
        if obj == camera:
            continue
        objects[obj.name] = [obj.type, obj.data.name if obj.data else None,
                             obj.parent.name if obj.parent else None, obj.hide_render,
                             [list(row) for row in obj.matrix_basis]]
        for owner in (obj, obj.data):
            animation = getattr(owner, 'animation_data', None)
            action = animation.action if animation else None
            if not action or action.name in actions:
                continue
            curves = []
            for layer in action.layers:
                for strip in layer.strips:
                    for bag in strip.channelbags:
                        for curve in bag.fcurves:
                            curves.append([bag.slot_handle, curve.data_path, curve.array_index,
                                           [[list(k.co), list(k.handle_left), list(k.handle_right),
                                             k.interpolation] for k in curve.keyframe_points]])
            actions[action.name] = digest(curves)
    meshes = {}
    for mesh in bpy.data.meshes:
        coordinates = array.array('f', [0]) * (len(mesh.vertices) * 3)
        mesh.vertices.foreach_get('co', coordinates)
        indices = array.array('i', [0]) * len(mesh.loops)
        mesh.loops.foreach_get('vertex_index', indices)
        meshes[mesh.name] = [hashlib.sha256(coordinates.tobytes()+indices.tobytes()).hexdigest(),
                             [m.name if m else None for m in mesh.materials]]
    return dict(objects=digest(objects), actions=actions, meshes=digest(meshes),
                object_count=len(objects), mesh_count=len(meshes))


p = argparse.ArgumentParser()
p.add_argument('--source', type=Path, required=True)
p.add_argument('--loop', type=Path, required=True)
p.add_argument('--output', type=Path, help='Optional fresh report path; omit for a read-only check')
p.add_argument('--portrait', action='store_true')
args = p.parse_args(sys.argv[sys.argv.index('--')+1:])
assert not args.output or not args.output.exists(), 'Use a fresh report path'
bpy.ops.wm.open_mainfile(filepath=str(args.source.resolve()))
source = production_signature()
bpy.ops.wm.open_mainfile(filepath=str(args.loop.resolve()))
loop = production_signature()
assert loop == source, 'Native geometry, hierarchy or production animation changed'
scene = bpy.context.scene
assert not bpy.data.libraries
assert (scene.frame_start, scene.frame_end) == (1, 2211)
assert (scene.render.resolution_x, scene.render.resolution_y) == ((720,1280) if args.portrait else (1280,720))
assert not scene.render.use_border and not scene.render.use_crop_to_border
assert scene.render.pixel_aspect_x == scene.render.pixel_aspect_y == 1
wide_scale = 9.5 if args.portrait else 5.35
assert scene['Loop source SHA256'] == hashlib.sha256(args.source.read_bytes()).hexdigest()
camera = scene.camera
tcp = scene.objects['MIG tool TCP - arc point']
arc = scene.objects['Weld arc - animated TCP']
index = scene.objects['RIG / J9']
flanges = [scene.objects[f'RIG / {role} / flange'] for role in ('Welder', 'Loader')]
camera_poses, scales, weld_views, index_rotations = [], [], [], []
overview_margins = []
overview_views = []
for frame in range(1018, 2125, 2):
    scene.frame_set(frame)
    camera_poses.append([list(row) for row in camera.matrix_world])
    scales.append(camera.data.ortho_scale)
    if frame in (1018, 1070, 1110, 2124):
        index_rotations.append([frame, list(index.matrix_world.to_quaternion())])
    if camera.data.ortho_scale > wide_scale - .001:
        margin = 1.0
        for obj in scene.objects:
            if obj.type != 'MESH' or obj.name == 'Studio ground' or obj.hide_render:
                continue
            for corner in obj.bound_box:
                v = world_to_camera_view(scene, camera, obj.matrix_world @ Vector(corner))
                margin = min(margin, v.x, 1-v.x, v.y, 1-v.y)
                overview_views.append([v.x, v.y])
        overview_margins.append(margin)
    if 1370 <= frame <= 1750 and arc.scale.length > .01:
        v = world_to_camera_view(scene, camera, tcp.matrix_world.translation)
        assert .12 < v.x < .88 and .12 < v.y < .88, (frame, list(v))
        assert (tcp.matrix_world.translation-arc.matrix_world.translation).length < .002
        weld_views.append([frame, v.x, v.y])
assert camera_poses[0] == camera_poses[-1]
assert abs(scales[0]-wide_scale) < 1e-5 and abs(scales[-1]-wide_scale) < 1e-5
assert min(overview_margins) > .01, min(overview_margins)
if args.portrait:
    # Leave the requested top 15% and bottom 20% calm in every wide frame.
    assert min(v[1] for v in overview_views) > .20
    assert max(v[1] for v in overview_views) < .85
assert len(weld_views) > 100
# Normalize to the overview scale so both sensors enforce the same easing.
assert max(abs(a-b)/wide_scale for a, b in zip(scales, scales[1:])) < .067/5.35
assert all(abs(s-wide_scale) < 1e-5 for s in scales[:60])
assert all(abs(s-wide_scale) < 1e-5 for s in scales[-58:])
report = dict(status='PASS', blender=bpy.app.version_string, source_sha256=scene['Loop source SHA256'],
              production_signature=source, dimensions=[scene.render.resolution_x,scene.render.resolution_y], libraries=0, evaluated_frames=len(scales),
              source_frames=[1018,2122,2], closure=2124, encoded_frames=553,
              camera_closure_exact=True, scale_range=[min(scales),max(scales)],
              max_scale_step=max(abs(a-b) for a,b in zip(scales,scales[1:])),
              minimum_overview_margin=min(overview_margins), index_rotations=index_rotations,
              overview_bounds=[min(v[0] for v in overview_views),max(v[0] for v in overview_views),
                               min(v[1] for v in overview_views),max(v[1] for v in overview_views)],
              active_closeup_tcp_samples=len(weld_views),
              active_closeup_tcp_bounds=[min(v[1] for v in weld_views),max(v[1] for v in weld_views),
                                        min(v[2] for v in weld_views),max(v[2] for v in weld_views)],
              visual_validation='Required separately on rendered and decoded frames')
if args.output:
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report,indent=2)+'\n')
print('PASS: unchanged production signature, wide framing, weld targeting and camera easing/closure')
