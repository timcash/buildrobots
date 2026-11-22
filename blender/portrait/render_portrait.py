"""Native mobile remakes; run with Blender --background --python (never touches originals).

prepare opens each packed source, fits its animated geometry to a 9:16 camera and
saves a separate editable scene. preview/final render those scenes on an explicit
Cycles device. The bottom 38% is reserved for accessible HTML, not baked text.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Matrix, Vector

IDS = ('servomotor', 'reducer', 'ethercat-servo-drive', 'industrial-camera',
       'industrial-fiber-laser', 'ai-chips', 'batteries', 'rosie', 'rosie-tasks')


def geometry(scene):
    # Captions are replaced by HTML. Camera-parented callout lines belong to the
    # old landscape typography too; retain every actual part, tool and effect.
    result, typography = [], []
    for obj in list(scene.objects):
        parents, node = [], obj.parent
        while node:
            parents.append(node)
            node = node.parent
        if obj.type == 'FONT' or any(p == scene.camera for p in parents):
            typography.append(obj)
            continue
        if obj.type not in {'MESH', 'CURVE'}:
            continue
        if any(word in obj.name.lower() for word in ('ground', 'contact shadow', 'shadow receiver')):
            continue
        if 'floor' in obj.name.lower() and not obj.name.startswith('Floor |'):
            continue
        result.append(obj)
    for obj in typography:
        bpy.data.objects.remove(obj, do_unlink=True)
    return result


def drawable(obj):
    # Blender reports a default two-unit bounding cube for an empty trimmed
    # curve. It is not visible geometry (e.g. an inactive joint-axis highlight).
    return not obj.hide_render and not (obj.type == 'CURVE' and
        obj.data.bevel_factor_end <= obj.data.bevel_factor_start)


def corners(evaluated):
    if evaluated.type != 'CURVE':
        return [Vector(c) for c in evaluated.bound_box]
    # An almost-zero trimmed highlight can still have Blender's placeholder
    # bounds. Bound the tessellated visible curve instead.
    mesh = evaluated.to_mesh()
    points = [v.co.copy() for v in mesh.vertices]
    evaluated.to_mesh_clear()
    return points


def prepare(source_root, out, name):
    filename = 'ai-chips-loop' if name == 'ai-chips' else name
    source = source_root / 'components' / name / f'{filename}.blend'
    bpy.ops.wm.open_mainfile(filepath=str(source.resolve()))
    scene = bpy.context.scene
    scene.frame_set(1)
    camera = scene.camera
    camera.animation_data_clear()
    camera.data.animation_data_clear()
    camera.delta_location = (0, 0, 0)
    camera.delta_rotation_euler = (0, 0, 0)
    camera.delta_scale = (1, 1, 1)
    assert camera.data.type == 'ORTHO', name
    # Roll the long exploded servo into the vertical composition. Its geometry,
    # animation, materials and lights are unchanged.
    if name == 'servomotor':
        camera.rotation_euler = (camera.rotation_euler.to_matrix() @
                                 Matrix.Rotation(math.radians(-48), 3, 'Z')).to_euler()
    scene.render.resolution_x, scene.render.resolution_y = 720, 1280
    scene.render.resolution_percentage = 100
    scene.render.pixel_aspect_x = scene.render.pixel_aspect_y = 1
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.image_settings.compression = 20
    scene.render.use_file_extension = True
    scene.cycles.samples = 16
    scene.cycles.use_denoising = True
    scene.render.threads_mode = 'AUTO'
    # Stack three complete workstations in camera space, instead of squeezing
    # the original panoramic row or cutting away two operations.
    if name == 'rosie-tasks':
        rotation = camera.rotation_euler.to_matrix()
        right, up = rotation @ Vector((1, 0, 0)), rotation @ Vector((0, 1, 0))
        # Move along the studio floor, not through it: projected vertical
        # separation keeps all three stations above the shadow receiver.
        ground_up = Vector((up.x, up.y, 0)) / (up.x**2 + up.y**2)
        for i, title in enumerate(('Painting', 'Cutting', 'Welding')):
            station = scene.objects[f'{title} station']
            station.location = right * ((i % 2) * .35) + ground_up * ((1-i) * 1.8)
    model = geometry(scene)
    bpy.context.view_layer.update()
    rotation = camera.rotation_euler.to_matrix()
    inverse = rotation.transposed()
    bounds = [math.inf, -math.inf, math.inf, -math.inf]
    # Evaluate EVERY frame, including the closure frame: exploded poses, sparks
    # and articulated tools must fit, not just the opening poster.
    for frame in range(scene.frame_start, scene.frame_end + 2):
        scene.frame_set(frame)
        for obj in model:
            if not drawable(obj):
                continue
            evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
            for corner in corners(evaluated):
                point = inverse @ (evaluated.matrix_world @ corner)
                bounds = [min(bounds[0], point.x), max(bounds[1], point.x),
                          min(bounds[2], point.y), max(bounds[3], point.y)]
    xmin, xmax, ymin, ymax = bounds
    # Blender's portrait orthographic scale is the VERTICAL size. Models stay
    # in x=.06..94, y=.40..94, leaving breathing room above the HUD.
    height = max((xmax-xmin) / (.88 * 9/16), (ymax-ymin) / .54)
    camera.data.ortho_scale = height
    position = inverse @ camera.location
    position.x = (xmin+xmax) / 2
    position.y = (ymin+ymax) / 2 - height * .17
    camera.location = rotation @ position
    scene['mobile_source'] = source.relative_to(source_root).as_posix()
    scene['mobile_source_sha256'] = hashlib.sha256(source.read_bytes()).hexdigest()
    scene['mobile_hud_clear_below'] = .40
    scene.frame_set(1)
    scene.render.filepath = '//frames/frame_'
    # Verify the camera against the evaluated animated bounding boxes.
    extents = [1., 0., 1., 0.]
    for frame in range(scene.frame_start, scene.frame_end + 2):
        scene.frame_set(frame)
        for obj in model:
            if not drawable(obj):
                continue
            evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
            for corner in corners(evaluated):
                p = world_to_camera_view(scene, camera, evaluated.matrix_world @ corner)
                assert .045 < p.x < .955 and .385 < p.y < .955, (name, frame, obj.name, tuple(p))
                extents = [min(extents[0],p.x),max(extents[1],p.x),min(extents[2],p.y),max(extents[3],p.y)]
    target = out / name
    target.mkdir(parents=True, exist_ok=True)
    scene.frame_set(1)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str((target / f'{name}-portrait.blend').resolve()), compress=True)
    (target / 'framing.json').write_text(json.dumps({
        'id': name, 'source': scene['mobile_source'], 'sourceSha256': scene['mobile_source_sha256'],
        'width':720, 'height':1280, 'frames':scene.frame_end, 'fps':scene.render.fps,
        'checkedFrames':scene.frame_end+1, 'projectedBounds':extents,
        'hudClearBelow':.40, 'samples':16, 'renderer':'Cycles',
    }, indent=2) + '\n')


def render(out, name, phase, device):
    target = out / name
    bpy.ops.wm.open_mainfile(filepath=str((target / f'{name}-portrait.blend').resolve()))
    scene = bpy.context.scene
    if device == 'OPTIX':
        # This small sequential job can share the GPU with the coordinated
        # H-frame batches without competing for all host CPU threads.
        import ctypes
        if sys.platform == 'win32':
            ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x4000)
        prefs = bpy.context.preferences.addons['cycles'].preferences
        prefs.compute_device_type = 'OPTIX'
        prefs.get_devices()
        devices = [d for d in prefs.devices if d.type == 'OPTIX']
        assert devices, 'No OptiX GPU'
        for d in prefs.devices:
            d.use = d.type == 'OPTIX'
        scene.cycles.device = 'GPU'
        scene.cycles.denoiser = 'OPTIX'
        scene.render.threads_mode = 'FIXED'
        scene.render.threads = 4
    else:
        scene.cycles.device = 'CPU'
    frames = target / phase
    frames.mkdir(exist_ok=False)
    indices = [1, scene.frame_end//3, 2*scene.frame_end//3, scene.frame_end] if phase == 'preview' else range(1,scene.frame_end+2)
    for frame in indices:
        scene.frame_set(frame)
        scene.render.filepath = str((frames / f'frame_{frame:04d}.png').resolve())
        bpy.ops.render.render(write_still=True)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--root', type=Path, required=True)
    p.add_argument('--out', type=Path, required=True)
    p.add_argument('--phase', choices=('prepare','preview','final'), required=True)
    p.add_argument('--id', choices=(*IDS, 'all'), default='all')
    p.add_argument('--device', choices=('CPU','OPTIX'), default='CPU')
    args = p.parse_args(sys.argv[sys.argv.index('--')+1:])
    for name in IDS if args.id == 'all' else (args.id,):
        if args.phase == 'prepare':
            prepare(args.root, args.out, name)
        else:
            render(args.out, name, args.phase, args.device)
