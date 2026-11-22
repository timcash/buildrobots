"""Install only the four validated #487 mission assets, their manifest, provenance and evidence.

install.py --out <compose/validate output> --site <isolated buildrobots/v1>

A destination file is replaced only if its current bytes are a known edition:
the #482 media, or whatever the site's current src/data/mission-media.json
records (an earlier #487 install), or already the new bytes.
"""
import argparse
import json
from pathlib import Path
import shutil
import compose as C
import validate as V

BASE = {
    'mission-components-4x.mp4': '7171917eab97fc4afc4f72b59e671f3819f58cf1f1ad104bef4316cdb95176d7',
    'mission-components-4x-portrait.mp4': '1b315408d830aa78ba10bd67943ea42c3a0313a9f1f23ca9f1ace443f09ec856',
    'mission-components-4x.jpg': '1fbfb979b34f48d7b68b72389a78340c2a92d59e2a054abdb718fa187ed52a1b',
    'mission-components-4x-portrait.jpg': '79f108fc900c5598760410f2501c960b81a30580a134c86a7ff9b9451dc73b1a',
}
PROVENANCE = ('sources.json', 'encoded.json', 'validation.json', 'placements-landscape.json', 'placements-portrait.json',
              'all-frame-bounds-landscape.json', 'all-frame-bounds-portrait.json', 'probe-landscape.json', 'probe-portrait.json',
              'pixel-occupancy-landscape.json', 'pixel-occupancy-portrait.json')
EVIDENCE = ('contact-landscape.jpg', 'contact-portrait.jpg', 'before-after-hframe-landscape.png', 'before-after-hframe-portrait.png',
            'decoded-portrait-0030.png', 'decoded-portrait-0150.png', 'decoded-portrait-0210.png', 'decoded-portrait-0264.png',
            'decoded-portrait-0330.png', 'decoded-landscape-0150.png', 'decoded-landscape-0264.png', 'decoded-landscape-0330.png')


def install(a):
    out, site = a.out.resolve(), a.site.resolve()
    encoded = json.loads((out / 'encoded.json').read_text())
    qa = json.loads((out / 'validation.json').read_text())
    assert set(encoded) == set(qa) == {'portrait', 'landscape'}
    manifest_path = site / 'src/data/mission-media.json'
    known = {name: {sha} for name, sha in BASE.items()}
    if manifest_path.exists():
        for variant in json.loads(manifest_path.read_text())['variants'].values():
            for asset in (variant['video'], variant['poster']):
                known[Path(asset['path']).name].add(asset['sha256'])
    manifest = {'edition': 'component-framing-487-r2', 'fps': 24, 'frames': 414, 'duration': 17.25,
                'sourceSpeed': 4, 'posterFrame': 30, 'variants': {}}
    for layout, item in encoded.items():
        assert qa[layout]['status'] == 'PASS' and qa[layout]['heldPixelClipping'] == 0
        assert item['heldClipped'] == 0
        assert item['sha256'] == qa[layout]['videoSha256'] == C.sha(out / item['video'])
        poster = Path(item['video']).with_suffix('.jpg').name
        assert item['posterSha256'] == qa[layout]['posterSha256'] == C.sha(out / poster)
        for filename in (item['video'], poster):
            target = site / 'public/media' / filename
            expected = C.sha(out / filename)
            assert target.is_file() and C.sha(target) in known[filename] | {expected}, f'Unexpected destination bytes: {target}'
            shutil.copyfile(out / filename, target)
            assert C.sha(target) == expected
        manifest['variants'][layout] = {
            'video': {'path': 'media/' + item['video'], 'sha256': item['sha256'], 'bytes': item['bytes']},
            'poster': {'path': 'media/' + poster, 'sha256': item['posterSha256'], 'bytes': item['posterBytes']},
            'width': item['dimensions'][0], 'height': item['dimensions'][1],
            'productsBandEnd': C.SAFE[layout], 'crf': item['crf'], 'budgetMiB': V.BUDGET_MIB[layout],
        }
    C.save(manifest_path, manifest)
    for folder, names in (('provenance', PROVENANCE), ('evidence', EVIDENCE)):
        (C.HERE / folder).mkdir(exist_ok=True)
        for name in names:
            shutil.copyfile(out / name, C.HERE / folder / name)
    print(json.dumps(manifest, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--site', type=Path, required=True)
    install(parser.parse_args())
