"""Encode native master frames with Blender's bundled H264; optimize on Legion."""
import json
from pathlib import Path
import sys
import bpy

root = Path(sys.argv[sys.argv.index('--')+1])
for folder in sorted(root.iterdir()):
    if not folder.is_dir():
        continue
    info = json.loads((folder/'framing.json').read_text())
    total = info['frames']
    frames = [folder/'final'/f'frame_{i:04d}.png' for i in range(1,total+1)]
    assert all(f.is_file() for f in frames)
    output = folder/f'{folder.name}-portrait-master.mp4'
    assert not output.exists(), output
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.resolution_x, scene.render.resolution_y = 720,1280
    scene.render.resolution_percentage, scene.render.fps = 100,24
    scene.frame_start, scene.frame_end = 1,total
    scene.view_settings.view_transform = 'Standard'
    strip = scene.sequence_editor_create().strips.new_image('Native portrait frames',str(frames[0]),channel=1,frame_start=1)
    for frame in frames[1:]:
        strip.elements.append(frame.name)
    strip.frame_final_duration = total
    scene.render.use_sequencer = True
    scene.render.image_settings.media_type = 'VIDEO'
    scene.render.image_settings.file_format = 'FFMPEG'
    scene.render.ffmpeg.format = 'MPEG4'
    scene.render.ffmpeg.codec = 'H264'
    scene.render.ffmpeg.constant_rate_factor = 'HIGH'
    scene.render.ffmpeg.ffmpeg_preset = 'GOOD'
    scene.render.ffmpeg.audio_codec = 'NONE'
    scene.render.filepath = str(output.resolve())
    bpy.ops.render.render(animation=True)
    assert output.is_file() and output.stat().st_size > 10000
