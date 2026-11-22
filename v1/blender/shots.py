"""Render a multi-shot sequence of the War Machine cycle.

    blender -b war-machine.blend --python shots.py -- shots.json \
        [--out DIR] [SHOT_NAME ...]

Applies the weld_look look-dev, then renders each shot in the JSON to its own
PNG sequence under `<out>/<shot name>/`. Each shot gets its own camera
placement, so one Blender launch covers the whole edit.

The output root comes from `--out`, else the config's `out_root`, else
`DEFAULT_OUT_ROOT`. A relative value resolves against the .blend's directory,
so a render host with its own layout only needs `--out`.
"""

import json
import math
import os
import sys
import time

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import weld_look  # noqa: E402

SCENE = '22 - War Machine ISO'
# the structural frame reads well in wides but blocks tight shots
FRAME_COLLECTION = 'Enclosure frame'
# relative to the .blend, matching where the rest of the video work is ignored
DEFAULT_OUT_ROOT = '../video/out/blender/shots'


def resolve_out_root(value):
    """Absolute paths win; anything else hangs off the .blend's directory."""
    root = value or DEFAULT_OUT_ROOT
    if os.path.isabs(root):
        return root
    base = os.path.dirname(bpy.data.filepath) or os.getcwd()
    return os.path.normpath(os.path.join(base, root))


def spherical(anchor, azimuth, elevation, distance):
    a, e = math.radians(azimuth), math.radians(elevation)
    return Vector(anchor) + Vector((math.cos(a) * math.cos(e),
                                    math.sin(a) * math.cos(e),
                                    math.sin(e))) * distance


def aim_target(scene, shot, index):
    """Track-to target: a named object, or an empty parked at a fixed point."""
    if 'aim_object' in shot:
        return scene.objects[shot['aim_object']]
    name = f"AMR - aim {index:02d}"
    empty = scene.objects.get(name)
    if empty is None:
        empty = bpy.data.objects.new(name, None)
        empty.empty_display_size = 0.05
        bpy.data.collections['View'].objects.link(empty)
    empty.location = Vector(shot['aim_point'])
    return empty


def build_shot_camera(scene, shot, index):
    target = aim_target(scene, shot, index)
    name = f"AMR - shot {index:02d}"
    camera = scene.objects.get(name)
    if camera is None:
        camera = bpy.data.objects.new(name, bpy.data.cameras.new(name))
        bpy.data.collections['View'].objects.link(camera)

    camera.data.type = 'PERSP'
    camera.data.sensor_width = 36
    camera.data.lens = shot.get('lens', 50)
    camera.data.clip_start = 0.01
    camera.data.clip_end = 200
    camera.data.dof.use_dof = shot.get('dof', True)
    camera.data.dof.aperture_fstop = shot.get('fstop', 4.0)
    focus = shot.get('focus_object')
    if focus:
        camera.data.dof.focus_object = scene.objects[focus]
    else:
        camera.data.dof.focus_object = target

    camera.constraints.clear()
    track = camera.constraints.new('TRACK_TO')
    track.target = target
    track.track_axis = 'TRACK_NEGATIVE_Z'
    track.up_axis = 'UP_Y'

    # anchor the orbit on wherever the target is when the shot opens
    scene.frame_set(shot['f_start'])
    bpy.context.view_layer.update()
    anchor = shot.get('aim_point') or list(target.matrix_world.translation)

    camera.animation_data_clear()
    a0 = shot['az']
    a1 = shot.get('az_end', a0)
    e0 = shot['el']
    e1 = shot.get('el_end', e0)
    d0 = shot['d']
    d1 = shot.get('d_end', d0)
    for frame, az, el, dist in ((shot['f_start'], a0, e0, d0),
                                (shot['f_end'], a1, e1, d1)):
        camera.location = spherical(anchor, az, el, dist)
        camera.keyframe_insert('location', frame=frame)
    for curve in [c for layer in camera.animation_data.action.layers
                  for strip in layer.strips for cb in strip.channelbags
                  for c in cb.fcurves]:
        for key in curve.keyframe_points:
            key.interpolation = 'BEZIER'
            key.easing = 'EASE_IN_OUT'
    scene.camera = camera
    return camera


BASE_ENERGY = {}
# whatever the previous shot's `hide` list turned off, so it can be restored
_SHOT_HIDDEN = set()


def apply_shot_hides(shot):
    """Per-shot `hide`: objects or collections that sit between camera and subject.

    Only ever restores names this function hid, so the enclosure collections
    weld_look turns off stay off.
    """
    for name in _SHOT_HIDDEN:
        target = bpy.data.objects.get(name) or bpy.data.collections.get(name)
        if target:
            target.hide_render = False
    _SHOT_HIDDEN.clear()
    for name in shot.get('hide', ()):
        target = bpy.data.objects.get(name) or bpy.data.collections.get(name)
        if target:
            target.hide_render = True
            _SHOT_HIDDEN.add(name)


def prepare_lights(scene):
    """Hide the rig lights from camera and remember their tuned energies.

    The area lights are big enough to show up as bright rectangles in any wide
    shot, which is fine for the weld close-up but wrecks a cell overview.
    """
    collection = bpy.data.collections.get('AMR - Lighting')
    if not collection:
        return
    for obj in collection.objects:
        if obj.type != 'LIGHT':
            continue
        obj.visible_camera = False
        BASE_ENERGY[obj.name] = obj.data.energy


def apply_shot_scene(scene, shot):
    # non-weld shots have no arc to light them, so they need the rig lifted
    scale = shot.get('light_scale', 1.0)
    for name, energy in BASE_ENERGY.items():
        obj = bpy.data.objects.get(name)
        if obj:
            obj.data.energy = energy * scale
    if 'world_strength' in shot:
        background = [n for n in scene.world.node_tree.nodes
                      if n.type == 'BACKGROUND'][0]
        background.inputs['Strength'].default_value = shot['world_strength']

    haze = bpy.data.objects.get('AMR - Weld haze')
    if haze:
        density = shot.get('haze_density', 0.008)
        haze.hide_render = density <= 0.0
        nodes = bpy.data.materials['AMR - Weld haze'].node_tree.nodes
        scatter = [n for n in nodes if n.type == 'VOLUME_SCATTER'][0]
        scatter.inputs['Density'].default_value = max(density, 0.0)
        if 'haze_scale' in shot:
            haze.scale = shot['haze_scale']
        if 'haze_loc' in shot:
            haze.location = shot['haze_loc']

    frame_col = bpy.data.collections.get(FRAME_COLLECTION)
    if frame_col:
        frame_col.hide_render = not shot.get('show_frame', False)
    apply_shot_hides(shot)

    scene.view_settings.exposure = shot.get('exposure', -0.55)
    scene.cycles.samples = shot.get('samples', 96)


def main():
    argv = sys.argv[sys.argv.index('--') + 1:]
    config = json.load(open(argv[0], encoding='utf-8'))
    rest = argv[1:]
    out_override = None
    if '--out' in rest:
        at = rest.index('--out')
        out_override = rest[at + 1]
        rest = rest[:at] + rest[at + 2:]
    only = set(rest)
    out_root = resolve_out_root(out_override or config.get('out_root'))
    print(f"OUT ROOT: {out_root}")

    scene = bpy.data.scenes[SCENE]
    for window in bpy.context.window_manager.windows:
        window.scene = scene
    weld_look.apply(scene, resolution=config.get('resolution', 1280))
    prepare_lights(scene)

    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = 'OPTIX'
    prefs.refresh_devices()
    for device in prefs.devices:
        device.use = device.type == 'OPTIX'
    scene.cycles.device = 'GPU'

    scene.render.image_settings.file_format = 'PNG'
    total = 0.0
    for index, shot in enumerate(config['shots']):
        if only and shot['name'] not in only:
            continue
        apply_shot_scene(scene, shot)
        build_shot_camera(scene, shot, index)
        scene.frame_start = shot['f_start']
        scene.frame_end = shot['f_end']
        scene.frame_step = 1
        out = os.path.join(out_root, shot['name'])
        os.makedirs(out, exist_ok=True)
        scene.render.filepath = os.path.join(out, 'f_')
        started = time.time()
        bpy.ops.render.render(animation=True)
        elapsed = time.time() - started
        count = shot['f_end'] - shot['f_start'] + 1
        total += elapsed
        print(f"SHOT {shot['name']}: {count} frames in {elapsed:.1f}s "
              f"({elapsed / count:.2f}s/frame) -> {out}")
    print(f"TOTAL {total:.1f}s")


if __name__ == '__main__':
    main()
