"""Read-only installed portrait checks, including preservation of landscape assets."""
import hashlib
import json
from pathlib import Path

from encode_portrait import VIDEO, POSTER, validate
from encode_validate_loop import sha

ROOT = Path(__file__).resolve().parents[4]
SITE = ROOT / 'buildrobots/v1'
EVIDENCE = ROOT / 'blender/buildrobots/component-renders/render-validation/h-frame-portrait'


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def main():
    data = json.loads((SITE / 'src/data/component-media.json').read_text(encoding='utf-8'))
    entry = data['h-frame']['renditions']['portrait']
    info = validate(SITE / 'public/media' / VIDEO, SITE / 'public/media' / POSTER)
    assert entry == dict(video=f'media/{VIDEO}', poster=f'media/{POSTER}',
        **{k: info[k] for k in ('width', 'height', 'codec', 'profile', 'fps', 'duration', 'bytes')},
        posterBytes=(SITE / 'public/media' / POSTER).stat().st_size, sha256=info['sha256'])
    report = json.loads((EVIDENCE / 'media-validation.json').read_text(encoding='utf-8'))
    review = json.loads((EVIDENCE / 'visual-review.json').read_text(encoding='utf-8'))
    assert report['media'][VIDEO] == info and report['closure_frame_excluded']
    assert report['master_closure_mad'] < .75 and review['status'] == 'PASS'
    for name in (VIDEO, POSTER):
        assert sha(SITE / 'public/media' / name) == review['reviewed_media_sha256'][name]
    assert sha(Path(__file__).with_name('h-frame-portrait.blend')) == report['scene_sha256']
    assert sha(Path(__file__).with_name('encode_portrait.py')) == report['encode_script_sha256']
    preserved = json.loads((EVIDENCE / 'preservation.json').read_text(encoding='utf-8'))
    for name, expected in preserved['files'].items():
        assert sha(ROOT / name) == expected, f'Preserved file changed: {name}'
    data['h-frame']['renditions'].pop('portrait')
    assert digest(data['h-frame']) == preserved['hframe_landscape_metadata_sha256']
    # Other components may later gain portrait renditions through the mobile
    # integration; their landscape fields must still match this handoff.
    for key, expected in preserved['other_component_landscape_metadata_sha256'].items():
        data[key]['renditions'].pop('portrait', None)
        assert digest(data[key]) == expected, key
    print(f'PASS: installed native portrait, full decode/cadence/seam/motion/poster, '
          f'{len(preserved["files"])} preserved files and landscape metadata')


if __name__ == '__main__':
    main()
