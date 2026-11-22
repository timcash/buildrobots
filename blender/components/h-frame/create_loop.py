"""Build the overview -> index -> weld -> overview edit from the preserved hero.

blender -b --disable-autoexec h-frame.blend --python-exit-code 1 \
    --python create_loop.py -- h-frame-loop.blend

Only camera animation and render/timeline metadata are changed. The production
action, geometry, lights, finishes and hierarchy are retained without retiming.
"""

from pathlib import Path
import hashlib
import sys

import bpy
from mathutils import Vector

START, PERIOD, STEP = 1018, 1106, 2
CLOSURE = START + PERIOD
WIDE_TARGET = Vector((-0.05, 0.03, 0.49))
WELD_TARGET = Vector((-0.50, 0.0, 0.75))
VIEW_OFFSET = Vector((1.68, -7.5, 5.67)) - WIDE_TARGET


def smootherstep(value):
    t = min(1.0, max(0.0, value))
    return t * t * t * (t * (t * 6 - 15) + 10)


def camera_pose(frame, portrait=False):
    # Keep the entire station swap wide (1028-1110), then approach the weld.
    # A fixed weld-region aim avoids chasing the arc's park/restrike jumps.
    approach = smootherstep((frame - 1150) / 220)
    retreat = smootherstep((frame - 1750) / 260)
    close = approach * (1 - retreat)
    target = WIDE_TARGET.lerp(WELD_TARGET, close)
    location = target + VIEW_OFFSET
    rotation = (-VIEW_OFFSET).to_track_quat('-Z', 'Y').to_euler()
    # Ortho scale measures the long image axis. Portrait gets a complete native
    # sensor view, with enough width for the rotating cell and a readable weld.
    wide, tight = (9.5, 3.0) if portrait else (5.35, 1.45)
    return location, rotation, wide + (tight - wide) * close


def build(destination, portrait=False):
    source = Path(bpy.data.filepath).resolve()
    destination = Path(destination).resolve()
    if source == destination or destination.exists():
        raise ValueError('Use a new output path; preserve the input scene')
    scene = bpy.context.scene
    camera = scene.camera
    assert scene.objects.get('RIG / J9') and scene.objects.get('MIG tool TCP - arc point')
    camera.animation_data_clear()
    camera.data.animation_data_clear()
    if portrait:
        scene.render.resolution_x, scene.render.resolution_y = 720, 1280
        scene.render.resolution_percentage = 100
        camera.data.shift_x, camera.data.shift_y = 0, 0
        scene['Loop framing'] = 'Native 720x1280 portrait; full-cell overview; centered weld; no crop or text'
    # Per-source-frame linear keys sample the analytic C2 easing curve. Padding
    # keeps both sides of the seam on the exact same stationary overview.
    for frame in range(START - 4, CLOSURE + 5):
        camera.location, camera.rotation_euler, camera.data.ortho_scale = camera_pose(frame, portrait)
        camera.keyframe_insert('location', frame=frame, group='Overview to weld loop')
        camera.keyframe_insert('rotation_euler', frame=frame, group='Overview to weld loop')
        camera.data.keyframe_insert('ortho_scale', frame=frame, group='Overview to weld loop')
    for owner in (camera, camera.data):
        for layer in owner.animation_data.action.layers:
            for strip in layer.strips:
                for bag in strip.channelbags:
                    for curve in bag.fcurves:
                        for key in curve.keyframe_points:
                            key.interpolation = 'LINEAR'
    scene['Loop source SHA256'] = hashlib.sha256(source.read_bytes()).hexdigest()
    scene['Loop source'] = 'Preserved h-frame.blend; native production action unchanged'
    scene['Loop source start'] = START
    scene['Loop source closure'] = CLOSURE
    scene['Loop source step'] = STEP
    scene['Loop encoded frames'] = PERIOD // STEP
    scene['Loop beats'] = '1018 overview; 1028 index; 1150 approach; 1370 weld; 1750 retreat; 2010 overview; 2124 closure'
    scene['Hero source frames'] = '1018-2122 at step 2; closure 2124 excluded from encode'
    scene.timeline_markers.clear()
    for frame, label in ((START, 'Loop in | centered overview'), (1028, 'J9 station swap'),
                         (1150, 'Ease toward weld'), (1370, 'Weld close-up'),
                         (1750, 'Ease back to overview'), (2010, 'Centered overview'),
                         (CLOSURE, 'Closure only | do not encode')):
        scene.timeline_markers.new(label, frame=frame)
    # Keep the complete source timeline editable; the render script selects the edit.
    scene.frame_start, scene.frame_end = 1, 2211
    scene.render.fps, scene.render.fps_base = 24, 1.0
    scene.render.filepath = '//loop-frames/frame_'
    scene.frame_set(START)
    bpy.ops.wm.save_as_mainfile(filepath=str(destination), compress=True)
    print(f'LOOP BUILT: {destination}; source {START}-{CLOSURE - STEP}/{STEP}; closure {CLOSURE}')


if __name__ == '__main__':
    arguments = sys.argv[sys.argv.index('--') + 1:]
    build(arguments[0], portrait='--portrait' in arguments[1:])
