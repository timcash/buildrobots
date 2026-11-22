"""Bounded higher-quality small-rendition selection; never modifies native frames.

Tests CRF24, 23, 22 in order, retaining the first/smallest passing encode within
the existing source-master download bound. Original CRF27 and every candidate's
quantitative checks remain in the selection record. Does not install media.
"""
import argparse
import json
from pathlib import Path
import shutil
from deliver import run, sha
from qa import check_video

p = argparse.ArgumentParser()
p.add_argument('--key', required=True)
p.add_argument('--plan', type=Path, required=True)
p.add_argument('--frames', type=Path, required=True)
p.add_argument('--encoded', type=Path, required=True)
p.add_argument('--reference', type=Path, required=True)
p.add_argument('--out', type=Path, required=True)
p.add_argument('--max-bytes', type=int, required=True)
a = p.parse_args()
job = next(j for j in json.loads(a.plan.read_text())['jobs'] if j['key'] == a.key)
name = a.key.rsplit('-', 1)[0]
assert a.key.endswith('-desktop') and name != 'h-frame'
loop = [a.frames / a.key / f'frame_{f:04d}.png' for f in job['final'][:job['loopFrames']]]
master = a.encoded / a.key / f'{name}-loop.mp4'
a.out.mkdir(parents=True, exist_ok=True)
record = {'key': a.key, 'originalCrf': 27, 'acceptanceCeiling': 4,
          'sourceMasterSha256': sha(master), 'maxBytes': a.max_bytes, 'candidates': [], 'status': 'FAIL'}
for crf in (24, 23, 22):
    folder = a.out / f'{name}-small-crf{crf}'
    folder.mkdir(exist_ok=False)
    shutil.copyfile(master, folder / master.name)
    video = folder / f'component-{name}-small.mp4'
    run(['ffmpeg', '-filter_threads', '4', '-filter_complex_threads', '4', '-v', 'error', '-n', '-threads', '4',
         '-i', master, '-map', '0:v:0', '-an', '-sn', '-dn', '-map_metadata', '-1',
         '-vf', 'scale=min(720\\,iw):-2:flags=lanczos', '-threads', '4', '-c:v', 'libx264',
         '-preset', 'slow', '-crf', str(crf), '-profile:v', 'high', '-level:v', '4.0', '-pix_fmt', 'yuv420p',
         '-g', '48', '-keyint_min', '48', '-sc_threshold', '0', '-movflags', '+faststart', video])
    evidence = folder / 'qa'
    evidence.mkdir()
    result = check_video(video, loop, a.reference / video.name, evidence, a.key)
    result.update(crf=crf, bytes=video.stat().st_size, sha256=sha(video))
    result['pass'] &= result['bytes'] < a.max_bytes
    record['candidates'].append(result)
    if result['pass']:
        record.update(status='PASS', selectedCrf=crf, selectedFile=f'{folder.name}/{video.name}')
    (a.out / f'{name}-selection.json').write_text(json.dumps(record, indent=2) + '\n', newline='\n')
    print(json.dumps({'crf': crf, 'pass': result['pass'], 'productMad': result['masterProductMadMax'],
                      'bytes': result['bytes']}), flush=True)
    if result['pass']:
        break
assert record['status'] == 'PASS', 'No bounded quality candidate passes; do not weaken QA'
