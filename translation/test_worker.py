import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import worker


def reply(*texts):
    response = Mock(status_code=200)
    response.json.return_value = {"translations": [{"text": text} for text in texts]}
    return response


class WorkerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.cache = Path(directory.name)
        self.post = self.enterContext(patch("worker.requests.post"))

    def test_stylised_lettering_before_translation(self):
        source, target = self.cache/"in.jpg", self.cache/"out.jpg"
        texts = ["YE5.", "IN THE SHADOW OF THE WOBLD TBEE LIE5 THE REALM a5GaRD.",
                 "IT I5 BULED BY THE ALL-FATHER, ODIN. BO--"]
        page = Mock(blocks=[Mock(text=text) for text in texts])
        page.render.return_value = b"translated"
        self.enterContext(patch.dict(os.environ, {"DEEPL_AUTH_KEY": "test-key"}, clear=True))
        self.enterContext(patch.dict("sys.modules", {"comic_page": Mock(ComicPage=lambda _: page)}))
        self.post.return_value = reply("Да.", "Асгард.", "Один.")
        worker.process(source, target)
        self.assertEqual(json.loads(self.post.call_args.kwargs["data"])["text"], [
            "YES.", "IN THE SHADOW OF THE WORLD TREE LIES THE REALM ASGARD.",
            "IT IS RULED BY THE ALL-FATHER, ODIN. WHO--",
        ])

    def test_interrupted_relative_clause_with_missing_h(self):
        self.assertEqual(worker.correct_ocr("IT I5 BULED BY THE ALL-FATHER, ODIN. WO--"),
                         "IT IS RULED BY THE ALL-FATHER, ODIN. WHO--")
        for text in ("WO--", "HELLO, WO--", "IT IS RULED BY ODIN. WO--"):
            self.assertEqual(worker.correct_ocr(text), text)
        self.assertEqual(worker.correct_ocr("IT I5 BULED BY ODIN. WO."), "IT IS RULED BY ODIN. WO.")

    def test_ocr_preserves_codes_numbers_and_names(self):
        for text in ("BO--", "HELLO, BO--", "CODE YE5.", "I5-2500", "A5GARD-5", "555", "LIE5"):
            self.assertEqual(worker.correct_ocr(text), text)

    def test_batch_size_and_order(self):
        items = [str(n) for n in range(52)]
        self.post.side_effect = [reply(*items[:50]), reply(*items[50:])]
        self.assertEqual(worker.translate(items, "test:fx", self.cache), items)
        self.assertEqual(self.post.call_count, 2)
        call = self.post.call_args
        self.assertEqual(call.args[0], "https://api-free.deepl.com/v2/translate")
        self.assertEqual(call.kwargs["headers"]["Authorization"], "DeepL-Auth-Key test:fx")
        self.assertFalse(call.kwargs["allow_redirects"])
        self.assertEqual(json.loads(call.kwargs["data"]), {
            "text": ["50", "51"], "source_lang": "EN", "target_lang": "RU",
        })
        self.assertEqual(list(worker.batches(["й"*34000]*2)), [["й"*34000]]*2)
        with self.assertRaisesRegex(worker.WorkerError, "too_large"):
            list(worker.batches(["a"*131072]))

    def test_no_retry_or_cache_on_invalid_response(self):
        for result, code in [(Mock(status_code=403), "auth"), (Mock(status_code=456), "quota"),
                             (reply(), "unavailable"), (reply(""), "unavailable")]:
            self.post.return_value = result
            with self.assertRaisesRegex(worker.WorkerError, code):
                worker.translate(["hello"], "test", self.cache)
        self.assertEqual(self.post.call_count, 4)
        self.assertEqual(list(self.cache.iterdir()), [])

    @patch("worker.time.sleep")
    def test_transient_error(self, sleep):
        self.post.side_effect = [Mock(status_code=429, headers={"Retry-After": "2"}), reply("Привет")]
        self.assertEqual(worker.translate(["hello"], "test", self.cache), ["Привет"])
        sleep.assert_called_once_with(2)

    def test_failed_render_reuses_saved_translation(self):
        source, target = self.cache/"in.jpg", self.cache/"out.jpg"
        source.write_bytes(b"untouched")
        keyfile = self.cache/"secret"
        keyfile.write_text("test-key\n", encoding="utf-8")
        self.enterContext(patch.dict(os.environ, {"DEEPL_AUTH_KEY_FILE": str(keyfile)}, clear=True))
        page = Mock(blocks=[Mock(text="hello")])
        self.enterContext(patch.dict("sys.modules", {"comic_page": Mock(ComicPage=lambda _: page)}))
        self.post.return_value = reply("Привет")
        page.render.side_effect = [RuntimeError(), b"translated"]
        with self.assertRaises(RuntimeError):
            worker.process(source, target)
        self.assertFalse(target.exists())
        worker.process(source, target)
        self.assertEqual(target.read_bytes(), b"translated")
        self.assertEqual(source.read_bytes(), b"untouched")
        self.assertEqual(self.post.call_count, 1)
        self.assertEqual(self.post.call_args.args[0], "https://api.deepl.com/v2/translate")
        self.assertEqual(self.post.call_args.kwargs["headers"]["Authorization"], "DeepL-Auth-Key test-key")
        page.blocks = []
        worker.process(source, target)
        self.assertEqual(target.read_bytes(), b"untouched")
        self.assertEqual(self.post.call_count, 1)

    @unittest.skipUnless(os.environ.get("PANEL_TEST_PAGE"), "Provide a local English comic JPEG")
    def test_local_engines_without_network(self):
        from PIL import Image
        source = Path(os.environ["PANEL_TEST_PAGE"])
        target = self.cache / "result.jpg"
        self.enterContext(patch.dict(os.environ, {
            "DEEPL_AUTH_KEY_FILE": "", "DEEPL_AUTH_KEY": "test-key", "PANEL_CT_CACHE": str(self.cache)
        }))
        dns = self.enterContext(patch("socket.getaddrinfo", side_effect=AssertionError("network")))
        connect = self.enterContext(patch("socket.socket.connect", side_effect=AssertionError("network")))
        self.post.side_effect = lambda *a, **kw: reply(*["Привет" for _ in json.loads(kw["data"])["text"]])
        worker.process(source, target)
        self.post.assert_called_once()
        dns.assert_not_called()
        connect.assert_not_called()
        with Image.open(source) as original, Image.open(target) as translated:
            self.assertEqual(original.size, translated.size)
            self.assertEqual(translated.format, "JPEG")
            translated.load()
        self.assertNotEqual(source.read_bytes(), target.read_bytes())


if __name__ == "__main__":
    unittest.main()
