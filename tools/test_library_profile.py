import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import chapter_covers
import import_archives
import import_originals
import library_profile


class LibraryProfileTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.stage = Path(work.name).resolve()
        self.profile = self.stage / "test-profile"
        env = patch.dict(os.environ, PANEL_LIBRARY_PROFILE=str(self.profile))
        env.start()
        self.addCleanup(env.stop)
        self.row = dict(id="orbit", title="Орбита", file="parts.cbz", pages=2)

    def configure(self, imports, profile=None):
        self.profile.mkdir(exist_ok=True)
        (self.profile / "profile.json").write_text(json.dumps(profile or {}))
        (self.profile / "imports.json").write_text(json.dumps(imports))

    def test_missing_profile_unknown_batch_and_paths_are_rejected_before_writing(self):
        with self.assertRaises(ValueError):
            library_profile.books(self.stage, "archives")
        self.assertFalse(self.profile.exists())
        for rows in ([], [self.row, self.row], [dict(self.row, file="../a.cbz")],
                     [dict(self.row, file="C:\\private.cbz")], [dict(self.row, id="../bad")]):
            self.configure(dict(archives=rows))
            with self.assertRaises(ValueError):
                library_profile.books(self.stage, "archives")
        (self.profile / "imports.json").write_bytes(b'{"archives":[], "archives":[]}')
        with self.assertRaises(ValueError):
            library_profile.read(self.stage, "imports.json")

    def test_archive_numbering_and_final_page_are_configurable(self):
        self.configure(dict(archives=[dict(self.row, start=1, extra="end.jpg")]))
        row, = library_profile.books(self.stage, "archives")
        entries = [("end.jpg", 20), ("issue-001.jpg", 50)]
        self.assertEqual(import_archives.ordered(entries, row), {"issue-001.jpg": 1, "end.jpg": 2})
        with self.assertRaises(ValueError):
            import_archives.ordered(entries, dict(row, start=0))
        for digits, start in ((3, 0), (5, 1)):
            config = dict(self.row, digits=digits, start=start, prefix="page")
            names = [f"page{n:0{digits}}.jpg" for n in (start, start + 1)]
            with patch.object(import_originals, "STAGE", self.stage):
                members = [(name, 12) for name in reversed(names)]
                self.assertEqual(list(import_originals.ordered(members, config)), names)
                with self.assertRaises(ValueError):
                    import_originals.ordered(members[:-1], config)

    def test_cover_uses_profile_and_validates_replacement_page_and_crop(self):
        catalog = self.stage / "library" / "index.json"
        catalog.parent.mkdir()
        catalog.write_text(json.dumps([self.row]))
        data = dict(extraChapters={"orbit": [[1, "Старт", 2]]})
        options = dict(source=2, crop=[.1, 0, .9, .8])
        with patch.object(chapter_covers.panel, "STAGE", self.stage):
            self.configure(dict(chapterCovers={"orbit/1": options}), data)
            job = chapter_covers.request(False)
            self.assertEqual(job["covers"]["orbit/1"], options)
            for bad in (dict(source=3), dict(crop=[.9, 0, .2, 1])):
                self.configure(dict(chapterCovers={"orbit/1": bad}), data)
                with self.assertRaises(ValueError):
                    chapter_covers.request(False)
