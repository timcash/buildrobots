"""Encode master PNGs with Blender's bundled FFmpeg on build-1; no install needed."""
import argparse
import json
from pathlib import Path
import socket
import sys

import bpy

if socket.gethostname().lower().split('.')[0] != 'build-1':
    raise RuntimeError('Encoding is restricted to build-1')
parser=argparse.ArgumentParser()
parser.add_argument('--frames-dir',type=Path,required=True)
parser.add_argument('--output',type=Path,required=True)
args=parser.parse_args(sys.argv[sys.argv.index('--')+1:])
if args.output.exists():
    raise FileExistsError(args.output)
assert bpy.app.build_options.codec_ffmpeg,'Blender lacks bundled FFmpeg'
frames=[args.frames_dir/f'frame_{frame:04d}.png' for frame in range(1,241)]
assert all(frame.is_file() for frame in frames),'Missing master PNG'
bpy.ops.wm.read_factory_settings(use_empty=True)
scene=bpy.context.scene
scene.render.resolution_x,scene.render.resolution_y=1280,1024
scene.render.resolution_percentage,scene.render.fps=100,24
scene.frame_start,scene.frame_end=1,240
scene.view_settings.view_transform='Standard'
editor=scene.sequence_editor_create()
strip=editor.strips.new_image('Rendered PNG masters',str(frames[0]),channel=1,frame_start=1)
for frame in frames[1:]:
    strip.elements.append(frame.name)
strip.frame_final_duration=240
scene.render.use_sequencer=True
scene.render.image_settings.media_type='VIDEO'
scene.render.image_settings.file_format='FFMPEG'
scene.render.ffmpeg.format='MPEG4'
scene.render.ffmpeg.codec='H264'
scene.render.ffmpeg.constant_rate_factor='HIGH'
scene.render.ffmpeg.ffmpeg_preset='GOOD'
scene.render.ffmpeg.audio_codec='NONE'
scene.render.filepath=str(args.output.resolve())
bpy.ops.render.render(animation=True)
assert args.output.is_file() and args.output.stat().st_size>10000,'Encoded output missing'
(args.output.parent/'encode-provenance.json').write_text(json.dumps({
    'host':socket.gethostname(),'blender':bpy.app.version_string,'encoder':'Blender bundled FFmpeg / H264',
    'constant_rate_factor':'HIGH','fps':24,'frames':240,'resolution':[1280,1024],
    'output':args.output.name,'bytes':args.output.stat().st_size},indent=2)+'\n',encoding='utf-8')
