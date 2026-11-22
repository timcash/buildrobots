"""Rebuild the #480 mission films on a permanent pure-white canvas (Legion).

python compose_mission.py preview|encode --frames <local final dir> --out <new dir>
Optional encode quality: --crf <value> --force-clean-last-frame. A selected
mission-encoding-overrides.json beside this recipe supplies per-layout defaults,
including an optional x264 bitrate zone for the complete task-station sequence.
Without that file or explicit flags, the original CRF21/no-forced-tail settings apply.

Same 414-frame timeline, crops, slots, entry/expansion/exit motion and text-safe
areas as mission-480/compose.py (read from its verified composition-sources.json),
with three intentional changes: tiles use the real Blender alpha of the corrected
RGBA masters; the shared gray studio field and its temporal fade are gone; the
rectangular edge feather is gone. Sources are the nine corrected portrait masters
at native frame 1+4k and the corrected original wide H-frame (h-frame.blend
camera) at native frame 601+8k, k=0..137. Resizing is premultiplied Lanczos-3
(as Pillow does for RGBA). NumPy + FFmpeg only; streamed per frame.
"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
from functools import lru_cache

for _name in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'NUMEXPR_NUM_THREADS'):
    os.environ[_name] = '4'

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
SOURCES = ROOT / 'blender/buildrobots/mission-480/evidence/composition-sources.json'
FPS = 24
SIZE = {'landscape': (1280, 800), 'portrait': (720, 1280)}
SAFE_Y = {'landscape': 520, 'portrait': 768}
FLAGS = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
SAMPLES = [0, 3, 12, 30, 48, 59, 72, 90, 108, 132, 150, 168, 192, 210, 228, 246, 264, 282, 300, 330, 360, 390, 408, 413]


def read_png(path):
    data = Path(path).read_bytes()[:26]
    assert data[25] == 6, f'{path} is not RGBA'
    w, h = int.from_bytes(data[16:20], 'big'), int.from_bytes(data[20:24], 'big')
    raw = subprocess.run(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-xerror', '-threads', '4', '-i', str(path), '-threads', '4',
                          '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
                         check=True, capture_output=True, creationflags=FLAGS).stdout
    return np.frombuffer(raw, np.uint8).reshape(h, w, 4)


def sources(frames_root):
    items = json.loads(SOURCES.read_text())
    assert sum(1 for _ in items) == 10
    for item in items:
        if item['id'] == 'h-frame':
            item['paths'] = [frames_root / 'h-frame-mission' / f'frame_{601 + 8 * k:04d}.png' for k in range(138)]
        else:
            item['paths'] = [frames_root / f"{item['id']}-portrait" / f'frame_{1 + 4 * k:04d}.png'
                             for k in range(item['outputFrames'])]
        assert len(item['paths']) == item['outputFrames'] and all(p.is_file() for p in item['paths']), item['id']
    return items


def smooth(x):
    x = max(0, min(1, x))
    return x * x * x * (x * (6 * x - 15) + 10)


@lru_cache(maxsize=128)
def lanczos_weights(src, dst):
    scale = dst / src
    support = 3 * max(1.0, 1 / scale)
    centers = (np.arange(dst) + 0.5) / scale
    reach = int(math.ceil(support)) + 1
    index = np.floor(centers)[:, None].astype(int) + np.arange(-reach, reach + 1)[None, :]
    x = (index + 0.5 - centers[:, None]) * min(scale, 1.0)
    weight = np.sinc(x) * np.sinc(x / 3) * (np.abs(x) < 3)
    weight[(index < 0) | (index >= src)] = 0
    weight /= weight.sum(axis=1, keepdims=True)
    return np.clip(index, 0, src - 1), weight.astype(np.float32)


def lanczos_matrix(src, dst):
    """Dense reference retained only for independent equivalence checks."""
    index, weight = lanczos_weights(src, dst)
    matrix = np.zeros((dst, src), np.float32)
    rows = np.repeat(np.arange(dst), index.shape[1])
    np.add.at(matrix, (rows, index.ravel()), weight.ravel())
    return matrix


def resize_premultiplied(rgba, w, h):
    alpha = rgba[..., 3:4].astype(np.float32) / 255
    premultiplied = np.concatenate((rgba[..., :3].astype(np.float32) * alpha, alpha * 255), axis=2)
    rows, row_weights = lanczos_weights(rgba.shape[0], h)
    cols, col_weights = lanczos_weights(rgba.shape[1], w)
    # Each Lanczos row has only a handful of nonzero taps. Evaluate those same
    # float32 weights directly instead of multiplying vast zero-filled matrices.
    vertical = np.zeros((h, rgba.shape[1], 4), np.float32)
    for tap in range(rows.shape[1]):
        vertical += premultiplied[rows[:, tap]] * row_weights[:, tap, None, None]
    out = np.zeros((h, w, 4), np.float32)
    for tap in range(cols.shape[1]):
        out += vertical[:, cols[:, tap]] * col_weights[None, :, tap, None]
    return np.clip(out, 0, 255)


def canvas(layout, n, items, cache):
    w, h = SIZE[layout]
    result = np.full((h, w, 3), 255.0, np.float32)   # permanent pure white; no field, no fade
    placed = []
    for item in items:
        local = n - item['start']
        count = item['outputFrames']
        if not 0 <= local < count:
            continue
        key = (item['id'], local)
        if key not in cache:
            x, y, cw, ch = item['crop']
            if len(cache) > 8:
                cache.clear()
            cache[key] = read_png(item['paths'][local])[y:y + ch, x:x + cw]
        image = cache[key]
        ih0, iw0 = image.shape[:2]
        progress = local / (count - 1)
        entrance = smooth(local / 6)
        exit_ = smooth((count - 1 - local) / 6)
        if item['groupSize'] == 2:
            if layout == 'landscape':
                cx, cy = (335, 265) if item['slot'] == 0 else (945, 265)
                box = (575, 430)
            else:
                cx, cy = (360, 204) if item['slot'] == 0 else (360, 552)
                box = (610, 328)
        else:
            cx, cy = w / 2, (260 if layout == 'landscape' else 374)
            box = (1040, 470) if layout == 'landscape' else (670, 710)
        scale = min(box[0] / iw0, box[1] / ih0) * (.84 + .16 * math.sin(math.pi * progress))
        iw, ih = round(iw0 * scale), round(ih0 * scale)
        sign = -1 if item['slot'] == 0 else 1
        cx += sign * (1 - entrance) * (w + iw) / 2 - sign * (1 - exit_) * (w + iw) / 2
        left, top = round(cx - iw / 2), round(cy - ih / 2)
        assert top >= 0 and top + ih <= SAFE_Y[layout], (layout, item['id'], local, top, ih)
        x0, x1 = max(0, left), min(w, left + iw)
        if x1 <= x0:
            continue
        tile = resize_premultiplied(image, iw, ih)[:, x0 - left:x1 - left]
        alpha = tile[..., 3:4] / 255
        region = result[top:top + ih, x0:x1]
        result[top:top + ih, x0:x1] = tile[..., :3] + region * (1 - alpha)
        placed.append(item['id'])
    return np.clip(np.rint(result), 0, 255).astype(np.uint8), placed


def edge_report(items):
    """Real alpha must already be zero where a crop or frame edge cuts the tile."""
    report = {}
    for item in items:
        worst = 0
        for path in item['paths']:
            x, y, cw, ch = item['crop']
            a = read_png(path)[y:y + ch, x:x + cw, 3]
            worst = max(worst, int(a[0].max()), int(a[-1].max()), int(a[:, 0].max()), int(a[:, -1].max()))
        report[item['id']] = worst
    return report


def encoding_settings(layout, crf=None, force_last_frame=None, x264_zone=None):
    assert layout in SIZE, 'Unknown mission layout'
    selected = HERE / 'mission-encoding-overrides.json'
    values = json.loads(selected.read_text()) if selected.is_file() else {}
    assert set(values) <= {'layouts'}, 'Unexpected mission encoding override'
    if values:
        assert set(values['layouts']) == set(SIZE), 'Both selected mission layouts are required'
    defaults = values.get('layouts', {}).get(layout, {})
    assert set(defaults) <= {'crf', 'forceLastFrameKeyframe', 'x264Zone'}, 'Unexpected layout encoding override'
    crf = defaults.get('crf', 21) if crf is None else crf
    force_last_frame = defaults.get('forceLastFrameKeyframe', False) if force_last_frame is None else force_last_frame
    x264_zone = defaults.get('x264Zone') if x264_zone is None else x264_zone
    assert type(crf) is int and 0 <= crf <= 51, 'CRF must be an integer from 0 to 51'
    assert type(force_last_frame) is bool, 'Last-frame keyframe flag must be boolean'
    settings = {'crf': crf, 'forceLastFrameKeyframe': force_last_frame}
    if x264_zone is not None:
        settings['x264Zone'] = dict(x264_zone)
    return settings


def encode(items, out, layout, crf=None, force_last_frame=None, x264_zone=None):
    settings = encoding_settings(layout, crf, force_last_frame, x264_zone)
    x264_zone = settings.get('x264Zone')
    if x264_zone is not None:
        assert set(x264_zone) == {'startFrame', 'endFrameInclusive', 'bitrateMultiplier'}
        start, end, multiplier = (x264_zone[name] for name in ('startFrame', 'endFrameInclusive', 'bitrateMultiplier'))
        sequence = next(item for item in items if item['id'] == 'rosie-tasks')
        assert layout == 'landscape' and type(start) is type(end) is int
        assert (start, end) == (sequence['start'], sequence['end'] - 1) == (240, 275)
        assert type(multiplier) in (int, float) and math.isfinite(multiplier) and multiplier > 0
        settings['x264Zone'] = dict(x264_zone)
    w, h = SIZE[layout]
    name = 'mission-components-4x' + ('-portrait' if layout == 'portrait' else '')
    target = out / f'{name}.mp4'
    command = ['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-xerror', '-n', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
               '-s', f'{w}x{h}', '-r', str(FPS), '-i', '-', '-an', '-sn', '-dn', '-map_metadata', '-1',
               '-c:v', 'libx264', '-threads', '4', '-preset', 'slow', '-crf', str(settings['crf']),
               '-profile:v', 'high', '-level:v', '4.0', '-pix_fmt', 'yuv420p',
               '-g', '48', '-keyint_min', '48', '-sc_threshold', '0', '-movflags', '+faststart']
    if settings['forceLastFrameKeyframe']:
        command += ['-force_key_frames', 'expr:eq(n,413)']
    if x264_zone is not None:
        command += ['-x264-params', f'zones={start},{end},b={multiplier:g}']
    command.append(str(target))
    process = subprocess.Popen(command, stdin=subprocess.PIPE, creationflags=FLAGS)
    cache, safe = {}, []
    try:
        for n in range(414):
            frame, _ = canvas(layout, n, items, cache)
            safe.append(int(frame[SAFE_Y[layout]:].min()))
            process.stdin.write(frame.tobytes())
            if n % 48 == 0:
                print(f'MISSION {layout} {n + 1}/414', flush=True)
    finally:
        process.stdin.close()
    assert process.wait() == 0
    assert min(safe) == 255, 'text-safe area must be pure white before encoding'
    subprocess.run(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-n', '-threads', '4', '-i', str(target), '-threads', '4',
                    '-vf', 'select=eq(n\\,30)',
                    '-frames:v', '1', '-q:v', '2', str(out / f'{name}.jpg')], check=True, creationflags=FLAGS)
    return {'video': target.name, 'command': command, 'sha256': hashlib.sha256(target.read_bytes()).hexdigest(),
            'bytes': target.stat().st_size, 'composedSafeAreaMin': min(safe), 'encodingSettings': settings}


def preview(items, out):
    for layout in SIZE:
        cache = {}
        for n in SAMPLES:
            frame, placed = canvas(layout, n, items, cache)
            h, w = frame.shape[:2]
            subprocess.run(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-n', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{w}x{h}',
                            '-i', '-', '-threads', '4', str(out / f'preview-{layout}-{n:04d}.png')],
                           input=frame.tobytes(), check=True, creationflags=FLAGS)


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('phase', choices=('preview', 'encode'))
    p.add_argument('--frames', type=Path, required=True)
    p.add_argument('--out', type=Path, required=True)
    p.add_argument('--crf', type=int, help='Override only encoder quality, without changing source composition')
    p.add_argument('--force-clean-last-frame', action=argparse.BooleanOptionalAction, default=None,
                   help='Force frame 413 to a keyframe; no frame or pixel modification')
    a = p.parse_args()
    a.out.mkdir(parents=True, exist_ok=False)
    items = sources(a.frames)
    record = {'edgeAlphaMax': edge_report(items),
              'items': [{k: item[k] for k in ('id', 'crop', 'start', 'end', 'outputFrames', 'slot', 'groupSize')}
                        for item in items]}
    (a.out / 'crop-edge-validation.json').write_text(json.dumps(record['edgeAlphaMax'], indent=2) + '\n', newline='\n')
    assert all(value == 0 for value in record['edgeAlphaMax'].values()), 'Opaque source alpha touches mission crop edge; adjust crop without feathering before encoding'
    if a.phase == 'preview':
        preview(items, a.out)
    else:
        record['outputs'] = {layout: encode(items, a.out, layout, a.crf, a.force_clean_last_frame) for layout in SIZE}
    (a.out / f'mission-{a.phase}.json').write_text(json.dumps(record, indent=2) + '\n')
    print(json.dumps(record['edgeAlphaMax']))
