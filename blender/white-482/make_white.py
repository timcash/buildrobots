"""Build white-background #482 scene variants. Run once per key with Blender:

blender -b --disable-autoexec --python-exit-code 1 --python make_white.py -- \
    --sources <checkout>/blender/buildrobots --out blender/buildrobots/white-482/scenes --key <key>

Each native source is opened read-only, verified against the audited SHA-256,
changed ONLY as listed below and saved as a NEW file (copy=True, never over the
source). A signature covering every object (type, parent, visibility, materials,
modifiers, constraints, object and data actions), evaluated world matrices and
evaluated geometry at several frames, every material/world node tree, lights,
camera and render settings is taken before and after. Differences are compared
as exact key tuples; anything outside the approved set fails. No object is
matched by a name substring.

  backplate        film is already transparent; remove only the #ebebeb Alpha Over
                   and route Render Layers Image (RGBA) straight to the output.
  ground-camera    exact 'Studio ground' (camera-only emission paper) is hidden
                   from camera rays; film transparency on.
  ground-hidden-camera  exact 'Studio ground' is invisible to camera rays,
                        preserving its material and indirect light; transparent film.

Rosie variants also disable camera visibility and shadow-catcher contribution
on their exact 'Studio | shadow receiver'. Other ray visibility and the native
material remain unchanged. This removes the studio floor at its source rather
than trimming, fading, or color-keying any rendered pixels.

Desktop component variants also remove their presentation overlays, because HTML
now owns all section text. Overlays are exactly the descendants of the scene
camera: every component build script parents captions, titles, phase rails and
callout leaders to the camera (SOURCE_EVIDENCE), while labels printed on the
hardware are parented to product parts and are kept. Each removed object is
inventoried with its parent chain. All variants write 8-bit straight-alpha RGBA PNG.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys

for _name in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'NUMEXPR_NUM_THREADS'):
    os.environ[_name] = '4'

import bpy
import numpy as np

HERE = Path(__file__).resolve().parent
EBEBEB = 0.8307698965072632
OUTPUT = ('PNG', 'RGBA', '8', 15)
MISSION_HFRAME_SHA = 'c6123e246bf1c4e5e015a140e220001fd1da3bc89a10112a5662d238f99f8b72'
DESKTOP = {'servomotor': 'backplate', 'reducer': 'backplate', 'ethercat-servo-drive': 'backplate',
           'industrial-camera': 'backplate', 'industrial-fiber-laser': 'backplate',
           'ai-chips': 'ground-camera', 'batteries': 'ground-camera',
           'rosie': 'backplate', 'rosie-tasks': 'backplate'}
# Where each build script attaches its presentation overlay to the camera.
SOURCE_EVIDENCE = {
    'servomotor': 'components/servomotor/create_scene.py:184 callout root added with parent=camera; '
                  ':189 label text and :196 leader are children of that root',
    'reducer': "components/reducer/create_scene.py:315 add('Camera graphics', None, camera); text_line() children",
    'ethercat-servo-drive': "components/ethercat-servo-drive/create_scene.py:306 empty('Camera-space captions', camera); "
                            ':316-337 titles, phase markers and captions',
    'industrial-camera': "components/industrial-camera/create_scene.py:368 empty('Camera-space phase captions', camera)",
    'industrial-fiber-laser': "components/industrial-fiber-laser/create_scene.py:326 empty('Screen-aligned phase "
                              "labels', camera); :339-346 rails, step labels, captions",
    'ai-chips': 'components/ai-chips/create_ai_chips.py:374 label(..., stage, camera); create_scene.py:53 '
                'captions are FONT objects whose parent is scene.camera',
    'batteries': 'components/batteries/create_scene.py:278-296 label(..., stage, camera); hardware labels '
                 ':232 BMS (bms_root) and :249-250 BATTERY PACK / ILLUSTRATIVE ASSEMBLY (cover_root) are kept',
    'rosie': 'components/rosie/create_scene.py defines no camera overlay',
    'rosie-tasks': 'components/rosie-tasks/create_task_scene.py:289-298 camera_label() sets obj.parent = camera',
}


def scenes():
    """key -> (source relative to --sources, output relative to --out, mode, sha, removes overlays)."""
    audit = json.loads((HERE / 'audit/scene-audit.json').read_text())
    sha = {(x['id'], x['variant']): x['sha256'] for x in audit}
    table = {}
    for name, mode in DESKTOP.items():
        stem = 'ai-chips-loop' if name == 'ai-chips' else name
        table[f'{name}-desktop'] = (f'components/{name}/{stem}.blend', f'{name}/{name}-white.blend',
                                    mode, sha[(name, 'desktop')], True)
        table[f'{name}-portrait'] = (f'portrait/scenes/{name}/{name}-portrait.blend',
                                     f'{name}/{name}-portrait-white.blend', mode, sha[(name, 'portrait')], False)
    table['h-frame-desktop'] = ('components/h-frame/h-frame-loop.blend', 'h-frame/h-frame-loop-white.blend',
                                'ground-hidden-camera', sha[('h-frame', 'desktop')], False)
    table['h-frame-portrait'] = ('components/h-frame/h-frame-portrait.blend',
                                 'h-frame/h-frame-portrait-white.blend', 'ground-hidden-camera', sha[('h-frame', 'portrait')],
                                 False)
    # The mission keeps the preserved wide studio camera of the original scene.
    table['h-frame-mission'] = ('components/h-frame/h-frame.blend', 'h-frame/h-frame-mission-white.blend',
                                'ground-hidden-camera', MISSION_HFRAME_SHA, False)
    return table


def digest(value):
    return hashlib.sha256(repr(value).encode()).hexdigest()[:20]


def rounded(values, places=6):
    return tuple(round(float(v), places) for v in values)


def socket_values(node):
    out = {}
    for socket in node.inputs:
        value = getattr(socket, 'default_value', None)
        if value is None:
            continue
        try:
            value = rounded(value)
        except (TypeError, ValueError):
            value = value if isinstance(value, (str, int, float, bool)) else repr(value)
        out[socket.identifier] = (value, socket.is_linked)
    return out


def tree_signature(tree):
    if tree is None:
        return None
    nodes = sorted((n.name, n.bl_idname, digest(socket_values(n)),
                    digest([rounded(e.color) + (round(e.position, 6),) for e in n.color_ramp.elements])
                    if getattr(n, 'color_ramp', None) else None,
                    n.image.name if getattr(n, 'image', None) else None,
                    n.node_tree.name if getattr(n, 'node_tree', None) else None) for n in tree.nodes)
    links = sorted((l.from_node.name, l.from_socket.identifier, l.to_node.name, l.to_socket.identifier)
                   for l in tree.links)
    return digest((nodes, links))


def action_signature(owner):
    action = owner.animation_data.action if owner and owner.animation_data else None
    drivers = [(d.data_path, d.array_index, d.driver.expression) for d in owner.animation_data.drivers] \
        if owner and owner.animation_data else []
    if action is None:
        return digest(drivers) if drivers else None
    # Blender 5 slotted actions keep F-curves in layer/strip channel bags.
    curves = [f for layer in action.layers for strip in layer.strips
              for bag in strip.channelbags for f in bag.fcurves]
    return digest((action.name, drivers, [(f.data_path, f.array_index, [rounded(k.co) for k in f.keyframe_points])
                                         for f in curves]))


def compositor(scene):
    return scene.compositing_node_group


def geometry_digest(evaluated):
    mesh = evaluated.to_mesh()
    if mesh is None:
        return ('no-evaluated-mesh', evaluated.type)
    try:
        points = np.empty(len(mesh.vertices) * 3, np.float32)
        mesh.vertices.foreach_get('co', points)
        return (len(mesh.vertices), len(mesh.polygons),
                hashlib.sha256(np.round(points, 5).tobytes()).hexdigest()[:20])
    finally:
        evaluated.to_mesh_clear()


def authored_geometry(obj):
    if obj.type == 'MESH':
        points = np.empty(len(obj.data.vertices) * 3, np.float32)
        obj.data.vertices.foreach_get('co', points)
        return (len(obj.data.vertices), len(obj.data.polygons), hashlib.sha256(points.tobytes()).hexdigest())
    if obj.type in {'CURVE', 'SURFACE'}:
        return digest([(s.type, s.use_cyclic_u,
                        [rounded(p.co) for p in s.points],
                        [(rounded(p.co), rounded(p.handle_left), rounded(p.handle_right)) for p in s.bezier_points])
                       for s in obj.data.splines])
    return None


def sample_frames(scene):
    start, end = scene.frame_start, scene.frame_end
    frames = {start, start + (end - start) // 4, (start + end) // 2, start + 3 * (end - start) // 4, end + 1}
    if 'Loop source start' in scene:   # H-frame production interval and closure
        frames |= {1018, 1570, 2122, 2124}
    if end >= 1697:                     # mission cadence samples of the original wide edit
        frames |= {601, 1149, 1697}
    return sorted(frames)


def signature(scene, exclude=frozenset()):
    """Nested dict; objects in `exclude` and data used only by them are left out."""
    kept = [o for o in sorted(scene.objects, key=lambda o: o.name) if o.name not in exclude]
    objects = {}
    for obj in kept:
        entry = {'type': obj.type, 'parent': obj.parent.name if obj.parent else None,
                 'parent_type': obj.parent_type, 'hide_render': obj.hide_render, 'holdout': obj.is_holdout,
                 'shadow_catcher': obj.is_shadow_catcher,
                 'visible': {k: getattr(obj, 'visible_' + k) for k in
                             ('camera', 'diffuse', 'glossy', 'transmission', 'volume_scatter', 'shadow')},
                 'materials': tuple(s.material.name if s.material else None for s in obj.material_slots),
                 'modifiers': tuple((m.name, m.type, m.show_render) for m in obj.modifiers),
                 'constraints': tuple((c.name, c.type, getattr(getattr(c, 'target', None), 'name', None))
                                      for c in obj.constraints),
                 'action': action_signature(obj),
                 'authored_geometry': authored_geometry(obj),
                 'authored_transform': (rounded(obj.location), rounded(obj.rotation_euler),
                                        rounded(obj.rotation_quaternion), rounded(obj.scale)),
                 'data_action': action_signature(obj.data) if obj.data is not None else None}
        if obj.type == 'LIGHT':
            d = obj.data
            entry['light'] = (d.type, round(d.energy, 6), rounded(d.color), round(d.shadow_soft_size, 6),
                              round(getattr(d, 'size', 0), 6), round(getattr(d, 'size_y', 0), 6),
                              tree_signature(d.node_tree) if d.node_tree else None)
        if obj.type == 'CAMERA':
            d = obj.data
            entry['camera'] = (d.type, round(d.ortho_scale, 6), round(d.lens, 6), round(d.shift_x, 6),
                               round(d.shift_y, 6), round(d.clip_start, 6), round(d.clip_end, 6), d.sensor_fit)
        if obj.type == 'FONT':
            entry['text'] = (obj.data.body, obj.data.font.name if obj.data.font else None, round(obj.data.size, 6))
        objects[obj.name] = entry
    poses = {}
    current = scene.frame_current
    for frame in sample_frames(scene):
        scene.frame_set(frame)
        depsgraph = bpy.context.evaluated_depsgraph_get()
        pose = {}
        for obj in kept:
            evaluated = obj.evaluated_get(depsgraph)
            value = [[round(v, 5) for v in row] for row in evaluated.matrix_world]
            visible = (evaluated.hide_render, evaluated.visible_camera)
            geometry = geometry_digest(evaluated) if obj.type in {'MESH', 'CURVE', 'FONT', 'SURFACE', 'META'} else None
            # Blender does not evaluate world transforms of render-hidden curves until
            # they first become visible. Their authored transforms/actions remain
            # checked above, and visible sample poses are compared normally.
            if evaluated.hide_render:
                value = 'render-hidden'
                geometry = 'render-hidden; authored geometry checked'
            pose[obj.name] = (value, visible, geometry)
        poses[frame] = pose
    scene.frame_set(current)
    used = {s.material for o in kept for s in o.material_slots if s.material}
    materials = {m.name: tree_signature(m.node_tree) if m.node_tree else digest(rounded(m.diffuse_color))
                 for m in used}
    fonts = {o.data.font for o in kept if o.type == 'FONT' and o.data.font}
    r, c, i = scene.render, scene.cycles, scene.render.image_settings
    render = {'resolution': (r.resolution_x, r.resolution_y, r.resolution_percentage,
                             r.pixel_aspect_x, r.pixel_aspect_y),
              'fps': (r.fps, round(r.fps_base, 9)), 'frames': (scene.frame_start, scene.frame_end, scene.frame_step),
              'engine': r.engine, 'samples': c.samples, 'denoise': (c.use_denoising, c.denoiser),
              'bounces': (c.max_bounces, c.diffuse_bounces, c.glossy_bounces, c.transmission_bounces),
              'view': (scene.view_settings.view_transform, scene.view_settings.look,
                       round(scene.view_settings.exposure, 6), round(scene.view_settings.gamma, 6),
                       scene.display_settings.display_device),
              'camera': scene.camera.name, 'world': scene.world.name if scene.world else None,
              'world_tree': tree_signature(scene.world.node_tree) if scene.world and scene.world.node_tree else None,
              'film_transparent': r.film_transparent, 'transparent_glass': c.film_transparent_glass,
              'output': (i.file_format, i.color_mode, i.color_depth, i.compression),
              'compositor': tree_signature(compositor(scene)), 'use_compositing': r.use_compositing}
    return {'objects': objects, 'poses': poses, 'materials': materials, 'render': render,
            'fonts': sorted((f.name, f.packed_file is not None or f.filepath == '<builtin>') for f in fonts),
            'markers': sorted((m.name, m.frame) for m in scene.timeline_markers),
            'props': digest(sorted((k, repr(scene[k])) for k in scene.keys() if not k.startswith('white_482')))}


def flatten(value, prefix=()):
    if isinstance(value, dict):
        out = {}
        for k, v in value.items():
            out.update(flatten(v, prefix + (k,)))
        return out
    return {prefix: value}


def overlays(scene):
    """Every descendant of the scene camera, with its chain to the camera."""
    found = {}
    for obj in scene.objects:
        chain, node = [], obj.parent
        while node is not None:
            chain.append(node.name)
            if node == scene.camera:
                found[obj.name] = {'type': obj.type, 'chain': chain,
                                   'text': obj.data.body if obj.type == 'FONT' else None}
                break
            node = node.parent
    for name, item in found.items():
        assert item['type'] in {'FONT', 'CURVE', 'MESH', 'EMPTY'}, (name, item['type'])
    return found


def remove_backplate(scene):
    assert scene.render.film_transparent, 'backplate mode expects existing film transparency'
    tree = compositor(scene)
    assert tree is not None, 'no compositor node group'
    kinds = sorted(n.bl_idname for n in tree.nodes)
    assert kinds == ['CompositorNodeAlphaOver', 'CompositorNodeRLayers', 'NodeGroupOutput'], kinds
    over = next(n for n in tree.nodes if n.bl_idname == 'CompositorNodeAlphaOver')
    layers = next(n for n in tree.nodes if n.bl_idname == 'CompositorNodeRLayers')
    output = next(n for n in tree.nodes if n.bl_idname == 'NodeGroupOutput')
    background = over.inputs['Background']
    assert not background.is_linked and all(abs(v - EBEBEB) < 1e-6 for v in background.default_value[:3])
    foreground = over.inputs['Foreground']
    assert foreground.is_linked and foreground.links[0].from_node == layers
    assert foreground.links[0].from_socket.identifier == 'Image'
    assert len(tree.links) == 2
    tree.nodes.remove(over)
    tree.links.new(layers.outputs['Image'], output.inputs[0])
    return {('render', 'compositor'), ('render', 'output')}


def studio_ground(scene):
    # Exact name only; 'Ground mounting face' and 'Recessed deck floor' are real equipment.
    obj = scene.objects.get('Studio ground')
    assert obj is not None and obj.name == 'Studio ground', 'exact Studio ground missing'
    return obj


def hide_ground(scene):
    obj = studio_ground(scene)
    assert obj.visible_camera and not (obj.visible_diffuse or obj.visible_glossy or obj.visible_shadow)
    assert compositor(scene) is None or not compositor(scene).nodes, 'unexpected compositor'
    obj.visible_camera = False
    scene.render.film_transparent = True
    return {('objects', 'Studio ground', 'visible', 'camera'), ('render', 'film_transparent'), ('render', 'output')} | \
        {('poses', f, 'Studio ground') for f in sample_frames(scene)}


def catch_ground(scene):
    obj = studio_ground(scene)
    assert not obj.is_shadow_catcher and not scene.render.film_transparent
    assert compositor(scene) is None or not compositor(scene).nodes, 'unexpected compositor'
    obj.visible_camera = False
    scene.render.film_transparent = True
    return {('objects', 'Studio ground', 'visible', 'camera'), ('render', 'film_transparent'), ('render', 'output')} | \
        {('poses', f, 'Studio ground') for f in sample_frames(scene)}


def hide_shadow_receiver(scene):
    obj = scene.objects.get('Studio | shadow receiver')
    assert obj is not None and obj.is_shadow_catcher and obj.visible_camera
    obj.visible_camera = False
    obj.is_shadow_catcher = False
    return {('objects', obj.name, 'visible', 'camera'), ('objects', obj.name, 'shadow_catcher')} | \
        {('poses', f, obj.name) for f in sample_frames(scene)}


def check_result(scene, mode):
    """The approved values themselves, not just which keys changed."""
    assert scene.render.film_transparent
    assert tuple(getattr(scene.render.image_settings, k) for k in
                 ('file_format', 'color_mode', 'color_depth', 'compression')) == OUTPUT
    if mode == 'backplate':
        tree = compositor(scene)
        assert sorted(n.bl_idname for n in tree.nodes) == ['CompositorNodeRLayers', 'NodeGroupOutput']
        assert [(l.from_node.bl_idname, l.from_socket.identifier, l.to_node.bl_idname) for l in tree.links] == \
            [('CompositorNodeRLayers', 'Image', 'NodeGroupOutput')]
    else:
        ground = studio_ground(scene)
        if mode == 'ground-camera':
            assert not ground.visible_camera and not ground.is_shadow_catcher
        else:
            assert not ground.is_shadow_catcher and not ground.visible_camera
    receiver = scene.objects.get('Studio | shadow receiver')
    if receiver is not None:
        assert not receiver.is_shadow_catcher and not receiver.visible_camera
    for name in ('Ground mounting face', 'Recessed deck floor'):
        if name in bpy.data.objects:
            assert name in scene.objects, f'{name} must remain'


def portable():
    assert not bpy.data.libraries, 'linked libraries'
    for image in bpy.data.images:
        if image.users and image.source in {'FILE', 'SEQUENCE', 'MOVIE', 'TILED'}:
            assert image.packed_file is not None, f'unpacked image {image.name}'
    for font in bpy.data.fonts:
        if font.users:
            assert font.packed_file is not None or font.filepath == '<builtin>', f'unpacked font {font.name}'


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--sources', type=Path, required=True)
    p.add_argument('--out', type=Path, required=True)
    p.add_argument('--key', required=True, choices=sorted(scenes()))
    a = p.parse_args(sys.argv[sys.argv.index('--') + 1:])
    relative, target_relative, mode, expected, strip = scenes()[a.key]
    source = (a.sources / relative).resolve()
    target = (a.out / target_relative).resolve()
    assert sha(source) == expected, f'{relative} does not match audit'
    assert not target.exists(), f'refusing to overwrite {target}'
    bpy.ops.wm.open_mainfile(filepath=str(source), load_ui=False)
    scene = bpy.context.scene
    attached = overlays(scene)
    removed = attached if strip else {}
    # Removed overlays (and data only they use) are excluded from the reference.
    before = flatten(signature(scene, frozenset(removed)))
    for name in removed:
        bpy.data.objects.remove(bpy.data.objects[name], do_unlink=True)
    allowed = {'backplate': remove_backplate, 'ground-camera': hide_ground,
               'ground-hidden-camera': catch_ground}[mode](scene)
    if a.key.rsplit('-', 1)[0] in {'rosie', 'rosie-tasks'}:
        allowed |= hide_shadow_receiver(scene)
    settings = scene.render.image_settings
    settings.file_format, settings.color_mode, settings.color_depth, settings.compression = OUTPUT
    after = flatten(signature(scene))
    changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k))
    unexpected = [k for k in changed if k not in allowed]
    assert not unexpected, f'unapproved changes: {[(k, before.get(k), after.get(k)) for k in unexpected[:8]]}'
    check_result(scene, mode)
    labels = sorted((o.name, o.data.body, o.parent.name if o.parent else None)
                    for o in scene.objects if o.type == 'FONT')
    scene['white_482_source'] = relative
    scene['white_482_source_sha256'] = expected
    scene['white_482_mode'] = mode
    target.parent.mkdir(parents=True, exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(target), compress=True, copy=True)
    # Reopen the saved copy: it must load, be portable and match what was checked.
    bpy.ops.wm.open_mainfile(filepath=str(target), load_ui=False)
    scene = bpy.context.scene
    portable()
    check_result(scene, mode)
    saved = flatten(signature(scene))
    drift = sorted(k for k in set(saved) | set(after) if saved.get(k) != after.get(k))
    assert not drift, f'saved scene differs: {drift[:20]}'
    assert not overlays(scene) or not strip, 'overlay survived'
    assert sha(source) == expected, 'source changed'
    report = {'key': a.key, 'mode': mode, 'source': relative, 'sourceSha256': expected, 'sourceUnchanged': True,
              'scene': target_relative, 'sceneSha256': sha(target), 'bytes': target.stat().st_size,
              'approvedChanges': sorted('/'.join(map(str, k)) for k in allowed),
              'changed': ['/'.join(map(str, k)) for k in changed],
              'checkedKeys': len(before), 'checkedFrames': sample_frames(scene),
              'objectsBefore': len(removed) + len(scene.objects), 'objectsAfter': len(scene.objects),
              'removedOverlays': [{'name': n, **v} for n, v in sorted(removed.items())],
              'overlayEvidence': SOURCE_EVIDENCE.get(a.key.rsplit('-', 1)[0]) if strip else None,
              'cameraAttachedKept': sorted(attached) if not strip else [],
              'remainingLabels': [{'name': n, 'text': t, 'parent': p} for n, t, p in labels],
              'portable': True, 'reopened': True, 'status': 'PASS'}
    (target.parent / f'{a.key}-preservation.json').write_text(json.dumps(report, indent=2) + '\n', newline='\n')
    print('WHITE SCENE PASS', a.key, report['sceneSha256'], f"removed={len(removed)} changed={len(changed)}")


if __name__ == '__main__':
    main()
