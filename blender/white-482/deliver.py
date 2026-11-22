"""Composite white-482 RGBA masters over exact #ffffff and encode web media (Legion).

python deliver.py encode --plan plan.json --frames <local final dir> --out <new dir> [--only key]
python deliver.py install --out <dir> --site buildrobots/v1     (after qa.py PASS + visual review)

Requires NumPy (Blender's bundled Python has it) and FFmpeg/FFprobe on PATH.
Compositing is straight-alpha "over" in display space, exactly what a browser
does with a transparent PNG on a white page: out = C*a + 255*(1-a). Alpha comes
only from the Blender render; no pixel is classified by color or brightness.
Encoder arguments follow the existing pipelines, with selected small-rendition
CRF improvements recorded in encoding-overrides.json. Every FFmpeg decode/encode
is capped at 4 threads (the H-frame encoders previously used 6):
  desktop master          component READMEs (x264 CRF 17, yuv420p, fast-start)
  small/large + posters   buildrobots/v1/scripts/encode-components.mjs
  portrait + poster       blender/buildrobots/portrait/optimize.py
  H-frame loop/renditions components/h-frame/encode_validate_loop.py
  H-frame portrait        components/h-frame/encode_portrait.py
Frames are streamed; no full sequence is held in memory.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

for _name in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'NUMEXPR_NUM_THREADS'):
    os.environ[_name] = '4'

import numpy as np

FLAGS = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
FPS = 24
IDS = ('servomotor', 'reducer', 'ethercat-servo-drive', 'industrial-camera',
       'industrial-fiber-laser', 'ai-chips', 'batteries', 'rosie', 'rosie-tasks')
X264 = ['-c:v', 'libx264', '-preset', 'slow', '-profile:v', 'high', '-level:v', '4.0', '-pix_fmt', 'yuv420p',
        '-g', '48', '-keyint_min', '48', '-sc_threshold', '0', '-movflags', '+faststart']


def run(args):
    return subprocess.run([str(a) for a in args], check=True, capture_output=True, creationflags=FLAGS).stdout


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def png_size(path):
    data = Path(path).read_bytes()[:26]
    assert data[:8] == b'\x89PNG\r\n\x1a\n' and data[25] == 6, f'{path} is not RGBA'
    return int.from_bytes(data[16:20], 'big'), int.from_bytes(data[20:24], 'big')


def rgba_frames(paths):
    """Stream straight-alpha RGBA arrays decoded by FFmpeg from a PNG list."""
    w, h = png_size(paths[0])
    with tempfile.TemporaryDirectory() as temp:
        listing = Path(temp) / 'frames.txt'
        listing.write_text(''.join(f"file '{Path(p).resolve().as_posix()}'\n" for p in paths), encoding='utf-8')
        process = subprocess.Popen(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-xerror', '-threads', '4', '-f', 'concat', '-safe', '0',
                                    '-i', str(listing), '-vf', 'settb=1/24,setpts=N', '-r', '24',
                                    '-fps_mode', 'cfr', '-threads', '4',
                                    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
                                   stdout=subprocess.PIPE, creationflags=FLAGS)
        count = 0
        try:
            while True:
                raw = process.stdout.read(w * h * 4)
                if not raw:
                    break
                assert len(raw) == w * h * 4
                count += 1
                yield np.frombuffer(raw, np.uint8).reshape(h, w, 4)
        finally:
            process.stdout.close()
            assert process.wait() == 0
        assert count == len(paths), (count, len(paths))


def over_white(rgba):
    color = rgba[..., :3].astype(np.uint32)
    alpha = rgba[..., 3:4].astype(np.uint32)
    return ((color * alpha + 255 * (255 - alpha) + 127) // 255).astype(np.uint8)


def encoded_reference(paths, width, height):
    """Lossless reference to the encode's alpha-over-white, YUV420 and Lanczos path."""
    w, h = png_size(paths[0])
    with tempfile.TemporaryDirectory() as temp:
        listing = Path(temp) / 'frames.txt'
        listing.write_text(''.join(f"file '{Path(p).resolve().as_posix()}'\n" for p in paths), encoding='utf-8')
        filters = (f'color=c=white:s={w}x{h}:r=24[bg];[0:v]settb=1/24,setpts=N[fg];'
                   f'[bg][fg]overlay=shortest=1:format=rgb:alpha=straight,format=yuv420p,'
                   f'scale={width}:{height}:flags=lanczos,format=rgb24[out]')
        process = subprocess.Popen(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4',
            '-v', 'error', '-xerror', '-threads', '4', '-f', 'concat', '-safe', '0', '-i', str(listing),
            '-filter_complex', filters, '-map', '[out]', '-frames:v', str(len(paths)), '-r', '24',
            '-fps_mode', 'cfr', '-threads', '4', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
            stdout=subprocess.PIPE, creationflags=FLAGS)
        count = 0
        try:
            while raw := process.stdout.read(width * height * 3):
                assert len(raw) == width * height * 3
                count += 1
                yield np.frombuffer(raw, np.uint8).reshape(height, width, 3)
        finally:
            process.stdout.close()
            assert process.wait() == 0
        assert count == len(paths), (count, len(paths))


def encoder(target, w, h, args):
    command = ['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-xerror', '-n', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{w}x{h}',
               '-r', str(FPS), '-i', '-', '-an', '-sn', '-dn', '-map_metadata', '-1', '-threads', '4', *args,
               str(target)]
    return command, subprocess.Popen(command, stdin=subprocess.PIPE, creationflags=FLAGS)


def still(target, frame, quality):
    h, w = frame.shape[:2]
    subprocess.run(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-n', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{w}x{h}', '-i', '-',
                    '-threads', '4', '-frames:v', '1', '-q:v', str(quality), str(target)],
                   input=frame.tobytes(), check=True, capture_output=True, creationflags=FLAGS)


def encode_key(job, frames_root, out):
    key = job['key']
    paths = [frames_root / key / f'frame_{f:04d}.png' for f in job['final']]
    missing = [p.name for p in paths if not p.is_file()]
    assert not missing, f'{key}: missing {missing[:5]}'
    loop, closure = paths[:job['loopFrames']], paths[-1] if len(paths) > job['loopFrames'] else None
    w, h = png_size(loop[0])
    folder = out / key
    folder.mkdir(parents=True, exist_ok=False)
    name, variant = key.rsplit('-', 1)
    if key == 'h-frame-desktop':
        # The original H-frame encoders used 6 x264 threads; all local FFmpeg work is capped at 4.
        primary, args = folder / 'h-frame-loop.mp4', ['-crf', '17', *X264]
    elif key == 'h-frame-portrait':
        primary, args = folder / 'component-h-frame-portrait.mp4', ['-crf', '22', *X264]
    elif variant == 'desktop':
        primary, args = folder / f'{name}-loop.mp4', ['-c:v', 'libx264', '-crf', '17', '-pix_fmt', 'yuv420p',
                                                      '-movflags', '+faststart']
    else:
        primary, args = folder / f'component-{name}-portrait.mp4', ['-c:v', 'libx264', '-preset', 'slow', '-crf', '22',
                                                                     '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
    command, process = encoder(primary, w, h, args)
    first = None
    try:
        for frame in rgba_frames(loop):
            rgb = over_white(frame)
            if first is None:
                first = rgb
            process.stdin.write(rgb.tobytes())
    finally:
        process.stdin.close()
    assert process.wait() == 0, f'{key}: encoder failed'
    closure_mad = None
    if closure:
        closing = over_white(next(rgba_frames([closure])))
        closure_mad = float(np.abs(closing.astype(np.int16) - first.astype(np.int16)).mean())
    record = {'key': key, 'width': w, 'height': h, 'frames': len(loop), 'closureFrame': closure.name if closure else None,
              'masterClosureMad': closure_mad, 'primary': {'file': primary.name, 'command': command,
                                                          'sha256': sha(primary), 'bytes': primary.stat().st_size},
              'files': {}}
    if key == 'h-frame-desktop':
        still(folder / 'h-frame-poster.jpg', first, 2)
        renditions = [('small', 720, 20), ('large', 1280, 22)]
        prefix = 'component-h-frame'
    elif key == 'h-frame-portrait':
        still(folder / 'component-h-frame-portrait.jpg', first, 2)
        renditions, prefix = [], None
    elif variant == 'desktop':
        overrides_path = Path(__file__).with_name('encoding-overrides.json')
        overrides = json.loads(overrides_path.read_text()) if overrides_path.exists() else {'smallCrf': {}}
        small_crf = overrides['smallCrf'].get(name, 27)
        assert isinstance(small_crf, int) and 22 <= small_crf <= 27
        renditions = [('small', 720, small_crf), ('large', 1280, 24)]
        prefix = f'component-{name}'
    else:
        # optimize.py: poster at the two-thirds exploded pose of the encoded video.
        run(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-n', '-threads', '4', '-ss', str(2 * len(loop) / 24 / 3), '-i', primary,
             '-threads', '4', '-frames:v', '1', '-q:v', '3', primary.with_suffix('.jpg')])
        renditions, prefix = [], None
    for rendition, width, crf in renditions:
        video, poster = folder / f'{prefix}-{rendition}.mp4', folder / f'{prefix}-{rendition}.jpg'
        scale = (f'scale=min({width}\\,iw):-2:flags=lanczos' if name == 'h-frame'
                 else f"scale='min({width},iw)':-2:flags=lanczos")
        run(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-n', '-threads', '4', '-i', primary, '-map', '0:v:0', '-an', '-sn', '-dn',
             '-map_metadata', '-1', '-vf', scale, '-threads', '4', '-c:v', 'libx264', '-preset', 'slow',
             '-crf', str(crf), '-profile:v', 'high', '-level:v', '4.0', '-pix_fmt', 'yuv420p', '-g', '48',
             '-keyint_min', '48', '-sc_threshold', '0', '-movflags', '+faststart', video])
        # Posters are the first frame, matching the start of the loop (existing convention).
        run(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-n', '-threads', '4', '-i', primary, '-vf', scale, '-threads', '4',
             '-frames:v', '1', '-q:v', '4', poster])
    for path in sorted(folder.glob('*')):
        if path.suffix in ('.mp4', '.jpg'):
            record['files'][path.name] = {'sha256': sha(path), 'bytes': path.stat().st_size}
    (folder / 'encode.json').write_text(json.dumps(record, indent=2) + '\n')
    print(f'ENCODED {key}: {", ".join(record["files"])}', flush=True)
    return record


# Files that are live media; desktop masters (<id>-loop.mp4) are provenance and stay out of public/.
def public_files(key):
    name, variant = key.rsplit('-', 1)
    if key == 'h-frame-desktop':
        return ['h-frame-loop.mp4', 'h-frame-poster.jpg'] + [f'component-h-frame-{r}.{e}' for r in ('small', 'large')
                                                             for e in ('mp4', 'jpg')]
    if variant == 'portrait':
        return [f'component-{name}-portrait.{e}' for e in ('mp4', 'jpg')]
    if variant == 'desktop':
        return [f'component-{name}-{r}.{e}' for r in ('small', 'large') for e in ('mp4', 'jpg')]
    return []


def install(out, site, mission):
    media = site / 'public/media'
    review = json.loads((out / 'qa.json').read_text())
    assert review['status'] == 'PASS', 'qa.py must pass first'
    visual = json.loads((out / 'visual-review.json').read_text())
    assert visual['status'] == 'PASS', 'record the visual review first'
    installed, pending = {}, []
    assert mission is not None, 'Mission outputs required for a complete installation'
    def checked(source, name):
        video_name = name if name.endswith('.mp4') else (
            'h-frame-loop.mp4' if name == 'h-frame-poster.jpg' else Path(name).with_suffix('.mp4').name)
        result = review['results'].get(video_name, {})
        assert result.get('pass') is True, f'{name}: missing passing file-level QA'
        field = 'sha256' if name.endswith('.mp4') else 'posterSha256'
        actual = sha(source)
        assert result.get(field) == actual, f'{name}: changed since QA'
        assert visual['reviewedSha256'].get(name) == actual, f'{name}: changed since visual review'
        assert (media / name).is_file(), f'{name} is not an existing URL'
        pending.append((source, name))
    valid_keys = {f'{name}-{variant}' for name in (*IDS, 'h-frame') for variant in ('desktop', 'portrait')}
    for folder in sorted(p for p in out.iterdir() if p.is_dir() and p.name in valid_keys):
        for name in public_files(folder.name):
            source = folder / name
            checked(source, name)
    for stem in ('mission-components-4x', 'mission-components-4x-portrait'):
        for ext in ('mp4', 'jpg'):
            name = f'{stem}.{ext}'
            source = mission / name
            checked(source, name)
    assert len(pending) == len({name for _, name in pending}) == 66, f'Incomplete media set: {len(pending)}'
    for source, name in pending:
        shutil.copyfile(source, media / name)
        installed[name] = {'sha256': sha(media / name), 'bytes': (media / name).stat().st_size}
    (out / 'installed.json').write_text(json.dumps(installed, indent=2) + '\n')
    print(f'INSTALLED {len(installed)} files')


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('phase', choices=('encode', 'install'))
    p.add_argument('--plan', type=Path)
    p.add_argument('--frames', type=Path)
    p.add_argument('--out', type=Path, required=True)
    p.add_argument('--site', type=Path)
    p.add_argument('--mission', type=Path)
    p.add_argument('--only', default='')
    a = p.parse_args()
    if a.phase == 'install':
        install(a.out, a.site, a.mission)
    else:
        a.out.mkdir(parents=True, exist_ok=True)
        only = set(filter(None, a.only.split(',')))
        for job in json.loads(a.plan.read_text())['jobs']:
            if job['key'] != 'h-frame-mission' and (not only or job['key'] in only):
                encode_key(job, a.frames, a.out)
