"""Issue #487: component-specific native-alpha mission recomposition on Legion.

Uses verified build-1 OptiX RGBA masters only, never a cropped landscape movie.
Run with Blender's bundled Python (NumPy), FFmpeg and FFprobe on PATH:
  compose.py analyze --reuse <first-pass evidence> --portrait-hframe <verified final frames> --out <new evidence>
  compose.py preview|encode --out <same evidence>

`analyze` re-verifies every first-pass native cache (#482 masters, by the hashes
in provenance/sources.json) and every new portrait H-frame frame and receipt
(build-1 render of make_portrait_camera.py's scene), then records the crops.
"""
import argparse
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import shutil
import subprocess

for key in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'NUMEXPR_NUM_THREADS'):
    os.environ[key] = '4'
import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
SPEC = importlib.util.spec_from_file_location('white482', HERE.parent / 'white-482/compose_mission.py')
WHITE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(WHITE)
SIZE = WHITE.SIZE
# Portrait products band: 720x992 (about 0.73), the shape phones have between
# the title and the copy. Landscape keeps 1280x520.
SAFE = {'landscape': 520, 'portrait': 992}
FLAGS = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
# Audited whole-content desktop sources. The laser desktop source touches its
# right edge, so the complete native portrait camera is used for that tile.
DESKTOP = {'servomotor', 'reducer', 'ethercat-servo-drive', 'industrial-camera', 'rosie-tasks'}
# First-pass verified native caches (#482 masters), reused byte-for-byte.
FIRST_PASS_SOURCES_SHA256 = '493f62272ee0e930a5e881018c6a9454da823f2f629454a9f871213cd8793898'
PORTRAIT_HFRAME = 'h-frame-mission-portrait'
STATION_GAP = 24  # transparent native pixels between stacked workstations
# Chosen from a measured sweep on the real reference frames (provenance/encoding-sweep.json):
# portrait CRF15->18 lost 0.0011 SSIM (41 dB PSNR kept), landscape 13->15 lost
# 0.0005, with no visible difference at 2x zoom, saving 30% / 21% of the bytes.
# Landscape stays at 15: at 16, motion noise tinted the clipped lower canvas to 250.
CRF = {'landscape': 15, 'portrait': 18}


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def save(path, data):
    path.write_text(json.dumps(data, indent=2) + '\n', newline='\n')


def png(path, frame):
    h, w = frame.shape[:2]
    subprocess.run(['ffmpeg', '-v', 'error', '-n', '-filter_threads', '4', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
                    '-s', f'{w}x{h}', '-i', '-', '-threads', '4', '-frames:v', '1', str(path)],
                   input=frame.tobytes(), check=True, creationflags=FLAGS)


def bounds(alpha):
    yy, xx = np.nonzero(alpha)
    assert len(xx), 'Native product alpha must not be empty'
    return [int(xx.min()), int(yy.min()), int(xx.max()) + 1, int(yy.max()) + 1]


def runs(mask):
    edges = np.flatnonzero(np.diff(np.concatenate(([0], mask.astype(np.int8), [0]))))
    return [[int(a), int(b)] for a, b in zip(edges[::2], edges[1::2])]


def cache_frame(cache, name, rgba, record):
    path = cache / name
    np.save(path, rgba, allow_pickle=False)
    record['cacheSha256'] = sha(path)
    record['bounds'] = bounds(rgba[..., 3])
    # Never cut geometry at a source image edge (native alpha, no colour tests).
    box = record['bounds']
    assert min(box[:2]) > 0 and box[2] < rgba.shape[1] and box[3] < rgba.shape[0], (name, box)
    return record


def finish(record):
    frames = record['frames']
    union = [min(f['bounds'][0] for f in frames), min(f['bounds'][1] for f in frames),
             max(f['bounds'][2] for f in frames), max(f['bounds'][3] for f in frames)]
    x0, y0, x1, y1 = union
    record['unionBounds'] = union
    record['crop'] = [x0 - 2, y0 - 2, x1 - x0 + 4, y1 - y0 + 4]
    return record


def analyze(reuse, hframe_dir, out):
    report = json.loads((reuse / 'sources.json').read_text())
    assert sha(reuse / 'sources.json') == FIRST_PASS_SOURCES_SHA256, 'Unexpected first-pass source record'
    assert report['timelineSha256'] == sha(WHITE.SOURCES)
    script_hash = sha(HERE.parent / 'white-482/render_white.py')
    assert report['renderScriptSha256'] == script_hash
    camera = json.loads((HERE / 'provenance/portrait-camera.json').read_text())
    scene = ROOT / camera['scene']['path']
    assert sha(scene) == camera['scene']['sha256'], 'Changed portrait H-frame scene'
    cache = out / 'native'
    cache.mkdir(parents=True, exist_ok=False)
    base = {(c['layout'], c['id']): c for c in report['components']}

    def reused(layout, source_layout, name):
        old = base[(source_layout, name)]
        record = {k: old[k] for k in ('id', 'start', 'end', 'outputFrames', 'slot', 'groupSize', 'scene', 'sceneSha256', 'nativeKey')}
        record.update(layout=layout, oldCrop=base[(layout, name)]['oldCrop'], frames=[])
        for frame in old['frames']:
            source = reuse / 'native' / f"{source_layout}-{name}-{frame['local']:03d}.npy"
            assert sha(source) == frame['cacheSha256'], f'Changed native cache {source}'
            target = cache / f"{layout}-{name}-{frame['local']:03d}.npy"
            try:
                os.link(source, target)  # read-only reuse; every render re-checks its hash
            except OSError:
                shutil.copyfile(source, target)
            record['frames'].append(dict(frame))
        return finish(record)

    def stacked_stations(name='rosie-tasks'):
        # The native portrait camera shows the three workstations stacked, but
        # only ~185 px wide. The desktop render of the same scene has them side
        # by side at 1.7x that resolution, separated by empty alpha in every
        # frame. Stack those real station pixels vertically, in the same order.
        old = base[('landscape', name)]
        arrays = []
        for frame in old['frames']:
            source = reuse / 'native' / f"landscape-{name}-{frame['local']:03d}.npy"
            assert sha(source) == frame['cacheSha256'], f'Changed native cache {source}'
            arrays.append(np.load(source, allow_pickle=False))
        alpha = np.any([a[..., 3] > 0 for a in arrays], axis=0)
        columns, rows = runs(alpha.any(0)), runs(alpha.any(1))
        assert len(columns) == 3 and len(rows) == 1, (columns, rows)
        assert all(b[0] - a[1] >= 40 for a, b in zip(columns, columns[1:])), 'Stations are not separated'
        (r0, r1), pad = rows[0], 2
        width = max(c1 - c0 for c0, c1 in columns) + 2 * pad
        record = {k: old[k] for k in ('id', 'start', 'end', 'outputFrames', 'slot', 'groupSize', 'scene', 'sceneSha256', 'nativeKey')}
        record.update(layout='portrait', oldCrop=base[('portrait', name)]['oldCrop'], frames=[],
                      arrangement={'method': 'desktop stations stacked vertically, left to right becomes top to bottom',
                                   'stationColumns': columns, 'stationRows': [r0, r1], 'gap': STATION_GAP, 'pad': pad})
        for frame, rgba in zip(old['frames'], arrays):
            tiles = []
            for c0, c1 in columns:
                tile = np.zeros((r1 - r0 + 2 * pad, width, 4), np.uint8)
                left = (width - (c1 - c0)) // 2
                tile[pad:pad + r1 - r0, left:left + c1 - c0] = rgba[r0:r1, c0:c1]
                tiles.append(tile)
            gap = np.zeros((STATION_GAP, width, 4), np.uint8)
            margin = np.zeros((2, width, 4), np.uint8)
            stack = np.concatenate([margin, tiles[0], gap, tiles[1], gap, tiles[2], margin])
            stack = np.pad(stack, ((0, 0), (2, 2), (0, 0)))
            row = {k: frame[k] for k in ('local', 'nativeFrame', 'sourceSha256', 'receiptSha256')}
            row['sourceCacheSha256'] = frame['cacheSha256']
            record['frames'].append(cache_frame(cache, f"portrait-{name}-{frame['local']:03d}.npy", stack, row))
        return finish(record)

    def portrait_hframe():
        old = base[('portrait', 'h-frame')]
        record = {k: old[k] for k in ('id', 'start', 'end', 'outputFrames', 'slot', 'groupSize')}
        record.update(layout='portrait', oldCrop=old['oldCrop'], scene=camera['scene']['path'],
                      sceneSha256=camera['scene']['sha256'], nativeKey=PORTRAIT_HFRAME, frames=[])
        for local in range(old['outputFrames']):
            number = 601 + 8 * local
            path = hframe_dir / f'frame_{number:04d}.png'
            receipt = json.loads(path.with_suffix('.json').read_text())
            identity = receipt['identity']
            assert receipt['identitySha256'] == hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
            assert identity['sceneSha256'] == camera['scene']['sha256'] and identity['scriptSha256'] == script_hash
            assert identity['key'] == PORTRAIT_HFRAME and identity['device'] == 'OPTIX' and identity['blender'] == '5.1.2'
            assert receipt['frame'] == number and sha(path) == receipt['sha256'], f'Changed native frame {path}'
            rgba = WHITE.read_png(path)
            assert list(rgba.shape[1::-1]) == identity['size'] == camera['resolution']
            row = {'local': local, 'nativeFrame': number, 'sourceSha256': receipt['sha256'],
                   'receiptSha256': sha(path.with_suffix('.json'))}
            record['frames'].append(cache_frame(cache, f'portrait-h-frame-{local:03d}.npy', rgba, row))
        return finish(record)

    records = []
    for layout in SIZE:
        for original in json.loads(WHITE.SOURCES.read_text()):
            name = original['id']
            if layout == 'landscape':
                record = reused('landscape', 'landscape', name)
            elif name == 'h-frame':
                record = portrait_hframe()
            elif name == 'rosie-tasks':
                record = stacked_stations()
            elif name in DESKTOP:
                # Higher-resolution audited desktop render: no source upscaling.
                record = reused('portrait', 'landscape', name)
            else:
                record = reused('portrait', 'portrait', name)
            records.append(record)
            print(f"VERIFIED {layout} {name}: {record['nativeKey']} {len(record['frames'])} frames; crop {record['crop']}", flush=True)
    save(out / 'sources.json', {'timelineSha256': sha(WHITE.SOURCES), 'renderScriptSha256': script_hash,
         'firstPassSourcesSha256': FIRST_PASS_SOURCES_SHA256, 'portraitCameraSha256': sha(HERE / 'provenance/portrait-camera.json'),
         'nativeOrigin': 'build-1 / Blender 5.1.2 / OptiX (#482 masters; #487 portrait H-frame camera)', 'components': records})


def items_from(out):
    report = json.loads((out / 'sources.json').read_text())
    assert report['timelineSha256'] == sha(WHITE.SOURCES)
    return report['components']


def placements(items, layout):
    """Slot centre and scale per component. Never scales native pixels above 1.0."""
    w, _ = SIZE[layout]
    safe = SAFE[layout]
    slots = {}
    for start in (0, 60, 120, 180, 240, 276):
        group = [i for i in items if (i['start'] // 60 * 60 == start if start < 240 else i['start'] == start)]
        if not group:
            continue
        if len(group) == 1:
            item = group[0]
            cw, ch = item['crop'][2:]
            slots[item['id']] = [w / 2, safe / 2, min((w - 32) / cw, (safe - 28) / ch, 1.0)]
        elif layout == 'landscape':
            for item in group:
                cw, ch = item['crop'][2:]
                slots[item['id']] = [w * (.25 if item['slot'] == 0 else .75), safe / 2,
                                     min((w / 2 - 28) / cw, (safe - 28) / ch, 1.0)]
        else:
            group.sort(key=lambda i: i['slot'])
            # Each item's own best fit alone (width, band height, native 1.0),
            # then one shared fraction t of those fits so the pair's heights fill
            # the band: maximin, not an inherited equal width.
            gap, room = 12, safe - 40
            solo = [min((w - 32) / i['crop'][2], room / i['crop'][3], 1.0) for i in group]
            t = min(1.0, (room - gap) / sum(s * i['crop'][3] for s, i in zip(solo, group)))
            heights = [t * s * i['crop'][3] for s, i in zip(solo, group)]
            y = (safe - sum(heights) - gap) / 2
            for item, s, height in zip(group, solo, heights, strict=True):
                slots[item['id']] = [w / 2, y + height / 2, t * s]
                y += height + gap
    assert len(slots) == len(items), slots
    return slots


def render(layout, n, items, slots, out):
    w, h = SIZE[layout]
    result = np.full((h, w, 3), 255., np.float32)
    measured = []
    for item in items:
        local = n - item['start']
        count = item['outputFrames']
        if not 0 <= local < count:
            continue
        path = out / 'native' / f"{layout}-{item['id']}-{local:03d}.npy"
        assert sha(path) == item['frames'][local]['cacheSha256']
        rgba = np.load(path, allow_pickle=False)
        x, y, cw, ch = item['crop']
        image = rgba[y:y + ch, x:x + cw]
        assert not any((image[0, :, 3].any(), image[-1, :, 3].any(), image[:, 0, 3].any(), image[:, -1, 3].any()))
        cx, cy, scale = slots[item['id']]
        # The exact same 4x source indices and entrance/exit timing as #480.
        progress = local / (count - 1)
        expansion = .84 + .16 * math.sin(math.pi * progress)
        scale *= expansion
        iw, ih = round(cw * scale), round(ch * scale)
        sign = -1 if item['slot'] == 0 else 1
        entrance = WHITE.smooth(local / 6)
        exit_ = WHITE.smooth((count - 1 - local) / 6)
        cx += sign * (1 - entrance) * (w + iw) / 2 - sign * (1 - exit_) * (w + iw) / 2
        left, top = round(cx - iw / 2), round(cy - ih / 2)
        bx0, by0, bx1, by1 = item['frames'][local]['bounds']
        bound = [left + (bx0 - x) * iw / cw, top + (by0 - y) * ih / ch,
                 left + (bx1 - x) * iw / cw, top + (by1 - y) * ih / ch]
        held = 6 <= local <= count - 7
        # Counted, not assumed: a held pose must lie wholly inside the band.
        clipped = held and not (bound[0] >= 0 and bound[2] <= w and bound[1] >= 0 and bound[3] <= SAFE[layout])
        measured.append({'id': item['id'], 'local': local, 'held': held, 'clipped': clipped, 'bounds': bound,
                         'tile': [left, top, iw, ih], 'width': bound[2] - bound[0], 'height': bound[3] - bound[1],
                         'scale': scale, 'nativeFrame': item['frames'][local]['nativeFrame']})
        assert top >= 0 and top + ih <= SAFE[layout]
        x0, x1 = max(0, left), min(w, left + iw)
        if x1 <= x0:
            continue
        tile = WHITE.resize_premultiplied(image, iw, ih)[:, x0 - left:x1 - left]
        alpha = tile[..., 3:4] / 255
        region = result[top:top + ih, x0:x1]
        result[top:top + ih, x0:x1] = tile[..., :3] + region * (1 - alpha)
    assert result[SAFE[layout]:].min() == 255
    return np.clip(np.rint(result), 0, 255).astype(np.uint8), measured


def run(a):
    out = a.out.resolve()
    if a.phase == 'analyze':
        assert not (out / 'sources.json').exists(), 'Choose a new evidence folder'
        out.mkdir(parents=True, exist_ok=True)
        analyze(a.reuse.resolve(), a.portrait_hframe.resolve(), out)
        return
    all_items = items_from(out)
    previous = out / 'encoded.json'
    records = json.loads(previous.read_text()) if a.phase == 'encode' and previous.exists() else {}
    for layout, (w, h) in SIZE.items():
        if a.layout and layout != a.layout:
            continue
        items = [item for item in all_items if item['layout'] == layout]
        slots = placements(items, layout)
        save(out / f'placements-{layout}.json', slots)
        if a.phase == 'preview':
            folder = out / 'preview'
            folder.mkdir(exist_ok=True)
            for n in WHITE.SAMPLES:
                path = folder / f'{layout}-{n:04d}.png'
                if not path.exists():
                    frame, _ = render(layout, n, items, slots, out)
                    png(path, frame)
            continue
        name = 'mission-components-4x' + ('-portrait' if layout == 'portrait' else '')
        target = out / f'{name}.mp4'
        command = ['ffmpeg', '-v', 'error', '-xerror', '-n', '-filter_threads', '4', '-filter_complex_threads', '4',
                   '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{w}x{h}', '-r', '24', '-i', '-',
                   '-an', '-sn', '-dn', '-map_metadata', '-1', '-c:v', 'libx264', '-threads', '4', '-preset', 'slow',
                   '-crf', str(CRF[layout]), '-profile:v', 'high', '-level:v', '4.0',
                   '-pix_fmt', 'yuv420p', '-g', '48', '-keyint_min', '48', '-sc_threshold', '0',
                   '-force_key_frames', 'expr:eq(n,413)', '-movflags', '+faststart', str(target)]
        process = subprocess.Popen(command, stdin=subprocess.PIPE, creationflags=FLAGS)
        frame_report = []
        try:
            for n in range(414):
                frame, measured = render(layout, n, items, slots, out)
                frame_report.append({'frame': n, 'components': measured})
                process.stdin.write(frame.tobytes())
                if n % 48 == 0:
                    print(f'ENCODE {layout} {n}/414', flush=True)
        finally:
            process.stdin.close()
        assert process.wait() == 0
        held = [c for f in frame_report for c in f['components'] if c['held']]
        clipped = [c for c in held if c['clipped']]
        print(f'CLIPPING {layout}: {len(clipped)} of {len(held)} held appearances', flush=True)
        save(out / f'all-frame-bounds-{layout}.json', frame_report)
        assert not clipped, f'{len(clipped)} held appearances leave the band'
        subprocess.run(['ffmpeg', '-v', 'error', '-n', '-filter_threads', '4', '-threads', '4', '-i', str(target),
                        '-vf', 'select=eq(n\\,30)', '-frames:v', '1', '-threads', '4', '-q:v', '2', str(out / f'{name}.jpg')],
                       check=True, creationflags=FLAGS)
        records[layout] = {'video': target.name, 'sha256': sha(target), 'bytes': target.stat().st_size,
                           'posterSha256': sha(out / f'{name}.jpg'), 'posterBytes': (out / f'{name}.jpg').stat().st_size,
                           'dimensions': [w, h], 'frames': 414, 'fps': 24, 'duration': 17.25, 'crf': CRF[layout],
                           'productsBandEnd': SAFE[layout], 'heldAppearances': len(held), 'heldClipped': len(clipped),
                           'command': command}
    if records:
        save(out / 'encoded.json', records)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('phase', choices=('analyze', 'preview', 'encode'))
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--reuse', type=Path, help='first-pass evidence folder with verified native caches (analyze)')
    parser.add_argument('--portrait-hframe', type=Path, help='verified build-1 portrait H-frame final frames (analyze)')
    parser.add_argument('--layout', choices=tuple(SIZE), help='only this layout (preview/encode)')
    args = parser.parse_args()
    if args.phase == 'analyze':
        assert args.reuse and args.portrait_hframe, 'analyze needs --reuse and --portrait-hframe'
    run(args)
