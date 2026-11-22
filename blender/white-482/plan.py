"""Write plan.json: every white-482 native render and its exact frame list.

python plan.py --out <stage>/plan.json
Totals: 9 desktop + 9 portrait + 2 production H-frame sets = 5,110 frames
(including 20 closure frames) plus 138 mission H-frame frames = 5,248.
"""
import argparse
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
IDS = ('servomotor', 'reducer', 'ethercat-servo-drive', 'industrial-camera',
       'industrial-fiber-laser', 'ai-chips', 'batteries', 'rosie', 'rosie-tasks')
HFRAME = list(range(1018, 2123, 2)) + [2124]          # 553 loop frames + closure
MISSION = [601 + 8 * k for k in range(138)]           # 4x of the 601..1705 step-2 master


def plan():
    audit = {(x['id'], x['variant']): x for x in json.loads((HERE / 'audit/scene-audit.json').read_text())}
    jobs = []
    for variant, suffix in (('desktop', 'white'), ('portrait', 'portrait-white')):
        for name in IDS:
            start, end, step = audit[(name, variant)]['frames']
            assert (start, step) == (1, 1)
            jobs.append({'key': f'{name}-{variant}', 'scene': f'{name}/{name}-{suffix}.blend',
                         'final': list(range(1, end + 2)), 'preview': [1, end // 3, 2 * end // 3, end + 1],
                         # Desktop: the scene's own production samples/denoiser. Portrait:
                         # 16 samples (in scene) with OptiX denoising, as render_portrait.py.
                         'samples': None, 'denoiser': 'OPTIX' if variant == 'portrait' else None,
                         'fullPreview': True, 'loopFrames': end})
    for variant, scene in (('desktop', 'h-frame-loop-white.blend'), ('portrait', 'h-frame-portrait-white.blend')):
        jobs.append({'key': f'h-frame-{variant}', 'scene': f'h-frame/{scene}', 'final': HFRAME,
                     'preview': [1018, 1110, 1370, 1630, 2010, 2124], 'samples': 32, 'denoiser': None,
                     'fullPreview': True, 'loopFrames': 553})
    # Original wide master was rendered with the scene's own 10 samples.
    jobs.append({'key': 'h-frame-mission', 'scene': 'h-frame/h-frame-mission-white.blend', 'final': MISSION,
                 'preview': [601, 601 + 8 * 69, 1697], 'samples': None, 'denoiser': None,
                 'fullPreview': True, 'loopFrames': 138})
    total = sum(len(j['final']) for j in jobs)
    assert total == 5248, total
    assert sum(len(j['final']) for j in jobs if j['key'] != 'h-frame-mission') == 5110
    return {'jobs': jobs, 'totalFinalFrames': total}


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--out', type=Path, required=True)
    a = p.parse_args()
    assert not a.out.exists(), a.out
    a.out.write_text(json.dumps(plan(), indent=1) + '\n')
    print('PLAN', a.out)
