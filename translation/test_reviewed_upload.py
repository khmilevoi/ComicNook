"""Автономные проверки редакторского импорта. Сеть и рабочая библиотека не используются."""

import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch
import zipfile

from tools import reviewed as upload


BOOK = 'test-1'
PAGE = [0, 0, 10000, 10000]
TEXT = [200, 300, 400, 500, 100, 200, 500, 600]


class ReviewedUpload(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        root = Path(work.name)
        self.library, self.cache, self.package = root / 'library', root / 'ru', root / 'package'
        self.book = self.library / BOOK
        self.active = self.cache / 'reviewed' / BOOK / 'manifest.json'
        self.book.mkdir(parents=True)
        self.cache.mkdir(mode=0o700)
        self.package.mkdir()
        (self.library / 'index.json').write_text(json.dumps([dict(id=BOOK, pages=2)]))
        try:
            from PIL import Image
        except ImportError:
            # В среде requirements-test.txt вместо движков установлен только requests.
            decoder = patch.object(upload, 'image_size', return_value=(32, 48))
            decoder.start()
            self.addCleanup(decoder.stop)
            self.original, self.translated = b'\xff\xd8original', b'\xff\xd8translated'
        else:
            def picture(color):
                stream = io.BytesIO()
                Image.new('RGB', (32, 48), color).save(stream, 'JPEG')
                return stream.getvalue()

            self.original, self.translated = picture('white'), picture('black')
        self.revision = upload.digest(self.translated)
        self.entry = dict(page=1, sha256=upload.digest(self.original))
        for n in (1, 2):
            (self.book / f'{n}.jpg').write_bytes(self.original)
        self.sent = []

    def run_import(self, action, entries=None, expect=None, **options):
        def receive(rev):
            self.sent.append(rev)
            return files[rev][0]()

        request = dict(id=BOOK, action=action, expect=expect, **options)
        if entries is None:
            return upload.apply(request, self.library, self.cache, self.fail)
        document = dict(bookId=BOOK, units=10000, entries=entries)
        (self.package / 'test.json').write_bytes(upload.encode(document))
        with upload.package(self.package) as (data, files):
            return upload.apply(request | data, self.library, self.cache, receive)

    def test_partial_geometry_without_text_and_rollback(self):
        first = self.entry | dict(frames=[PAGE], text=[TEXT])
        plan = self.run_import('plan', [first])
        self.assertFalse(self.active.parent.exists())
        before = self.run_import('publish', [first], 'none')['after']
        self.assertEqual(before, plan['after'])
        second = self.entry | dict(page=2, frames=[PAGE + [0, 0, 10, 0, 10, 10]])
        after = self.run_import('publish', [second], before)['after']
        data = self.run_import('verify', expect=after)['data']
        self.assertEqual(upload.layout(data, 2)['pages']['1'], [first['sha256'], [PAGE], [TEXT]])
        self.assertNotIn('revision', data['pages']['2'])
        with self.assertRaises(ValueError):
            self.run_import('rollback', expect=before, target='none')
        self.assertEqual(self.run_import('rollback', expect=after, target=before)['after'], before)
        self.run_import('rollback', expect=before, target='none')
        self.assertFalse(self.active.exists())
        self.run_import('rollback', expect='none', target=after)
        self.assertEqual(self.run_import('verify')['data'], data)

    def test_duplicate_images_legacy_manifest_and_metadata_only_update(self):
        rows = [self.entry, self.entry | dict(page=2)]
        archive = self.package / 'translations.cbz'
        with zipfile.ZipFile(archive, 'w') as cbz:
            for name in ('001.jpg', '002.jpg'):
                cbz.writestr(name, self.translated)
        self.assertEqual(self.run_import('plan', rows)['upload'], 1)
        self.assertFalse(self.sent)
        before = self.run_import('publish', rows, 'none')['after']
        self.assertEqual(self.sent, [self.revision])
        self.assertEqual(self.run_import('publish', rows, before)['upload'], 0)
        self.assertEqual(self.sent, [self.revision])
        data = self.run_import('verify')['data']
        self.assertEqual(data['pages']['1'], dict(source=self.entry['sha256'], revision=self.revision))
        archive.unlink()
        caption = ['speech', TEXT[:4], 'secret', 'secret', TEXT[4:]]
        patch_page = self.entry | dict(frames=[PAGE], captions=[caption])
        self.run_import('publish', [patch_page], before)
        self.assertNotIn(b'secret', self.active.read_bytes())
        data = self.run_import('verify')['data']
        self.assertEqual(data['pages']['1']['revision'], self.revision)
        self.assertEqual(upload.layout(data, 2)['pages']['1'][2], [TEXT])
        self.assertEqual(self.sent, [self.revision])

    def test_failed_transfer_or_changed_original_keeps_active_manifest(self):
        first = self.entry | dict(frames=[PAGE])
        old = self.run_import('publish', [first], 'none')['after']
        images = self.package / 'jpg'
        images.mkdir()
        (images / '1.jpg').write_bytes(self.translated)
        with patch.object(upload, 'store', side_effect=OSError('Нет места')):
            with self.assertRaises(OSError):
                self.run_import('publish', [self.entry], old)
        self.assertEqual(upload.digest(self.active.read_bytes()), old)
        (self.book / '1.jpg').write_bytes(self.translated)
        with self.assertRaises(ValueError):
            self.run_import('publish', [self.entry], old)
        new = self.entry | dict(sha256=self.revision)
        self.run_import('publish', [new], old)
        self.assertNotIn('frames', self.run_import('verify')['data']['pages']['1'])

    def test_overview_preserves_jpeg_and_requires_empty_text_after_merge(self):
        (self.package / 'jpg').mkdir()
        jpeg = self.package / 'jpg' / '1.jpg'
        jpeg.write_bytes(self.translated)
        first = self.entry | dict(frames=[PAGE], text=[TEXT])
        before = self.run_import('publish', [first], 'none')['after']
        jpeg.unlink()
        jpeg.parent.rmdir()
        flags = dict(cover=False, ordered=False, editorial=False)
        overview = self.entry | dict(frames=[], options=flags)
        with self.assertRaises(ValueError):
            self.run_import('publish', [overview], before)
        second = self.entry | dict(page=2, frames=[], options={})
        result = self.run_import('publish', [overview | dict(text=[]), second], before)
        self.assertEqual((result['frames'], result['translations'], result['upload']), (2, 1, 0))
        data = self.run_import('verify', expect=result['after'])['data']
        self.assertEqual(data['pages']['1']['revision'], self.revision)
        self.assertEqual(upload.layout(data, 2)['pages'], {
            '1': [first['sha256'], [], [], flags], '2': [first['sha256'], [], []]})

    def test_reject_bad_inputs_before_publication(self):
        for changes in (dict(page=True), dict(page=3), dict(sha256='../other'),
                        dict(frames=[], text=[TEXT]), dict(options=None), dict(options=[]),
                        dict(options=dict(cover=0)), dict(options=dict(ordered='true')),
                        dict(options=dict(other=True)), dict(options=dict(editorial=1)),
                        dict(frames=[PAGE]*129), dict(text=[TEXT]*513), dict(text=[[True]*4]),
                        dict(frames=[PAGE + [0, 0, 1, 1, 2, 2]]), dict(text=[[1, 0, 10001, 30]])):
            with self.subTest(field=next(iter(changes))), self.assertRaises(ValueError):
                self.run_import('publish', [self.entry | dict(frames=[PAGE]) | changes], 'none')
        with self.assertRaises(ValueError):
            self.run_import('publish', [self.entry | dict(options=dict(ordered=True))], 'none')
        with self.assertRaises(ValueError):
            self.run_import('publish', [self.entry | dict(frames=[PAGE])]*2, 'none')
        with self.assertRaises(ValueError):
            self.run_import('rollback', expect='none', target='../other')
        with zipfile.ZipFile(self.package / 'test.cbz', 'w') as cbz:
            cbz.writestr('../1.jpg', self.translated)
        with self.assertRaises(ValueError):
            self.run_import('publish', [self.entry], 'none')
        self.assertFalse(self.active.exists())

    @patch.object(upload, 'HTTPSConnection')
    def test_verify_uses_only_get_and_detects_changed_jpeg(self, connection):
        data = dict(id=BOOK, pages={'1': dict(source=self.entry['sha256'], revision=self.revision,
                                              frames=[PAGE], dialogues=[upload.dialogue(TEXT)])})
        state = {BOOK: dict(ready=[1], revisions={'1': self.revision})}

        def response(blob, mime='application/json'):
            reply = MagicMock(status=200)
            reply.__enter__.return_value = reply
            reply.headers.get_content_type.return_value = mime
            reply.read.return_value = blob
            return reply

        host = connection.return_value
        host.getresponse.side_effect = [
            response(upload.encode(upload.layout(data, 2))), response(upload.encode(state)),
            response(self.original, 'image/jpeg'),
        ]
        with self.assertRaisesRegex(ValueError, 'JPEG'):
            upload.verify(data, 2)
        self.assertEqual([call.args for call in host.request.call_args_list], [
            ('GET', f'/api/translation/{BOOK}/layout'), ('GET', f'/api/translation?ids={BOOK}'),
            ('GET', f'/api/translation/{BOOK}/1.jpg?revision={self.revision}'),
        ])
