"""Verify and assemble four disjoint, identical OptiX batches; never renders.

python assemble_batches.py --root .render/h-frame/<run-id> --output <fresh-folder>
The full PNG sequence is decoded by encode_validate_loop.py before installation.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct

p = argparse.ArgumentParser()
p.add_argument('--root', type=Path, required=True)
p.add_argument('--output', type=Path, required=True)
p.add_argument('--portrait', action='store_true')
a = p.parse_args()
expected = list(range(1018,2125,2))
reports, images, hashes = [], {}, {}
signature = None
for index in range(4):
    batch = a.root/f'final-batch-{index}'
    report = json.loads((batch/'render-provenance.json').read_text())
    transfer = json.loads((a.root/f'final-batch-{index}-transfer.json').read_text())
    assert transfer['status'] == 'PASS'
    assert report['frames'] == expected[index::4] == report['rendered']
    assert report['reused'] == [] and report['host'].lower() == 'build-1'
    assert report['device'] == 'OPTIX' and report['samples'] == 32
    assert report['dimensions'] == ([720,1280] if a.portrait else [1280,720]) and report['denoising'] is True
    current = {key: report[key] for key in ('scene','host','platform','blender','mode','device',
                                          'samples','dimensions','threads','denoising')}
    assert signature is None or current == signature, 'Batches differ in render settings'
    signature = current
    for frame in report['frames']:
        image = batch/f'frame_{frame:04d}.png'
        digest = hashlib.sha256(image.read_bytes()).hexdigest()
        assert digest == transfer['files'][image.name]
        with image.open('rb') as stream:
            header = stream.read(24)
        assert header[:8] == b'\x89PNG\r\n\x1a\n'
        assert list(struct.unpack('>II', header[16:24])) == report['dimensions']
        assert frame not in images, 'Overlapping batches'
        images[frame], hashes[image.name] = image, digest
    reports.append(report)
assert sorted(images) == expected and len(images) == 554
a.output.mkdir(parents=True,exist_ok=False)
for frame,image in sorted(images.items()):
    target = a.output/image.name
    try:
        os.link(image,target)
    except OSError:
        shutil.copy2(image,target)
aggregate = dict(**signature,frames=expected,rendered=expected,reused=[],
                 assembly='Four disjoint OptiX batches with identical settings; no CPU frames',
                 seconds=sum(r['seconds'] for r in reports),
                 seconds_definition='Sum of concurrent batch wall times, not elapsed wall time',
                 batches=reports,sha256=hashes)
(a.output/'render-provenance.json').write_text(json.dumps(aggregate,indent=2)+'\n')
print('PASS: assembled 554 SHA256-verified OptiX PNGs with identical settings; no CPU reuse')
