"""Render on build-1 only. PNG masters plus a closure frame for pixel comparison."""
import argparse
import json
from pathlib import Path
import socket
import sys

import bpy


if __name__ == '__main__':
    host=socket.gethostname().lower().split('.')[0]
    if host != 'build-1':
        raise RuntimeError(f'Refusing render on {host}; required host is build-1')
    parser=argparse.ArgumentParser()
    parser.add_argument('--frames-dir',type=Path,required=True)
    parser.add_argument('--mode',choices=('preview','final'),required=True)
    parser.add_argument('--device',choices=('CPU','OPTIX'),default='CPU')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:])
    scene=bpy.context.scene
    if scene.get('render_host_required') != 'build-1':
        raise RuntimeError('Scene lacks build-1 provenance guard')
    args.frames_dir.mkdir(parents=True,exist_ok=False)
    scene.render.resolution_percentage=50 if args.mode == 'preview' else 100
    scene.cycles.samples=12 if args.mode == 'preview' else 32
    devices=[]
    if args.device == 'OPTIX':
        preferences=bpy.context.preferences.addons['cycles'].preferences
        preferences.compute_device_type='OPTIX'
        preferences.get_devices()
        for device in preferences.devices:
            device.use=device.type == 'OPTIX'
            if device.use:
                devices.append(device.name)
        if not devices:
            raise RuntimeError('No OPTIX device; refusing silent fallback')
        scene.cycles.device='GPU'
    else:
        scene.cycles.device='CPU'
    frames=(1,65,90,120,160,200,240,241) if args.mode == 'preview' else range(1,242)
    for frame in frames:
        scene.frame_set(frame)
        scene.render.filepath=str(args.frames_dir / f'frame_{frame:04d}.png')
        bpy.ops.render.render(write_still=True)
    (args.frames_dir/'render-provenance.json').write_text(json.dumps({
        'host':host,'blender':bpy.app.version_string,'scene':str(Path(bpy.data.filepath)),
        'mode':args.mode,'device':scene.cycles.device,'compute_backend':args.device,'devices':devices,'samples':scene.cycles.samples,
        'frames':list(frames),'resolution_percentage':scene.render.resolution_percentage},indent=2)+'\n',encoding='utf-8')
