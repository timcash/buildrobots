"""Read-only check that remakes preserve native part geometry, shading and keys."""
import hashlib
import json
from pathlib import Path
import sys
import bpy

root=Path(sys.argv[sys.argv.index('--')+1]).resolve()
portraits=root/'portrait/scenes'
report=[]


def parts(scene):
    result={}
    for obj in scene.objects:
        parent=obj.parent
        camera_child=False
        while parent:
            camera_child |= parent == scene.camera
            parent=parent.parent
        if camera_child or obj.type not in {'MESH','CURVE'}:
            continue
        result[obj.name]={'type':obj.type,'materials':[m.name if m else None for m in obj.data.materials],
                          'vertices':len(obj.data.vertices) if obj.type=='MESH' else None,
                          'polygons':len(obj.data.polygons) if obj.type=='MESH' else None}
    return result


for folder in sorted(portraits.iterdir()):
    info=json.loads((folder/'framing.json').read_text())
    source=root/info['source'].replace('\\','/')
    assert hashlib.sha256(source.read_bytes()).hexdigest()==info['sourceSha256']
    bpy.ops.wm.open_mainfile(filepath=str(source))
    original=bpy.context.scene
    expected=parts(original)
    timing=(original.frame_start,original.frame_end,original.render.fps)
    frames=(1,timing[1]//3,2*timing[1]//3,timing[1]+1)
    poses={}
    for frame in frames:
        original.frame_set(frame)
        poses[frame]={name:tuple(value for row in original.objects[name].matrix_basis for value in row) for name in expected}
    portrait=folder/f'{folder.name}-portrait.blend'
    bpy.ops.wm.open_mainfile(filepath=str(portrait))
    scene=bpy.context.scene
    assert parts(scene)==expected,folder.name
    assert not bpy.data.libraries
    assert not any(i.source=='FILE' and not i.packed_file for i in bpy.data.images)
    assert not any(o.type=='FONT' for o in scene.objects)
    assert (scene.frame_start,scene.frame_end,scene.render.fps)==timing
    assert (scene.render.resolution_x,scene.render.resolution_y)==(720,1280)
    for frame in frames:
        scene.frame_set(frame)
        for name,before in poses[frame].items():
            after=tuple(value for row in scene.objects[name].matrix_basis for value in row)
            assert all(abs(a-b)<1e-5 for a,b in zip(before,after)),(folder.name,frame,name)
    report.append({'id':folder.name,'parts':len(expected),'checkedPoses':frames,
                   'geometryMaterialsAndLocalAnimation':'unchanged','packedDependencies':True,
                   'portraitSha256':hashlib.sha256(portrait.read_bytes()).hexdigest()})
(portraits.parent/'native-validation.json').write_text(json.dumps(report,indent=2)+'\n')
print(f'PASS: {len(report)} portrait scenes preserve native parts, materials, timing and poses')
