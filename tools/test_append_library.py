import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import append_library as app


class IncrementalRelease(unittest.TestCase):
    def test_managed_mount_requires_read_only_library_and_lan_binding(self):
        library = Path("/data/library")
        mount = {"Source": str(library), "Destination": "/usr/share/nginx/html/library", "RW": False}
        ports = [{"HostIp": "127.0.0.1", "HostPort": "8008"},
                 {"HostIp": "192.168.50.10", "HostPort": "8731"}]
        web = {"State": {"Running": True}, "Mounts": [mount],
               "NetworkSettings": {"Ports": {"80/tcp": ports}}}

        def verify():
            with patch("subprocess.check_output", return_value=json.dumps([web])) as inspect:
                exec(app.MANAGED_WEB, dict(library=library, subprocess=app.subprocess,
                                           json=json, require=self.assertTrue))
                inspect.assert_called_once_with(["docker", "inspect", "panel-web-1"])

        verify()
        mount["RW"] = True
        with self.assertRaisesRegex(AssertionError, "mount"):
            verify()
        mount["RW"] = False
        ports.pop()
        with self.assertRaisesRegex(AssertionError, "port"):
            verify()

    def test_only_appended_books_are_published_and_checked(self):
        old = {"id": "old", "pages": 1, "title": "Старая"}
        new = {"id": "one", "pages": 1, "title": "Первая",
               "arc": {"id": "orbit", "title": "Орбита", "order": 1}}
        original = json.dumps([old]).encode()
        previous = app.digest(original)
        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp).resolve()
            catalog = stage / "library" / "index.json"
            folder = catalog.parent / new["id"]
            folder.mkdir(parents=True)
            for name in ("cover.jpg", "1.jpg"):
                (folder / name).write_bytes(bytes([255, 216, 255, 217]))
            (stage / f"index.before.{previous}.json").write_bytes(original)
            with (patch.object(app.library_profile, "read", return_value={}),
                  patch.object(app, "STAGE", stage), patch.object(app, "CATALOG", catalog),
                  patch.object(app.publisher, "STAGE", stage), patch.object(app, "remote") as send):
                catalog.write_text(json.dumps([old, new]))
                app.release(previous)
                action, payload = send.call_args.args
                self.assertEqual(action, "release")
                self.assertEqual(set(payload), {"catalog", "previous", "sha", "new"})
                self.assertEqual(json.loads(payload["catalog"]), [old, new])
                self.assertEqual(set(payload["new"]["one"]), {"cover.jpg", "1.jpg"})
                (folder / "1.jpg").unlink()
                with self.assertRaisesRegex(ValueError, "Missing"):
                    app.release(previous)
                catalog.write_text(json.dumps([dict(old, title="Замена"), new]))
                with self.assertRaisesRegex(ValueError, "extension"):
                    app.release(previous)
                send.assert_called_once()

    def test_manifest_stays_in_stage(self):
        for name in ("../partial-new.json", "partial-../file.json", "index.json"):
            with self.assertRaisesRegex(ValueError, "manifest"):
                app.prepare(name)
