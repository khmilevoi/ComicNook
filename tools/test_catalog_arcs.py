import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import append_library as library


class PrepareCatalogTest(unittest.TestCase):
    def test_release_refuses_unprepared_additions_before_contacting_server(self):
        with tempfile.TemporaryDirectory() as folder:
            stage = Path(folder).resolve()
            catalog = stage / "index.json"
            original = {"id": "first", "title": "Первый", "pages": 2}
            backup = json.dumps([original]).encode()
            previous = library.digest(backup)
            (stage / f"index.before.{previous}.json").write_bytes(backup)
            with (patch.object(library.library_profile, "read", return_value={}),
                  patch.multiple(library, STAGE=stage, CATALOG=catalog),
                  patch.object(library.publisher, "validate_books") as validate,
                  patch.object(library, "remote") as remote):
                for fields in ({}, {"arc": {"id": "orbit"}}):
                    new = {"id": "second", "title": "Второй", "pages": 1, **fields}
                    catalog.write_text(json.dumps([original, new]), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "run prepare"):
                        library.release(previous)
                validate.assert_not_called()
                remote.assert_not_called()

    def test_prepare_preserves_previous_records_and_reuses_assigned_order(self):
        with tempfile.TemporaryDirectory() as folder:
            stage = Path(folder).resolve()
            catalog = stage / "index.json"
            original = {"id": "first", "title": "Первый", "pages": 2}
            catalog.write_text(json.dumps([original]), encoding="utf-8")
            manifest = stage / "additions.json"
            rows = [
                {"id": "orbit", "title": "Орбита", "pages": 1},
                {"id": "next", "title": "Продолжение", "pages": 2, "arc": {"id": "orbit"}},
            ]
            manifest.write_text(json.dumps(rows), encoding="utf-8")
            with (patch.object(library.library_profile, "read", return_value={}),
                  patch.multiple(library, STAGE=stage, CATALOG=catalog),
                  patch.object(library.publisher, "validate_books", return_value={}),
                  patch.object(library, "remote") as remote):
                library.prepare()
                data = catalog.read_bytes()
                self.assertEqual(remote.call_args.args[1]["catalog"].encode(), data)
                previous, first, second = json.loads(data)
                self.assertEqual(previous, original)
                self.assertEqual(first["arc"], {"id": "orbit", "title": "Орбита", "order": 1})
                self.assertEqual(second["arc"], {**first["arc"], "order": 2})
                library.prepare()
                self.assertEqual(catalog.read_bytes(), data)
                rows[1]["arc"]["id"] = "changed"
                manifest.write_text(json.dumps(rows), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "overwrite"):
                    library.prepare()
                self.assertEqual(catalog.read_bytes(), data)
                self.assertEqual(remote.call_count, 2)
