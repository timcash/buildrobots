"""Verify complete native render receipts and produce compact measured provenance."""
import argparse
import hashlib
import json
from pathlib import Path
import struct

HERE = Path(__file__).resolve().parent
def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()

p = argparse.ArgumentParser()
p.add_argument('--frames', type=Path, required=True)
p.add_argument('--logs', type=Path, required=True)
p.add_argument('--out', type=Path, required=True)
a = p.parse_args()
plan = json.loads((HERE / 'plan.json').read_text())
audit = {(r['id'], r['variant']): r for r in json.loads((HERE / 'audit/scene-audit.json').read_text())}
timings = {}
for path in a.logs.glob('final-worker*.jsonl'):
    for line in path.read_text().splitlines():
        row = json.loads(line)
        key = (row['key'], row['frame'])
        assert key not in timings, f'Duplicate rendered frame: {key}'
        timings[key] = row
result = {'status': 'PASS', 'blenderVersion': None, 'device': 'OPTIX',
          'gpu': 'NVIDIA GeForce RTX 5090', 'nativeFrameFormat': '8-bit straight-alpha RGBA PNG',
          'renderRecipeSha256': sha(HERE / 'render_white.py'), 'scenes': {}}
total_bytes = 0
for job in plan['jobs']:
    key = job['key']; folder = a.frames / key
    scene_sha = sha(HERE / 'scenes-flat' / job['scene'])
    expected_names = {f'frame_{f:04d}.png' for f in job['final']}
    assert {p.name for p in folder.glob('frame_*.png')} == expected_names, f'{key}: incomplete/unexpected frames'
    name, variant = key.rsplit('-', 1)
    expected_size = [1280, 720] if key == 'h-frame-mission' else audit[(name, variant)]['dimensions']
    frame_hashes, seconds, settings = [], [], None
    byte_count = 0
    for f in job['final']:
        path = folder / f'frame_{f:04d}.png'
        data = path.read_bytes(); receipt = json.loads(path.with_suffix('.json').read_text())
        identity = receipt['identity']
        assert hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest() == receipt['identitySha256']
        assert receipt['frame'] == f and receipt['sha256'] == hashlib.sha256(data).hexdigest()
        assert identity['sceneSha256'] == scene_sha and identity['scriptSha256'] == result['renderRecipeSha256']
        assert identity['key'] == key and identity['frames'] == job['final'] and identity['size'] == expected_size
        assert data[:8] == b'\x89PNG\r\n\x1a\n' and data[12:16] == b'IHDR' and data[-8:-4] == b'IEND'
        w, h, depth, kind = struct.unpack('>IIBB', data[16:26])
        assert [w, h] == expected_size and depth == 8 and kind == 6
        if settings is None: settings = identity
        assert identity == settings
        log = timings[(key, f)]
        for field in ('samples', 'denoiser', 'device', 'blender', 'denoisingUseGpu'):
            assert log[field] == identity[field]
        if job['samples'] is not None: assert identity['samples'] == job['samples']
        if job['denoiser'] is not None: assert identity['denoiser'] == job['denoiser']
        assert identity['device'] == 'OPTIX' and identity['denoisingUseGpu']
        frame_hashes.append([f, receipt['sha256']]); seconds.append(log['seconds']); byte_count += len(data)
    result['blenderVersion'] = settings['blender']
    result['scenes'][key] = {'sceneSha256': scene_sha, 'frames': len(job['final']), 'size': expected_size,
        'samples': settings['samples'], 'denoiser': settings['denoiser'], 'denoisingUseGpu': True,
        'rgbaBytes': byte_count, 'meanRenderSeconds': sum(seconds) / len(seconds), 'workerRenderSeconds': sum(seconds),
        'orderedFrameHashesSha256': hashlib.sha256(json.dumps(frame_hashes, separators=(',', ':')).encode()).hexdigest(),
        'receiptAndContentVerification': 'PASS'}
    total_bytes += byte_count
    print('VERIFIED', key, len(job['final']), flush=True)
assert len(timings) == sum(r['frames'] for r in result['scenes'].values()) == plan['totalFinalFrames'] == 5248
result.update(totalFrames=5248, totalRgbaBytes=total_bytes,
              totalWorkerRenderSeconds=sum(r['workerRenderSeconds'] for r in result['scenes'].values()))
a.out.write_text(json.dumps(result, indent=2) + '\n', newline='\n')
print('PASS: 5248 source/settings/content-verified native RGBA frames')
