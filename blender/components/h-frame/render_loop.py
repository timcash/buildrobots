"""Render isolated previews or PNG masters; never render as part of a test.

Requires an unused output folder unless --resume is explicit. Defaults to CPU;
OPTIX must be explicit. Resume validates existing PNG headers and skips them.
The preview includes the weld, both easing transitions, J9 and the seam.
"""

import argparse
import json
from pathlib import Path
import platform
import socket
import struct
import sys
import time

import bpy

p = argparse.ArgumentParser()
p.add_argument('--output', required=True)
p.add_argument('--mode', choices=('preview', 'final'), default='preview')
p.add_argument('--device', choices=('CPU', 'OPTIX'), default='CPU')
p.add_argument('--threads', type=int, default=4)
p.add_argument('--resume', action='store_true')
p.add_argument('--frames', help='Optional comma-separated source frames for targeted QA')
args = p.parse_args(sys.argv[sys.argv.index('--') + 1:])
output = Path(args.output).resolve()
output.mkdir(parents=True, exist_ok=args.resume)
scene = bpy.context.scene
assert scene['Loop source start'] == 1018 and scene['Loop source closure'] == 2124
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
if args.device == 'OPTIX':
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = 'OPTIX'
    prefs.get_devices()
    gpus = [d for d in prefs.devices if d.type == 'OPTIX']
    if not gpus:
        raise RuntimeError('OPTIX requested but unavailable')
    for device in prefs.devices:
        device.use = device in gpus
    scene.cycles.device = 'GPU'
scene.render.threads_mode = 'FIXED'
scene.render.threads = args.threads
scene.cycles.samples = 8 if args.mode == 'preview' else 32
scene.cycles.use_denoising = True
scene.render.resolution_percentage = 50 if args.mode == 'preview' else 100
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGB'
frames = ([1018, 1028, 1070, 1110, 1260, 1370, 1450, 1630, 1750, 1880, 2010, 2122, 2124]
          if args.mode == 'preview' else list(range(1018, 2125, 2)))
if args.frames:
    frames = [int(value) for value in args.frames.split(',')]
    assert all(1018 <= frame <= 2124 for frame in frames)
dimensions = [int(scene.render.resolution_x*scene.render.resolution_percentage/100),
              int(scene.render.resolution_y*scene.render.resolution_percentage/100)]
started = time.time()
rendered, reused = [], []
for frame in frames:
    destination = output / f'frame_{frame:04d}.png'
    if destination.exists():
        assert args.resume, f'Refusing to replace {destination}'
        header = destination.read_bytes()[:24]
        assert header[:8] == b'\x89PNG\r\n\x1a\n'
        assert list(struct.unpack('>II', header[16:24])) == dimensions
        reused.append(frame)
        continue
    scene.frame_set(frame)
    scene.render.filepath = str(destination)
    bpy.ops.render.render(write_still=True)
    rendered.append(frame)
report = dict(scene=bpy.data.filepath, host=socket.gethostname(), platform=platform.platform(),
              blender=bpy.app.version_string, mode=args.mode, device=args.device,
              samples=scene.cycles.samples, frames=frames, seconds=time.time()-started,
              dimensions=dimensions, rendered=rendered, reused=reused,
              threads=args.threads, denoising=scene.cycles.use_denoising)
report_path = output / 'render-provenance.json'
if report_path.exists():
    report_path = output / f'render-provenance-{time.time_ns()}.json'
report_path.write_text(json.dumps(report, indent=2)+'\n')
print(f'RENDER COMPLETE: {len(rendered)} new, {len(reused)} reused, {time.time()-started:.1f}s', flush=True)
