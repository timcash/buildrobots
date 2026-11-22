"""Reuse the original AI-chip authoring script; preserve its source and scene.

Run with Blender --background --disable-autoexec --python-exit-code 1.
This creates an editable scene only. Rendering is a separate build-1 operation.
"""
import argparse
import importlib.util
from pathlib import Path
import sys
import tempfile

import bpy
from mathutils import Vector


def curves():
    for action in bpy.data.actions:
        for layer in action.layers:
            for strip in layer.strips:
                for bag in strip.channelbags:
                    yield from bag.fcurves


def build(output):
    here = Path(__file__).resolve().parent
    original = here / 'ai-chips.blend'
    bpy.ops.wm.open_mainfile(filepath=str(original), load_ui=False)
    fonts = [font for font in bpy.data.fonts if font.packed_file]
    if len(fonts) != 1:
        raise RuntimeError('Expected one packed Saira font in preserved source scene')
    font_bytes = bytes(fonts[0].packed_file.data)
    spec = importlib.util.spec_from_file_location('original_ai_chips', here / 'create_ai_chips.py')
    source = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(source)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='buildrobots-font-', dir=output.parent) as temporary:
        font_path = Path(temporary) / 'Saira.ttf'
        font_path.write_bytes(font_bytes)
        scene = source.build(font_path)
    # Stretch the original 8-second explanatory sequence to the established 10-second loop.
    for curve in curves():
        for key in curve.keyframe_points:
            for point in (key.co, key.handle_left, key.handle_right):
                point.x = 1 + (point.x - 1) * 1.25
            if curve.data_path not in ('hide_render', 'hide_viewport'):
                key.handle_left_type = key.handle_right_type = 'AUTO_CLAMPED'
        curve.update()
    for marker in scene.timeline_markers:
        marker.frame = round(1 + (marker.frame - 1) * 1.25)
    scene.frame_set(1)
    # Original captions repeat their text in separate objects. Restore identical visible
    # objects during the closing hold so the saved scene also closes structurally.
    captions = [obj for obj in scene.objects if obj.type == 'FONT' and obj.parent == scene.camera]
    initial = {obj.name: (obj.hide_render, obj.hide_viewport) for obj in captions}
    for frame in (235, 241):
        for obj in captions:
            obj.hide_render, obj.hide_viewport = initial[obj.name]
            obj.keyframe_insert(data_path='hide_render', frame=frame)
            obj.keyframe_insert(data_path='hide_viewport', frame=frame)
    # Reserve the lower caption area throughout the tall exploded pose.
    ratio = 12.7 / scene.camera.data.ortho_scale
    scene.camera.data.ortho_scale = 12.7
    scene.camera.delta_location = scene.camera.rotation_euler.to_matrix() @ Vector((0, -.42, 0))
    for obj in captions:
        obj.location.x *= ratio
        obj.location.y *= ratio
        obj.data.size *= ratio
    scene.render.resolution_x, scene.render.resolution_y = 1280, 1024
    scene.frame_end = 240
    scene.cycles.samples = 32
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.filepath = '//frames/frame_'
    scene['provenance'] = 'Illustrative edge AI module; original create_ai_chips.py geometry reused. No supplier model or specifications.'
    scene['render_host_required'] = 'build-1'
    scene['loop_closure_frame'] = 241
    scene.frame_set(1)
    output.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(output), compress=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:])
    build(args.output.resolve())
