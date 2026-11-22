"""Exercise landscape installation with isolated, reviewed media fixtures."""
import json
from pathlib import Path
import tempfile
import unittest

from encode_validate_loop import install, sha


class InstallTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.output, self.site = root / 'output', root / 'site'
        (self.output / 'validation').mkdir(parents=True)
        (self.site / 'public/media').mkdir(parents=True)
        (self.site / 'src/data').mkdir(parents=True)
        self.names = ['h-frame-loop.mp4', 'h-frame-poster.jpg'] + [
            f'component-h-frame-{name}.{ext}'
            for name in ('small', 'large') for ext in ('mp4', 'jpg')]
        for name in self.names:
            (self.output / name).write_bytes(f'reviewed {name}'.encode())
            (self.site / 'public/media' / name).write_bytes(b'old landscape')
        self.portrait = {'video': 'media/component-h-frame-portrait.mp4',
                         'width': 720, 'height': 1280, 'sha256': 'preserved'}
        self.metadata = {'h-frame': {'master': {'path': 'old'}, 'renditions': {
            'portrait': self.portrait, 'small': {'video': 'old small'}}},
            'other-component': {'renditions': {'portrait': {'video': 'other'}}}}
        self.entry = {'master': {'path': 'new master'}, 'renditions': {
            'small': {'video': 'new small'}, 'large': {'video': 'new large'}}}
        self.metadata_path = self.site / 'src/data/component-media.json'
        self.metadata_path.write_text(json.dumps(self.metadata))
        (self.output / 'component-media-entry.json').write_text(json.dumps(self.entry))
        (self.output / 'validation/media-validation.json').write_text(
            json.dumps({'closure_frame_excluded': True}))
        self.review_path = self.output / 'validation/visual-review.json'
        self.review = {'status': 'PASS', 'reviewed_media_sha256': {
            name: sha(self.output / name) for name in self.names}}
        self.review_path.write_text(json.dumps(self.review))
        for ext in ('mp4', 'jpg'):
            (self.site / f'public/media/component-h-frame-portrait.{ext}').write_bytes(b'portrait')

    def test_landscape_refresh_preserves_native_portrait_and_other_components(self):
        install(self.output, self.site)
        result = json.loads(self.metadata_path.read_text())
        expected = json.loads(json.dumps(self.entry))
        expected['renditions']['portrait'] = self.portrait
        self.assertEqual(result['h-frame'], expected)
        self.assertEqual(result['other-component'], self.metadata['other-component'])
        for name in self.names:
            self.assertEqual((self.site / 'public/media' / name).read_bytes(),
                             (self.output / name).read_bytes())
        for ext in ('mp4', 'jpg'):
            self.assertEqual((self.site / f'public/media/component-h-frame-portrait.{ext}').read_bytes(),
                             b'portrait')

    def test_install_without_existing_hframe_metadata(self):
        self.metadata_path.write_text(json.dumps({'other-component': {}}))
        install(self.output, self.site)
        self.assertEqual(json.loads(self.metadata_path.read_text())['h-frame'], self.entry)

    def test_changed_reviewed_media_is_rejected_before_any_write(self):
        before = self.metadata_path.read_bytes()
        (self.output / self.names[-1]).write_bytes(b'changed since review')
        with self.assertRaisesRegex(AssertionError, 'Media changed since review'):
            install(self.output, self.site)
        self.assertEqual(self.metadata_path.read_bytes(), before)
        for name in self.names:
            self.assertEqual((self.site / 'public/media' / name).read_bytes(), b'old landscape')


if __name__ == '__main__':
    unittest.main()
