"""Validate every white-482 deliverable against its RGBA masters (Legion).

python qa.py --plan plan.json --frames <local final dir> --out <encode dir> \
    --reference <read-only live media dir> [--mission <mission dir>]

Per MP4: codec/profile/pixel format, dimensions, 24 fps, frame count/duration,
one stream, fast start, and full error-checked decoding. Native alpha defines the
empty backdrop over the complete loop, excluding a 16-pixel codec boundary.
At most 1e-5 of tested backdrop pixels may differ from white by more than 2/255.
All-pixel content MAD is at most 3; eroded opaque-product MAD is at most 4,
relative to the actual native-master/YUV420/Lanczos encode path. Historical
pixel comparisons are diagnostic, not the content acceptance reference.
Native closure is at most 0.5. Encoded seams are bounded by native motion and
historical seam measurements. Posters have MAD below 3. Mission checks compare
every decoded frame against the uncompressed native composition (content MAD
at most 3, product MAD at most 5), with exact timing/dimensions, white safe
area and blank first/last frame minima of at least 253, seam MAD at most 0.01.
No tested pixel is modified by QA. Contact sheets and detail frames support
visual inspection in addition to these numerical checks.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess

for _name in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'NUMEXPR_NUM_THREADS'):
    os.environ[_name] = '4'

import numpy as np

from deliver import FLAGS, public_files, rgba_frames, sha, png_size, over_white, encoded_reference

TOLERANCE = 2
BACKGROUND_MASKS = {}


def run(args):
    return subprocess.run([str(a) for a in args], check=True, capture_output=True, creationflags=FLAGS).stdout


def probe(path):
    data = json.loads(run(['ffprobe', '-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', path]))
    stream = data['streams'][0]
    blob = Path(path).read_bytes()
    return {'streams': len(data['streams']), 'codec': stream['codec_name'], 'profile': stream.get('profile'),
            'pixFmt': stream['pix_fmt'], 'width': stream['width'], 'height': stream['height'],
            'fps': stream['r_frame_rate'], 'frames': int(stream['nb_read_frames']),
            'duration': float(data['format']['duration']), 'fastStart': blob.index(b'moov') < blob.index(b'mdat')}


def decoded(path, w, h, scale_reference=False):
    filtering = ['-vf', f'scale={w}:{h}:flags=lanczos,format=yuv420p,format=rgb24'] if scale_reference else []
    process = subprocess.Popen(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-xerror', '-threads', '4', '-i', str(path),
                                *filtering,
                                '-fps_mode', 'passthrough', '-threads', '4', '-f', 'rawvideo',
                                '-pix_fmt', 'rgb24', '-'], stdout=subprocess.PIPE, creationflags=FLAGS)
    try:
        while raw := process.stdout.read(w * h * 3):
            yield np.frombuffer(raw, np.uint8).reshape(h, w, 3)
    finally:
        process.stdout.close()
        assert process.wait() == 0, f'decode failed {path}'


def erode(mask, radius):
    """True where every pixel in the (2r+1)^2 window is True."""
    bad = np.pad((~mask).astype(np.int32), radius)
    ii = np.pad(bad.cumsum(0).cumsum(1), ((1, 0), (1, 0)))
    k = 2 * radius + 1
    window = ii[k:, k:] - ii[:-k, k:] - ii[k:, :-k] + ii[:-k, :-k]
    return window == 0


def sample(mask, w, h):
    H, W = mask.shape[:2]
    ys = np.minimum(((np.arange(h) + .5) * H / h).astype(int), H - 1)
    xs = np.minimum(((np.arange(w) + .5) * W / w).astype(int), W - 1)
    return mask[np.ix_(ys, xs)]


def backdrop_mask(loop, w, h):
    """Backdrop never occupied by native geometry during the complete loop.

    H.264 temporal prediction can leave tiny ringing at earlier/later silhouettes.
    Use the full native motion footprint, not decoded color, to distinguish those
    boundary regions from the truly empty studio field. No media pixels change.
    """
    key = tuple(str(p) for p in loop)
    if key not in BACKGROUND_MASKS:
        occupied = None
        for rgba in rgba_frames(loop):
            visible = rgba[..., 3] != 0
            occupied = visible if occupied is None else occupied | visible
        BACKGROUND_MASKS[key] = ~occupied
    mask = BACKGROUND_MASKS[key]
    return sample(erode(mask, 16 * max(1, round(mask.shape[1] / w))), w, h)


def check_video(video, loop, reference, evidence, key):
    info = probe(video)
    w, h = info['width'], info['height']
    native_w, native_h = png_size(loop[0])
    expected_w = min(native_w, 720 if '-small.' in video.name else 1280) if '-small.' in video.name or '-large.' in video.name else native_w
    # FFmpeg -2 uses half-up rounding to the nearest even height (405 -> 406).
    expected_h = int(native_h * expected_w / native_w / 2 + .5) * 2
    if (w, h) != (expected_w, expected_h):
        return {**info, 'pass': False, 'error': 'Dimensions differ from the existing rendition contract',
                'expectedDimensions': [expected_w, expected_h]}
    first = previous = native_first = native_last = None
    stats = {'bgPixels': 0, 'bgOverTolerance': 0, 'bgMaxDeviation': 0, 'productMad': [], 'lostCandidates': 0,
             'masterContentMadMax': 0, 'masterProductMadMax': 0, 'minProductPixels': w * h}
    # H.264/YUV420 filtering affects boundary pixels. Test the actual studio field
    # outside a full 16-pixel codec block; still compare ALL pixels for content.
    radius = 16
    refs = decoded(reference, w, h) if reference and reference.is_file() else None
    picks = {0, len(loop) // 3, 2 * len(loop) // 3}
    old_first = old_last = None
    background = backdrop_mask(loop, w, h)
    source_master = video.parent / f"{key.rsplit('-', 1)[0]}-loop.mp4"
    is_rendition = '-small.' in video.name or '-large.' in video.name
    expected_frames = decoded(source_master, w, h, scale_reference=True) if is_rendition else encoded_reference(loop, w, h)
    for index, (frame, rgba, expected_rgb) in enumerate(zip(decoded(video, w, h), rgba_frames(loop),
                                                          expected_frames)):
        H, W = rgba.shape[:2]
        native_last = over_white(rgba)
        if native_first is None:
            native_first = native_last
        alpha = rgba[..., 3]
        scale = max(1, round(W / w))
        product = sample(erode(alpha == 255, radius * scale), w, h)
        error = np.abs(frame.astype(np.int16) - expected_rgb.astype(np.int16))
        stats['masterContentMadMax'] = max(stats['masterContentMadMax'], float(error.mean()))
        stats['minProductPixels'] = min(stats['minProductPixels'], int(product.sum()))
        stats['masterProductMadMax'] = max(stats['masterProductMadMax'], float(error[product].mean()) if product.any() else 255)
        deviation = 255 - frame[background].astype(np.int16)
        stats['bgPixels'] += int(background.sum())
        stats['bgOverTolerance'] += int((deviation > TOLERANCE).sum())
        stats['bgMaxDeviation'] = max(stats['bgMaxDeviation'], int(deviation.max(initial=0)))
        if refs is not None:
            old = next(refs).astype(np.int16)
            old_last = old
            if old_first is None:
                old_first = old
            stats['productMad'].append(float(np.abs(old[product] - frame[product]).mean()) if product.any() else 0)
            if not key.startswith('h-frame'):
                # The old encodes sit on a uniform 235 gray studio; real parts differed from it.
                differed = (np.abs(old - 235).max(axis=2) > 16) & background
                stats['lostCandidates'] += int(differed.sum())
        if index in picks:
            save(frame, evidence / f'{video.stem}-{index:04d}.png')
        if first is None:
            first = frame
        previous = frame
    stats['decodedFrames'] = index + 1
    stats['seamMad'] = float(np.abs(previous.astype(np.int16) - first.astype(np.int16)).mean())
    stats['contentReference'] = 'encoded native master with exact Lanczos/YUV420 conversion' if is_rendition else 'native alpha-over-white with YUV420 conversion'
    stats['backgroundReference'] = 'empty throughout native motion, outside 16-pixel codec boundary'
    stats['nativeSeamMad'] = float(np.abs(native_last.astype(np.int16) - native_first.astype(np.int16)).mean())
    stats['seamLimit'] = max(1.0, stats['nativeSeamMad'] * 1.2 + .25)
    if old_first is not None:
        stats['originalSeamMad'] = float(np.abs(old_last - old_first).mean())
        stats['seamLimit'] = max(stats['seamLimit'], stats['originalSeamMad'] + .25)
    mad = stats.pop('productMad')
    stats['productMadMean'] = float(np.mean(mad)) if mad else None
    stats['productMadMax'] = float(np.max(mad)) if mad else None
    count = len(loop)
    # Contact sheet: assembled, exploding, exploded, closing, last frame.
    picks = [0, count // 6, count // 3, count // 2, 2 * count // 3, 5 * count // 6, count - 1]
    selection = '+'.join(f'eq(n\\,{i})' for i in picks)
    tw = 320 if w >= h else 180
    run(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-y', '-threads', '4', '-i', video, '-threads', '4', '-vf',
         f'select={selection},scale={tw}:-2,tile={len(picks)}x1:padding=4:margin=4:color=0x888888',
         '-frames:v', '1', evidence / f'{video.stem}-contact.png'])
    passed = (info['streams'] == 1 and info['codec'] == 'h264' and info['profile'] == 'High'
              and info['pixFmt'] == 'yuv420p' and info['fps'] == '24/1' and info['frames'] == count
              and stats['decodedFrames'] == count and info['fastStart']
              and abs(info['duration'] - count / 24) < .002
              and stats['nativeSeamMad'] <= 2.0 and stats['seamMad'] <= stats['seamLimit']
              and stats['minProductPixels'] > 128 and stats['masterContentMadMax'] <= 3
              and stats['masterProductMadMax'] <= 4
              and stats['bgPixels'] > 128 * count
              and stats['bgOverTolerance'] <= stats['bgPixels'] * 1e-5)
    return {**info, **stats, 'pass': passed}


def save(frame, target):
    h, w = frame.shape[:2]
    subprocess.run(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{w}x{h}', '-i', '-',
                    '-threads', '4', str(target)], input=frame.tobytes(), check=True, creationflags=FLAGS)


def check_mission(folder, frames_root, layouts=None):
    from compose_mission import sources, canvas
    layouts = {'landscape', 'portrait'} if layouts is None else set(layouts)
    assert layouts and layouts <= {'landscape', 'portrait'}, 'Unknown mission layout'
    items = sources(frames_root)
    results = {}
    for name, (w, h), safe_y in (('mission-components-4x.mp4', (1280, 800), 520),
                                 ('mission-components-4x-portrait.mp4', (720, 1280), 768)):
        layout = 'portrait' if 'portrait' in name else 'landscape'
        if layout not in layouts:
            continue
        video = folder / name
        info = probe(video)
        safe, frames, first, last = [], 0, None, None
        cache, content_max, product_max = {}, 0, 0
        worst_product_frame, product_pixels_at_worst = None, 0
        for frame in decoded(video, w, h):
            expected, placed = canvas(layout, frames, items, cache)
            error = np.abs(frame.astype(np.int16) - expected.astype(np.int16))
            content_max = max(content_max, float(error.mean()))
            expected_product = expected.min(axis=2) < 240
            if expected_product.any():
                product_error = float(error[expected_product].mean())
                if product_error > product_max:
                    product_max = product_error
                    worst_product_frame = frames
                    product_pixels_at_worst = int(expected_product.sum())
            safe.append(int(frame[safe_y:].min()))
            first = frame if first is None else first
            last = frame
            frames += 1
        result = {**info, 'decodedFrames': frames, 'safeAreaMin': min(safe),
                  'firstMin': int(first.min()), 'lastMin': int(last.min()),
                  'seamMad': float(np.abs(last.astype(np.int16) - first.astype(np.int16)).mean()),
                  'posterMad': poster_mad(video.with_suffix('.jpg'), video, 30), 'sha256': sha(video),
                  'posterSha256': sha(video.with_suffix('.jpg'))}
        result.update(masterContentMadMax=content_max, masterProductMadMax=product_max)
        result.update(worstProductFrame=worst_product_frame, productPixelCountAtWorst=product_pixels_at_worst)
        selection = '+'.join(f'eq(n\\,{i})' for i in (0, 3, 12, 30, 59, 72, 90, 132, 168, 210, 246, 282, 300,
                                                       330, 360, 390, 408, 413))
        run(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-y', '-threads', '4', '-i', video, '-threads', '4', '-vf',
             f'select={selection},scale={256 if w > h else 180}:-2,tile=6x3:padding=4:margin=4:color=0x888888',
             '-frames:v', '1', folder / f'{video.stem}-contact.png'])
        result['pass'] = (info['streams'] == 1 and info['codec'] == 'h264' and info['pixFmt'] == 'yuv420p'
                          and (info['width'], info['height']) == (w, h) and info['fps'] == '24/1'
                          and info['frames'] == frames == 414 and abs(info['duration'] - 17.25) < 1e-3
                          and info['fastStart'] and min(safe) >= 255 - TOLERANCE
                          and result['seamMad'] <= .01 and result['firstMin'] >= 253 and result['lastMin'] >= 253
                          and content_max <= 3 and product_max <= 5
                          and result['posterMad'] is not None and result['posterMad'] < 3)
        results[name] = result
    return results


def poster_mad(poster, video, index):
    still = run(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-threads', '4', '-i', poster, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
    frame = run(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-threads', '4', '-i', video, '-vf', f'select=eq(n\\,{index})', '-frames:v', '1',
                 '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
    a, b = np.frombuffer(still, np.uint8), np.frombuffer(frame, np.uint8)
    return float(np.abs(a.astype(np.int16) - b.astype(np.int16)).mean()) if a.size == b.size else None


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--plan', type=Path, required=True)
    p.add_argument('--frames', type=Path, required=True)
    p.add_argument('--out', type=Path, required=True)
    p.add_argument('--reference', type=Path, required=True)
    p.add_argument('--mission', type=Path)
    p.add_argument('--mission-layout', choices=('landscape', 'portrait'),
                   help='Check only this mission layout; default checks both')
    p.add_argument('--only', default='')
    p.add_argument('--report', type=Path)
    a = p.parse_args()
    results, ok = {}, True
    if a.mission:
        results.update(check_mission(a.mission, a.frames, [a.mission_layout] if a.mission_layout else None))
        ok &= all(r['pass'] for r in results.values())
    jobs = json.loads(a.plan.read_text())['jobs']
    only = set(filter(None, a.only.split(',')))
    assert only <= {j['key'] for j in jobs}
    for job in jobs:
        key = job['key']
        if key == 'h-frame-mission' or (only and key not in only):
            continue
        folder = a.out / key
        evidence = folder / 'qa'
        evidence.mkdir(exist_ok=True)
        loop = [a.frames / key / f'frame_{f:04d}.png' for f in job['final'][:job['loopFrames']]]
        encode_record = json.loads((folder / 'encode.json').read_text())
        closure = encode_record['masterClosureMad']
        closure_ok = closure is not None and closure <= .5
        ok &= closure_ok
        names = [n for n in public_files(key) if n.endswith('.mp4')]
        if key.endswith('-desktop') and key != 'h-frame-desktop':
            names.append(f"{key.rsplit('-', 1)[0]}-loop.mp4")   # provenance master, not shipped
        for name in names:
            video = folder / name
            if name.endswith('-loop.mp4') and name != 'h-frame-loop.mp4':
                result = check_video(video, loop, None, evidence, key)
                result['sha256'] = sha(video)
                result['closureMad'] = closure
                result['pass'] &= closure_ok
                ok &= result['pass']
                results[name] = result
                continue
            result = check_video(video, loop, a.reference / name, evidence, key)
            poster = video.with_suffix('.jpg') if name != 'h-frame-loop.mp4' else folder / 'h-frame-poster.jpg'
            index = round(2 * len(loop) / 3) if key.endswith('-portrait') and key != 'h-frame-portrait' else 0
            result['posterMad'] = poster_mad(poster, video, index)
            result['posterSha256'] = sha(poster)
            result['sha256'] = sha(video)
            result['closureMad'] = closure
            result['pass'] &= closure_ok
            result['pass'] = result['pass'] and result['posterMad'] is not None and result['posterMad'] < 3
            ok &= result['pass']
            results[name] = result
            print(name, 'PASS' if result['pass'] else 'FAIL', flush=True)
    report = {'status': 'PASS' if ok else 'FAIL', 'tolerance': TOLERANCE, 'results': results,
              'scope': 'Every decoded frame of the listed movies', 'missionIncluded': bool(a.mission)}
    (a.report or (a.out / 'qa.json')).write_text(json.dumps(report, indent=2) + '\n', newline='\n')
    print(report['status'])
    raise SystemExit(0 if ok else 1)


if __name__ == '__main__':
    main()
