"""Decode, compare and measure every #487 mission frame, then emit review images.

validate.py --reuse <first-pass evidence with verified #482 native caches> --out <compose evidence folder>

Occupancy and clipping are measured on the DECODED movie's pixels: for every
held component appearance, the non-white bounding box inside that component's
own tile. "Before" is the #482 composition rebuilt from the same verified
native caches with the #482 crop, slot and fit, measured the same way.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess
import compose as C
import numpy as np

# A pixel is product, not canvas, when its Rec.601 luma is below this. Luma, not
# the darkest channel: 4:2:0 chroma bleed tints white canvas beside saturated
# blue parts (e.g. a 255,255,244 pixel) without being product.
INK = 245
BUDGET_MIB = {'landscape': 5.5, 'portrait': 4}
FIRST_PASS_VALIDATION_SHA256 = '6afff43ea8e49ee61eb7269b67fa38816e35f54fc3b580a67f2a4ebee8a77a8d'


def cadence(video):
    command = ['ffprobe', '-threads', '4', '-v', 'error', '-show_frames', '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', str(video)]
    frames = json.loads(subprocess.check_output(command, creationflags=C.FLAGS))['frames']
    assert len(frames) == 414
    maximum_error = max(abs(float(frame['best_effort_timestamp_time']) - n / 24) for n, frame in enumerate(frames))
    assert maximum_error < .000001
    return {'timestampsChecked': len(frames), 'maximumTimestampErrorSeconds': maximum_error}


def ink_box(image):
    mask = image.astype(np.float32) @ np.array([.299, .587, .114], np.float32) < INK
    if not mask.any():
        return None
    ys, xs = np.nonzero(mask)
    return [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]


def pixel_box(frame, tile, w, safe):
    left, top, iw, ih = tile
    x0, y0, x1, y1 = max(0, left), max(0, top), min(w, left + iw), min(safe, top + ih)
    box = ink_box(frame[y0:y1, x0:x1])
    return None if box is None else [box[0] + x0, box[1] + y0, box[2] + x0, box[3] + y0]


def old_frame(item, layout, local, image):
    """The #482 tile for this pose on a white canvas (WHITE.canvas geometry, no codec)."""
    w, h = C.SIZE[layout]
    x, y, cw, ch = item['oldCrop']
    image = image[y:y + ch, x:x + cw]
    if item['groupSize'] == 2:
        if layout == 'landscape':
            (cx, cy), box = ((335, 265) if item['slot'] == 0 else (945, 265)), (575, 430)
        else:
            (cx, cy), box = ((360, 204) if item['slot'] == 0 else (360, 552)), (610, 328)
    else:
        (cx, cy), box = (w / 2, 260 if layout == 'landscape' else 374), ((1040, 470) if layout == 'landscape' else (670, 710))
    scale = min(box[0] / cw, box[1] / ch) * (.84 + .16 * math.sin(math.pi * local / (item['outputFrames'] - 1)))
    iw, ih = round(cw * scale), round(ch * scale)
    left, top = round(cx - iw / 2), round(cy - ih / 2)
    canvas = np.full((h, w, 3), 255., np.float32)
    tile = C.WHITE.resize_premultiplied(image, iw, ih)
    canvas[top:top + ih, left:left + iw] = tile[..., :3] + canvas[top:top + ih, left:left + iw] * (1 - tile[..., 3:4] / 255)
    return np.clip(np.rint(canvas), 0, 255).astype(np.uint8)


def read_frame(pipe, size):
    data = pipe.read(size)
    assert len(data) == size, (len(data), size)
    return data


def validate(a):
    out, reuse = a.out.resolve(), a.reuse.resolve()
    all_items = C.items_from(out)
    first = json.loads((reuse / 'sources.json').read_text())
    assert C.sha(reuse / 'sources.json') == C.FIRST_PASS_SOURCES_SHA256
    first_by = {(c['layout'], c['id']): c for c in first['components']}
    assert C.sha(reuse / 'validation.json') == FIRST_PASS_VALIDATION_SHA256
    first_qa = json.loads((reuse / 'validation.json').read_text())
    encoded = json.loads((out / 'encoded.json').read_text())
    previous = out / 'validation.json'
    report = json.loads(previous.read_text()) if previous.exists() else {}
    for layout, (w, h) in C.SIZE.items():
        if a.layout and layout != a.layout:
            continue
        # A fresh decode must not inherit an earlier result, nor its sample images.
        report.pop(layout, None)
        safe = C.SAFE[layout]
        items = [i for i in all_items if i['layout'] == layout]
        slots = C.placements(items, layout)
        video = out / encoded[layout]['video']
        assert C.sha(video) == encoded[layout]['sha256']
        probe_command = ['ffprobe', '-threads', '4', '-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', str(video)]
        probe = json.loads(subprocess.check_output(probe_command, creationflags=C.FLAGS))
        C.save(out / f'probe-{layout}.json', probe)
        assert len(probe['streams']) == 1
        stream = probe['streams'][0]
        assert (stream['width'], stream['height'], stream['codec_name'], stream['pix_fmt'], stream['r_frame_rate'], int(stream['nb_read_frames'])) == (w, h, 'h264', 'yuv420p', '24/1', 414)
        assert float(probe['format']['duration']) == 17.25
        cadence_result = cadence(video)
        data = video.read_bytes()
        assert data.index(b'moov') < data.index(b'mdat')
        assert video.stat().st_size <= BUDGET_MIB[layout] * 1024 * 1024, f'{video.name} over {BUDGET_MIB[layout]} MiB'
        command = ['ffmpeg', '-v', 'error', '-xerror', '-filter_threads', '4', '-threads', '4', '-i', str(video),
                   '-threads', '4', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
        log = (out / f'decode-{layout}.log').open('wb')
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=log, creationflags=C.FLAGS)
        first_frame = previous = last = poster_frame = None
        unique = set()
        changes = []
        worst_frame = worst_product = worst_outside = 0.
        worst_where = None
        # Regenerated review images for this layout replace any earlier run's.
        for stale in [*out.glob(f'decoded-{layout}-*.png'), out / f'contact-{layout}.jpg', out / f'before-after-hframe-{layout}.png']:
            stale.unlink(missing_ok=True)
        white_min = 255
        pixels = {i['id']: [] for i in items}
        clipped = []
        overlapped = []
        decoded = {}
        # Representative pose: the held middle frame (ties take the earlier one).
        representative = {i['id']: i['start'] + (i['outputFrames'] - 1) // 2 for i in items}
        for n in range(414):
            frame = np.frombuffer(read_frame(process.stdout, w * h * 3), np.uint8).reshape(h, w, 3)
            unique.add(hashlib.sha256(frame).hexdigest())
            reference, measured = C.render(layout, n, items, slots, out)
            difference = np.abs(frame.astype(np.int16) - reference.astype(np.int16))
            worst_frame = max(worst_frame, float(difference.mean()))
            white_min = min(white_min, int(frame[safe:].min()))
            for component in measured:
                if not component['held']:
                    continue
                assert not component['clipped']
                x0, y0, x1, y1 = component['bounds']
                product_error = float(difference[max(0, math.floor(y0)):min(h, math.ceil(y1)),
                                                 max(0, math.floor(x0)):min(w, math.ceil(x1))].mean())
                worst_product = max(worst_product, product_error)
                # A partner's six-frame exit (#480 timing) can slide across this tile;
                # its ink is not this component's, so that pose is not pixel-measured.
                left, top, iw, ih = component['tile']
                if any(o is not component and o['tile'][0] < left + iw and left < o['tile'][0] + o['tile'][2]
                       and o['tile'][1] < top + ih and top < o['tile'][1] + o['tile'][3] for o in measured):
                    overlapped.append({'frame': n, 'id': component['id']})
                    continue
                box = pixel_box(frame, component['tile'], w, safe)
                assert box is not None, (layout, n, component['id'])
                # Decoded ink must stay within the native-alpha geometry (codec/AA slack 3 px).
                outside = max(x0 - box[0], y0 - box[1], box[2] - x1, box[3] - y1, 0)
                if outside > worst_outside:
                    worst_outside, worst_where = outside, (n, component['id'], [round(v, 1) for v in component['bounds']], box)
                if box[0] <= 0 or box[1] <= 0 or box[2] >= w or box[3] >= safe:
                    clipped.append({'frame': n, 'id': component['id'], 'box': box})
                pixels[component['id']].append({'frame': n, 'local': component['local'], 'box': box})
            if previous is not None:
                changes.append(float(np.abs(frame.astype(np.int16) - previous.astype(np.int16)).mean()))
            if n == 0:
                first_frame = frame.copy()
            if n == 30:
                poster_frame = frame.copy()
            if n in representative.values():
                decoded[n] = frame.copy()
            if n in C.WHITE.SAMPLES:
                C.png(out / f'decoded-{layout}-{n:04d}.png', frame)
            previous = frame.copy()
            last = previous
            if n % 96 == 0:
                print(f'QA {layout} {n}/414 frameMAE={worst_frame:.4f} productMAE={worst_product:.4f}', flush=True)
        assert not process.stdout.read(1), 'Unexpected extra output frame'
        assert process.wait() == 0
        log.close()
        held_count = sum(len(rows) for rows in pixels.values())
        print(f'PIXEL CLIPPING {layout}: {len(clipped)} of {held_count} pixel-measured held appearances '
              f'({len(overlapped)} overlapped by a partner exit, geometry-checked only); '
              f'worst ink outside geometry {worst_outside:.2f}px at {worst_where}', flush=True)
        assert len(overlapped) <= 12, overlapped
        assert not clipped, clipped[:5]
        assert worst_outside <= 3
        assert white_min >= 253 and worst_frame <= 3 and worst_product <= 5, (white_min, worst_frame, worst_product)
        seam = float(np.abs(first_frame.astype(np.int16) - last.astype(np.int16)).mean())
        assert seam <= .01 and len(unique) >= 400 and sum(x > .1 for x in changes) >= 350
        poster = video.with_suffix('.jpg')
        decoded_poster = subprocess.check_output(['ffmpeg', '-v', 'error', '-filter_threads', '4', '-threads', '4',
                                                  '-i', str(poster), '-threads', '4', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], creationflags=C.FLAGS)
        poster_error = float(np.abs(np.frombuffer(decoded_poster, np.uint8).reshape(h, w, 3).astype(np.int16) - poster_frame.astype(np.int16)).mean())
        assert poster_error <= 3
        C.save(out / f'pixel-occupancy-{layout}.json', {'ink': INK, 'productsBandEnd': safe, 'components': pixels})
        measured = {}
        for item in items:
            rows = pixels[item['id']]
            mid = next(row for row in rows if row['frame'] == representative[item['id']])
            local, box = mid['local'], mid['box']
            # #482 used the portrait native for both layouts, and the wide camera for the H-frame.
            old_source = first_by[('landscape', 'h-frame')] if item['id'] == 'h-frame' else first_by[('portrait', item['id'])]
            old_layout = 'landscape' if item['id'] == 'h-frame' else 'portrait'
            old_cache = reuse / 'native' / f"{old_layout}-{item['id']}-{local:03d}.npy"
            assert C.sha(old_cache) == old_source['frames'][local]['cacheSha256']
            before = ink_box(old_frame(item, layout, local, np.load(old_cache, allow_pickle=False)))
            bw, bh = before[2] - before[0], before[3] - before[1]
            aw, ah = box[2] - box[0], box[3] - box[1]
            previous_pass = first_qa[layout]['occupancy'][item['id']]['after']
            measured[item['id']] = {'nativeKey': item['nativeKey'], 'representativeOutputFrame': item['start'] + local,
                'method': 'decoded non-white bounding box inside the component tile',
                'before482': {'width': bw, 'height': bh, 'box': before},
                'firstPass487Geometry': {'width': previous_pass['width'], 'height': previous_pass['height']},
                'after': {'width': aw, 'height': ah, 'box': box, 'bandBoxAreaFraction': aw * ah / (w * safe)},
                'widthRatio': aw / bw, 'heightRatio': ah / bh, 'boxAreaRatio': aw * ah / (bw * bh),
                'heldFramesChecked': len(rows), 'heldClippingCount': sum(1 for c in clipped if c['id'] == item['id'])}
            if item['id'] == 'h-frame':
                pair = np.concatenate([old_frame(item, layout, local, np.load(old_cache, allow_pickle=False)),
                                       np.full((h, 16, 3), 200, np.uint8), decoded[representative['h-frame']]], axis=1)
                C.png(out / f'before-after-hframe-{layout}.png', pair)
        contact = out / f'contact-{layout}.jpg'
        expression = '+'.join(f'eq(n\\,{n})' for n in C.WHITE.SAMPLES)
        subprocess.run(['ffmpeg', '-v', 'error', '-n', '-filter_threads', '4', '-threads', '4', '-i', str(video),
                        '-vf', f'select={expression},scale=240:-1,tile=6x4:padding=4:color=white',
                        '-threads', '4', '-frames:v', '1', '-q:v', '2', str(contact)], check=True, creationflags=C.FLAGS)
        report[layout] = {'status': 'PASS', 'dimensions': [w, h], 'productsBandEnd': safe, 'decodedFrames': 414,
            'uniqueFrames': len(unique), 'changedFramePairsAboveMAD0_1': sum(x > .1 for x in changes), 'safeAreaMin': white_min,
            'maximumFrameMAE': worst_frame, 'maximumProductBoxMAE': worst_product, 'posterMAE': poster_error,
            'seamMAE': seam, 'heldAppearances': held_count + len(overlapped), 'pixelMeasuredHeldAppearances': held_count,
            'overlappedByPartnerExit': overlapped, 'heldPixelClipping': len(clipped),
            'maximumInkOutsideGeometryPx': worst_outside, 'budgetMiB': BUDGET_MIB[layout], 'bytes': video.stat().st_size,
            'occupancy': measured, 'decodeCommand': command,
            'videoSha256': C.sha(video), 'posterSha256': C.sha(poster), 'contactSheetSha256': C.sha(contact),
            **cadence_result}
        C.save(out / 'validation.json', report)
        print(json.dumps({'layout': layout, 'status': 'PASS', 'H-frame': measured['h-frame']}), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reuse', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--layout', choices=tuple(C.SIZE))
    validate(parser.parse_args())
