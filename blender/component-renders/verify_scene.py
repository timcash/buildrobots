"""Blender-only structural, animation and framing checks. Does not render pixels."""
import argparse
import json
from pathlib import Path
import sys

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector


def snapshot(scene, frame):
    scene.frame_set(frame)
    bpy.context.view_layer.update()
    objects = {obj.name: [round(float(v), 6) for row in obj.matrix_world for v in row]
               for obj in scene.objects if not obj.hide_render}
    emissions = {}
    for mat in bpy.data.materials:
        if mat.use_nodes:
            shader = mat.node_tree.nodes.get('Principled BSDF')
            if shader:
                emissions[mat.name] = round(shader.inputs['Emission Strength'].default_value, 6)
    return objects, emissions


def verify(output):
    scene = bpy.context.scene
    assert (scene.render.resolution_x,scene.render.resolution_y,scene.render.resolution_percentage) == (1280,1024,100)
    assert (scene.frame_start,scene.frame_end,scene.render.fps,scene.render.fps_base) == (1,240,24,1)
    assert scene.camera and scene.render.engine == 'CYCLES'
    assert scene.get('render_host_required') == 'build-1'
    assert not bpy.data.libraries, 'Unexpected linked external library'
    assert all(image.packed_file or image.source in ('GENERATED','VIEWER') for image in bpy.data.images)
    assert all(font.filepath == '<builtin>' or font.packed_file or font.users == 0 for font in bpy.data.fonts), 'Unpacked font dependency'
    assert snapshot(scene,1) == snapshot(scene,241), 'Visible object, camera or highlight jumps at seam'
    assert snapshot(scene,1) != snapshot(scene,90), 'No visible scene motion'
    parts = [obj for obj in scene.objects if obj.type == 'MESH' and obj.name != 'Studio ground']
    assert len(parts) > 60, 'Missing component geometry'
    extrema = [1,1,0,0]
    # Frame-by-frame verification includes caption transitions and both sides of the seam.
    for frame in range(1,242):
        scene.frame_set(frame)
        bpy.context.view_layer.update()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        for obj in parts + [obj for obj in scene.objects if obj.type == 'FONT' and obj.parent == scene.camera]:
            if obj.hide_render:
                continue
            evaluated = obj.evaluated_get(depsgraph)
            for corner in evaluated.bound_box:
                point = world_to_camera_view(scene,scene.camera,evaluated.matrix_world @ Vector(corner))
                low_y = .20 if obj in parts else .01
                assert .01 < point.x < .99 and low_y < point.y < .985 and point.z > 0, (frame,obj.name,tuple(point))
                extrema = [min(extrema[0],point.x),min(extrema[1],point.y),max(extrema[2],point.x),max(extrema[3],point.y)]
    report = {'status':'passed','scene':Path(bpy.data.filepath).name,'blender':bpy.app.version_string,
              'resolution':[1280,1024],'fps':24,'frames':240,'closure_frame':241,
              'mesh_objects':len(parts),'packed_fonts':sum(bool(font.packed_file) for font in bpy.data.fonts),
              'normalized_framing_extrema':extrema,'checks':['packed dependencies','visible motion','structural seam','all-frame model and caption framing'],
              'pixels_rendered':False,'pixel_validation':'pending build-1 rendering'}
    scene.frame_set(1)
    if output:
        output.parent.mkdir(parents=True,exist_ok=True)
        output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(report,indent=2))


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--report',type=Path)
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    verify(args.report)
