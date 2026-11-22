"""Package the NEW portrait H-frame camera render for build-1, or verify what returns.

  prepare_portrait_build1.py package --out <fresh local dir>
  prepare_portrait_build1.py verify-return --phase preview|final --archive <zip> --hash-file <zip.sha256>
      --package <same local package dir> --out <fresh local dir>

No SSH, Git mutation, rendering, installation or publication happens here. The
package holds render_white.py byte-identical to white-482 (so receipts carry the
same reviewed script hash), the one new scene, a one-job plan and the wrapper.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import struct
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
KEY = 'h-frame-mission-portrait'
SCENE = 'h-frame/h-frame-mission-portrait-white.blend'
FINAL = list(range(601, 1698, 8))
PREVIEW = [601, 1153, 1289, 1697]
REMOTE = 'C:/amr-render/component-framing-487-portrait-20261110-r1'


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def save(path, data):
    path.write_text(json.dumps(data, indent=2) + '\n', encoding='utf-8', newline='\n')


def package(destination):
    destination = destination.resolve()
    assert not destination.exists(), 'Choose a fresh local package directory'
    record = json.loads((HERE / 'provenance/portrait-camera.json').read_text())
    scene = ROOT / record['scene']['path']
    assert sha(scene) == record['scene']['sha256'], 'Portrait scene changed since its camera record'
    assert sha(HERE / 'make_portrait_camera.py') == record['builderSha256'], 'Builder changed; rebuild the scene'
    script = ROOT / 'blender/buildrobots/white-482/render_white.py'
    reviewed = json.loads((HERE / 'provenance/sources.json').read_text())['renderScriptSha256']
    assert sha(script) == reviewed, 'render_white.py differs from the reviewed #482 renderer'
    payload = destination / 'payload'
    (payload / 'scenes/h-frame').mkdir(parents=True)
    shutil.copyfile(scene, payload / 'scenes' / SCENE)
    shutil.copyfile(script, payload / 'render_white.py')
    shutil.copyfile(HERE / 'build1_render.ps1', payload / 'build1_render.ps1')
    # The #482 mission job, with only key/scene changed: same frames, scene samples/denoiser.
    plan = {'issue': 487, 'jobs': [{'key': KEY, 'scene': SCENE, 'final': FINAL, 'preview': PREVIEW,
            'samples': None, 'denoiser': None, 'fullPreview': True, 'loopFrames': len(FINAL)}],
            'totalFinalFrames': len(FINAL)}
    save(payload / 'plan.json', plan)
    inventory = [{'path': str(p.relative_to(payload)).replace('\\', '/'), 'sha256': sha(p), 'bytes': p.stat().st_size}
                 for p in sorted(payload.rglob('*')) if p.is_file()]
    manifest = payload / 'package-manifest.json'
    save(manifest, {'issue': 487, 'purpose': 'fresh native portrait H-frame whole-cell camera render',
                    'sceneRecordSha256': sha(HERE / 'provenance/portrait-camera.json'), 'files': inventory})
    archive = destination / 'package.zip'
    with zipfile.ZipFile(archive, 'x', zipfile.ZIP_DEFLATED) as bundle:
        for path in sorted(payload.rglob('*')):
            if path.is_file():
                bundle.write(path, str(path.relative_to(payload)).replace('\\', '/'))
    info = {'archive': str(archive), 'archiveSha256': sha(archive), 'archiveBytes': archive.stat().st_size,
            'manifestSha256': sha(manifest), 'files': inventory, 'remoteRoot': REMOTE}
    save(destination / 'package-info.json', info)
    print(json.dumps(info, indent=2))


def rgba_png_size(data):
    assert data[:8] == b'\x89PNG\r\n\x1a\n' and data[12:16] == b'IHDR' and data[-8:-4] == b'IEND'
    width, height, depth, kind = struct.unpack('>IIBB', data[16:26])
    assert depth == 8 and kind == 6, 'Expected 8-bit RGBA'
    return [width, height]


def verify_return(phase, archive, hash_file, package_dir, destination):
    destination = destination.resolve()
    assert sha(archive) == hash_file.read_text().split()[0], 'Returned ZIP hash mismatch'
    assert not destination.exists(), 'Choose a fresh extraction directory'
    uploaded = json.loads((package_dir / 'payload/package-manifest.json').read_text())
    plan = json.loads((package_dir / 'payload/plan.json').read_text())
    record = json.loads((HERE / 'provenance/portrait-camera.json').read_text())
    frames = plan['jobs'][0][phase]
    with zipfile.ZipFile(archive) as bundle:
        # Windows PowerShell 5.1 Compress-Archive may store backslash separators.
        lookup = {n.replace('\\', '/'): n for n in bundle.namelist() if not n.endswith(('/', '\\'))}
        names = list(lookup)
        assert len(names) == len([n for n in bundle.namelist() if not n.endswith(('/', '\\'))]), 'Duplicate archive entries'
        for name in names:
            assert ':' not in name and not name.startswith('/') and '..' not in name.split('/'), name

        def read(name):
            return bundle.read(lookup[name])
        assert json.loads(read('package-manifest.json')) == uploaded, 'Different uploaded package'
        assert json.loads(read('plan.json')) == plan
        expected = {f'{phase}/{KEY}/frame_{n:04d}.{ext}' for n in frames for ext in ('png', 'json')}
        assert expected <= set(names), sorted(expected - set(names))[:5]
        assert not [n for n in names if n.startswith(f'{phase}/') and n not in expected], 'Unexpected frame files'
        script_sha = next(f['sha256'] for f in uploaded['files'] if f['path'] == 'render_white.py')
        scene_sha = next(f['sha256'] for f in uploaded['files'] if f['path'] == f'scenes/{SCENE}')
        assert scene_sha == record['scene']['sha256']
        receipts = []
        for n in frames:
            png = read(f'{phase}/{KEY}/frame_{n:04d}.png')
            receipt = json.loads(read(f'{phase}/{KEY}/frame_{n:04d}.json'))
            identity = receipt['identity']
            assert receipt['identitySha256'] == hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
            assert receipt['sha256'] == hashlib.sha256(png).hexdigest() and receipt['frame'] == n
            assert identity['sceneSha256'] == scene_sha and identity['scriptSha256'] == script_sha
            assert identity['key'] == KEY and identity['device'] == 'OPTIX' and identity['blender'] == '5.1.2'
            assert rgba_png_size(png) == identity['size'] == record['resolution']
            receipts.append({'frame': n, 'sha256': receipt['sha256'], 'identitySha256': receipt['identitySha256']})
        destination.mkdir(parents=True)
        for name, original in lookup.items():
            target = destination / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(bundle.read(original))
    save(destination / 'returned-verification.json', {'phase': phase, 'archiveSha256': sha(archive),
         'frames': len(receipts), 'receipts': receipts, 'status': 'PASS'})
    print(f'PASS: {len(receipts)} {phase} OptiX RGBA frames, receipts, scene and script hashes verified in {destination}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    build = commands.add_parser('package')
    build.add_argument('--out', type=Path, required=True)
    verify = commands.add_parser('verify-return')
    verify.add_argument('--phase', choices=('preview', 'final'), required=True)
    verify.add_argument('--archive', type=Path, required=True)
    verify.add_argument('--hash-file', type=Path, required=True)
    verify.add_argument('--package', type=Path, required=True)
    verify.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    if args.command == 'package':
        package(args.out)
    else:
        verify_return(args.phase, args.archive, args.hash_file, args.package, args.out)
