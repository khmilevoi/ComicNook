import hashlib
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

    def test_refined_detection_merges_tiles_and_rejects_clipped_text(self):
        image = Mock(shape=(100, 200, 3))
        image.__getitem__ = Mock()
        original = Mock(xyxy=[12, 12, 35, 25], bubble_xyxy=None)
        duplicate = Mock(xyxy=[11, 12, 36, 24], bubble_xyxy=[5, 5, 40, 30])
        clipped = Mock(xyxy=[0, 10, 21, 20], bubble_xyxy=None)
        recovered = Mock(xyxy=[80, 20, 98, 30], bubble_xyxy=[72, 10, 106, 40],
                         lines=[[[80, 20], [98, 20], [98, 30], [80, 30]]])
        detect = Mock(side_effect=[[original], [duplicate], [clipped], [], [recovered]])
        self.assertEqual(worker.refined_blocks(image, detect), [original, recovered])
        self.assertEqual(detect.call_count, 5)
        self.assertEqual(original.bubble_xyxy, [5, 5, 40, 30])
        self.assertEqual(recovered.xyxy, [160, 60, 178, 70])
        self.assertEqual(recovered.bubble_xyxy, [152, 50, 186, 80])
        self.assertEqual(recovered.lines, [[[160, 60], [178, 60], [178, 70], [160, 70]]])

    def test_refined_translation_has_page_context_and_separate_batch_cache(self):
        source, target = self.cache/"in.jpg", self.cache/"out.jpg"
        source.write_bytes(b"source")
        page = Mock(image=Mock(shape=(100, 200, 3)), unread_bubbles=[], rendered_count=1, blocks=[
            Mock(text=text, bubble_xyxy=None, xyxy=(10, y, 50, y+10))
            for text, y in (("The door!", 10), ("YE5.", 40))
        ])
        page.render.return_value = b"refined"
        comic = Mock(ComicPage=Mock(return_value=page))
        self.enterContext(patch.dict(os.environ, {"DEEPL_AUTH_KEY": "test-key"}, clear=True))
        self.enterContext(patch.dict("sys.modules", {"comic_page": comic}))
        self.post.return_value = reply("Дверь!", "Да.")
        worker.process(source, target)
        with patch("sys.argv", ["worker.py", "--refine", str(source), str(target)]):
            self.assertEqual(worker.main(), 0)
            self.assertEqual(worker.main(), 0)
        comic.ComicPage.assert_called_with(source, refine=worker.refined_blocks)
        self.assertEqual(self.post.call_count, 2)
        self.assertEqual(json.loads(self.post.call_args.kwargs["data"])["context"], "The door!\nYES.")
        self.assertEqual(json.loads((self.cache/"out.geometry.json").read_bytes())["recognized"], 2)
        self.assertEqual(json.loads((self.cache/"out.jpg.dialogues.json").read_bytes())["translated"], 1)
        with self.assertRaisesRegex(worker.WorkerError, "too_large"):
            list(worker.batches(["a"*129000], "x"*3000))
        page.blocks = []
        with self.assertRaisesRegex(worker.WorkerError, "no_text"):
            worker.process(source, target, detailed=True)
        self.assertEqual(target.read_bytes(), b"refined")
        with patch.dict(os.environ, {}, clear=True), patch("sys.argv", [
            "worker.py", "--refine-dialogues", str(source), str(self.cache/"only.json")
        ]):
            self.assertEqual(worker.main(), 0)
        comic.ComicPage.assert_called_with(source, detect_only=True, refine=worker.refined_blocks)
        self.assertEqual(self.post.call_count, 2)

    def test_stylised_lettering_before_translation(self):
        source, target = self.cache/"in.jpg", self.cache/"out.jpg"
        source.write_bytes(b"source")
        texts = ["YE5.", "IN THE SHADOW OF THE WOBLD TBEE LIE5 THE REALM a5GaRD.",
                 "IT I5 BULED BY THE ALL-FATHER, ODIN. BO--"]
        page = Mock(image=Mock(shape=(100, 200, 3)), unread_bubbles=[], blocks=[
            Mock(text=text, bubble_xyxy=None, xyxy=(10, 10, 50, 40)) for text in texts
        ])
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

    def test_dialogue_geometry_reuses_detection_and_keeps_text_bounds(self):
        source, target = self.cache/"in.jpg", self.cache/"out.jpg"
        source.write_bytes(b"source")
        bubble = (20, 10, 80, 40)
        page = Mock(image=Mock(shape=(100, 200, 3)), unread_bubbles=[], blocks=[
            Mock(text="Hello", bubble_xyxy=bubble, xyxy=(30, 20, 40, 30)),
            Mock(text="World", bubble_xyxy=bubble, xyxy=(50, 20, 60, 30)),
            Mock(text="Later", bubble_xyxy=None, xyxy=(-1, 70, 50, 101)),
            Mock(text="Empty", bubble_xyxy=None, xyxy=(50, 90, 50, 100)),
        ])
        page.render.return_value = b"translated"
        self.enterContext(patch.dict(os.environ, {"DEEPL_AUTH_KEY": "test-key"}, clear=True))
        comic = Mock(ComicPage=Mock(return_value=page))
        self.enterContext(patch.dict("sys.modules", {"comic_page": comic}))
        self.post.return_value = reply("Привет", "Мир", "Позже", "Пусто")
        worker.process(source, target)
        comic.ComicPage.assert_called_once_with(source)
        self.post.assert_called_once()
        outer = {"x": .1, "y": .1, "w": .3, "h": .3}
        boxes = [{"x": .15, "y": .2, "w": .05, "h": .1, "bubble": outer},
                 {"x": .25, "y": .2, "w": .05, "h": .1, "bubble": outer},
                 {"x": 0, "y": .7, "w": .25, "h": .3}]
        for marker, image in [("out.jpg.dialogues.json", target), ("out.geometry.json", source)]:
            self.assertEqual(json.loads((self.cache/marker).read_bytes()), {
                "sha256": hashlib.sha256(image.read_bytes()).hexdigest(), "dialogues": boxes,
            })

    def test_standalone_geometry_never_translates_or_requires_a_key(self):
        source, target = self.cache/"in.jpg", self.cache/"out.geometry.json"
        source.write_bytes(b"source")
        bubble = Mock(text="", xyxy=(20, 20, 40, 30), bubble_xyxy=(10, 10, 50, 40))
        page = Mock(image=Mock(shape=(100, 100, 3)), unread_bubbles=[bubble], blocks=[
            Mock(text=text, bubble_xyxy=None, xyxy=(10, 60, 50, 80))
            for text in ("THWOP!", "BEE-DOOP", "THUNK", "WHAAAM!", "ZZZZZ", "WLAAM IEAA")
        ])
        comic = Mock(ComicPage=Mock(return_value=page))
        with patch.dict(os.environ, {}, clear=True), patch.dict("sys.modules", {"comic_page": comic}):
            with patch("sys.argv", ["worker.py", "--dialogues", str(source), str(target)]):
                self.assertEqual(worker.main(), 0)
        comic.ComicPage.assert_called_once_with(source, detect_only=True)
        page.render.assert_not_called()
        self.post.assert_not_called()
        for text in ("NOOO!", "WHO ARE YOU?", "GO ON", "TOO LATE"):
            self.assertFalse(worker.sound_effect(text))
        self.assertEqual(json.loads(target.read_bytes())["dialogues"], [
            {"x": .2, "y": .2, "w": .2, "h": .1, "bubble": {"x": .1, "y": .1, "w": .4, "h": .3}},
        ])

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
    def test_provider_failure_diagnostics_never_repeat_ambiguous_charges(self, sleep):
        broken = Mock(status_code=200)
        broken.json.side_effect = ValueError("private response")
        for result, reason, calls in [
            (worker.requests.Timeout("private request"), "network", 1),
            (broken, "bad_response", 1), (reply(), "bad_response", 1),
            (reply(" "), "bad_response", 1), (reply("a", "b"), "bad_response", 1),
            (Mock(status_code=429, headers={}), "rate_limit", 3),
            (Mock(status_code=503, headers={}), "temporary", 3),
            (Mock(status_code=502), "temporary", 1),
            (Mock(status_code=429, headers={"Retry-After": "30"}), "rate_limit", 1),
            (Mock(status_code=400), "unavailable", 1),
        ]:
            with self.subTest(reason=reason, calls=calls):
                self.post.reset_mock()
                sleep.reset_mock()
                self.post.side_effect = [result] * calls
                with self.assertRaises(worker.WorkerError) as error:
                    worker.translate(["hello"], "test", self.cache)
                self.assertEqual(str(error.exception), "unavailable")
                self.assertEqual(error.exception.reason, reason)
                self.assertEqual(self.post.call_count, calls)
                self.assertEqual(sleep.call_count, calls - 1)
                self.assertEqual(list(self.cache.iterdir()), [])

    def test_manual_retry_reuses_completed_batches_after_network_failure(self):
        texts = [str(n) for n in range(51)]
        self.post.side_effect = [reply(*texts[:50]), worker.requests.Timeout(), reply("50")]
        with self.assertRaises(worker.WorkerError):
            worker.translate(texts, "test", self.cache)
        self.assertEqual(worker.translate(texts, "test", self.cache), texts)
        self.assertEqual(self.post.call_count, 3)
        self.assertEqual(json.loads(self.post.call_args.kwargs["data"])["text"], ["50"])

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
        page = Mock(image=Mock(shape=(100, 200, 3)), unread_bubbles=[], blocks=[
            Mock(text="hello", bubble_xyxy=None, xyxy=(10, 10, 50, 40))
        ])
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
        self.assertEqual(json.loads((self.cache/"out.jpg.dialogues.json").read_bytes())["dialogues"], [])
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
