"""Render white-482 RGBA PNG masters on build-1 (Blender --background --python).

blender -b --disable-autoexec --python-exit-code 1 --python render_white.py -- \
    --root <C:/amr-render/white-background-482-ID> --phase preview|final \
    [--worker 0 --workers 1] [--deadline 480] [--only key,key]

Renders the frame plan in plan.json (see plan.py). Each frame is written to a
temporary name and renamed only when complete, so a deadline exit or a lost SSH
session never leaves a partial master; the next call resumes. A frame is renamed
into place only after its RGBA PNG is verified (signature, IHDR, IEND), so
existing frame_*.png files are complete and are skipped, never replaced.
OptiX GPU, four fixed CPU threads, BelowNormal priority.
"""
import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import socket
import struct
import sys
import time

for _name in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'NUMEXPR_NUM_THREADS'):
    os.environ[_name] = '4'

import bpy


def complete_png(path, size):
    data = path.read_bytes()
    if data[:8] != b'\x89PNG\r\n\x1a\n' or data[12:16] != b'IHDR' or data[-8:-4] != b'IEND':
        return False
    width, height, depth, kind = struct.unpack('>IIBB', data[16:26])
    return [width, height] == size and depth == 8 and kind == 6


def configure(scene, job, phase):
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = 'OPTIX'
    prefs.get_devices()
    gpus = [d for d in prefs.devices if d.type == 'OPTIX']
    if not gpus:
        raise RuntimeError('OPTIX requested but unavailable')
    for device in prefs.devices:
        device.use = device in gpus
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'GPU'
    scene.render.threads_mode = 'FIXED'
    scene.render.threads = 4
    # Production sample counts and denoisers, exactly as the original renders.
    if job['samples'] is not None:
        scene.cycles.samples = job['samples']
    scene.cycles.use_denoising = True
    # Keep the source denoising algorithm; run it on the already-selected GPU.
    scene.cycles.denoising_use_gpu = True
    if job['denoiser']:
        scene.cycles.denoiser = job['denoiser']
    scene.render.resolution_percentage = 50 if phase == 'preview' and not job.get('fullPreview') else 100
    settings = scene.render.image_settings
    assert scene.render.film_transparent and settings.file_format == 'PNG'
    assert settings.color_mode == 'RGBA' and settings.color_depth == '8'
    return [scene.render.resolution_x * scene.render.resolution_percentage // 100,
            scene.render.resolution_y * scene.render.resolution_percentage // 100]


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--root', type=Path, required=True)
    p.add_argument('--phase', choices=('preview', 'final'), required=True)
    p.add_argument('--worker', type=int, default=0)
    p.add_argument('--workers', type=int, default=1, choices=(1, 2))
    p.add_argument('--deadline', type=float, default=480)
    p.add_argument('--only', default='')
    a = p.parse_args(sys.argv[sys.argv.index('--') + 1:])
    assert socket.gethostname().lower() == 'build-1', 'build-1 only'
    if sys.platform == 'win32':
        ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x4000)
    root = a.root.resolve()
    plan = json.loads((root / 'plan.json').read_text())
    only = set(filter(None, a.only.split(',')))
    started = time.time()
    log = (root / f'{a.phase}-worker{a.worker}.jsonl').open('a', encoding='utf-8')
    rendered = skipped = 0
    stopped = False
    for job in plan['jobs']:
        if only and job['key'] not in only:
            continue
        frames = job['preview'] if a.phase == 'preview' else job['final']
        frames = frames[a.worker::a.workers]
        out = root / a.phase / job['key']
        out.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.open_mainfile(filepath=str(root / 'scenes' / job['scene']), load_ui=False)
        scene = bpy.context.scene
        size = configure(scene, job, a.phase)
        identity = {'sceneSha256': hashlib.sha256((root / 'scenes' / job['scene']).read_bytes()).hexdigest(),
                    'scriptSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                    'key': job['key'], 'frames': job[a.phase], 'size': size, 'samples': scene.cycles.samples,
                    'denoiser': scene.cycles.denoiser, 'denoisingUseGpu': scene.cycles.denoising_use_gpu,
                    'device': 'OPTIX', 'blender': bpy.app.version_string}
        identity_hash = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
        todo = []
        for frame in frames:
            target = out / f'frame_{frame:04d}.png'
            if target.exists():
                receipt = target.with_suffix('.json')
                assert receipt.is_file() and complete_png(target, size), f'unverified existing frame: {target}'
                old = json.loads(receipt.read_text())
                assert old['identitySha256'] == identity_hash and old['frame'] == frame, f'stale render: {target}'
                assert old['sha256'] == hashlib.sha256(target.read_bytes()).hexdigest(), f'changed frame: {target}'
                skipped += 1
                continue
            todo.append(frame)
        if not todo:
            continue
        if time.time() - started > a.deadline:
            stopped = True
            break
        for frame in todo:
            if time.time() - started > a.deadline:
                stopped = True
                break
            target = out / f'frame_{frame:04d}.png'
            partial = out / f'partial_{frame:04d}_w{a.worker}.png'
            begin = time.time()
            scene.frame_set(frame)
            scene.render.filepath = str(partial)
            bpy.ops.render.render(write_still=True)
            assert complete_png(partial, size), f'incomplete RGBA PNG {partial}'
            partial_receipt = partial.with_suffix('.json')
            partial_receipt.write_text(json.dumps({'identitySha256': identity_hash,
                'identity': identity, 'frame': frame, 'sha256': hashlib.sha256(partial.read_bytes()).hexdigest()},
                sort_keys=True) + '\n', newline='\n')
            os.replace(partial_receipt, target.with_suffix('.json'))
            os.replace(partial, target)
            rendered += 1
            log.write(json.dumps({'key': job['key'], 'frame': frame, 'seconds': time.time() - begin,
                                  'size': size, 'samples': scene.cycles.samples,
                                  'denoiser': scene.cycles.denoiser, 'device': 'OPTIX',
                                  'denoisingUseGpu': scene.cycles.denoising_use_gpu,
                                  'blender': bpy.app.version_string, 'time': time.time()}) + '\n')
            log.flush()
        if stopped:
            break
    print(f'RENDER {"DEADLINE" if stopped else "DONE"}: {rendered} new, {skipped} existing, '
          f'{time.time() - started:.1f}s', flush=True)


if __name__ == '__main__':
    main()
