"""Синтетические проверки геометрии Jev без моделей, данных библиотеки и сети."""
import base64
import io
import json
from pathlib import Path
import runpy
import struct
import subprocess
import sys
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image, ImageDraw

SCRIPT = Path(__file__).resolve().parents[1] / "sync" / "jev-layout.py"
layout = runpy.run_path(str(SCRIPT))
FULL = dict(x=0, y=0, w=1, h=1)


def decode(encoded):
    return np.array(Image.open(io.BytesIO(base64.b64decode(encoded))).convert("RGB"))


class LayoutTest(unittest.TestCase):
    def test_short_edges_and_viewport_for_extreme_aspect_ratios(self):
        for size, drawn in [((48, 48), (280, 280)), ((48, 960), (77, 1536)),
                            ((1536, 100), (1536, 100)), ((300, 1200), (300, 1200))]:
            page = Image.new("RGB", size, "#888888")
            view = FULL.copy()
            clean = decode(layout["jpeg"](page, 87, viewport=view))
            marked = decode(layout["overlay"](page, [FULL]))
            for image in (clean, marked):
                self.assertGreaterEqual(min(image.shape[:2]), 280)
                self.assertLessEqual(max(image.shape[:2]), 1568)
            height, width = clean.shape[:2]
            self.assertEqual((round(width*view["w"]), round(height*view["h"])), drawn)
            self.assertEqual(round(view["x"]*width), (width-drawn[0])//2)
            self.assertEqual(round(view["y"]*height), (height-drawn[1])//2)

    def setUp(self):
        self.page = Image.new("RGB", (600, 500), "#888888")
        self.draw = ImageDraw.Draw(self.page)

    def test_exact_polygons_and_numbered_overlays_for_every_variant(self):
        # Одинаковые охватывающие прямоугольники, разный наклон общей стороны.
        def pair(low, high):
            return [
                dict(x=0, y=0, w=.65, h=1, polygon=[[0,0], [low,0], [high,1], [0,1]]),
                dict(x=.35, y=0, w=.65, h=1, polygon=[[low,0], [1,0], [1,1], [high,1]]),
            ]

        one, two = pair(.35001, .65), pair(.65, .35001)
        prepare = layout["prepare"]
        for detailed in (False, True):
            with self.subTest(detailed=detailed):
                groups = [one, two, one] + ([two] if detailed else [])
                results = [dict(panels=raw) for raw in groups]
                with patch.dict(prepare.__globals__, detect=lambda *_: results):
                    result = prepare(self.page.copy(), detailed)
                self.assertEqual(len(result["choices"]), 3)
                self.assertEqual(result["raw"], one)
                alternate = next(v for v in result["alternates"].values() if len(v["raw"]) == 2)
                self.assertEqual(alternate["raw"], two)
                self.assertNotEqual(alternate["overlay"], result["overlay"])
                np.testing.assert_array_equal(decode(result["jpeg"]), np.array(self.page))
                image = decode(result["overlay"])
                self.assertLess(image[4:21, 4:23].min(), 60)
                self.assertGreater(image[4:21, 4:23].max(), 205)
                self.assertLess(image[124:127, 254:258].min(), 100)
                np.testing.assert_array_equal(image[250, 150], [136]*3)

    def test_multiple_splits_and_no_repeated_seams(self):
        for x, color in [(150, "white"), (450, "black")]:
            self.draw.line((x, 0, x, 500), fill=color, width=9)
        first = layout["refine"](self.page, dict(raw=[FULL]))
        self.assertEqual([p["remove"] for p in first["proposals"]], [[0], [0]])
        seams = sorted(p["seam"] for p in first["proposals"])
        for seam, expected in zip(seams, (250, 750)):
            np.testing.assert_allclose(seam, [expected, 0, expected, 1000], atol=2)
        second = layout["refine"](self.page, dict(raw=[FULL], excluded=seams))
        self.assertEqual(second["proposals"], [])

    def test_tilted_t_is_split_only_inside_the_selected_fragment(self):
        self.draw.line((0, 300, 600, 300), fill="white", width=9)
        self.draw.line((180, 0, 320, 300), fill="white", width=9)
        first = layout["refine"](self.page, dict(raw=[FULL]))
        self.assertEqual(len(first["proposals"]), 1)
        bar = first["proposals"][0]
        self.assertEqual(bar["axis"], "y")
        settings = dict(raw=bar["insert"], excluded=[bar["seam"]], focus=[1])
        self.assertEqual(layout["refine"](self.page, settings)["proposals"], [])
        settings["focus"] = [0]
        second = layout["refine"](self.page, settings)
        self.assertEqual(len(second["proposals"]), 1)
        stem = second["proposals"][0]
        self.assertEqual(stem["remove"], [0])
        np.testing.assert_allclose(stem["seam"], [300, 0, 533, 600], atol=4)
        image = decode(stem["jpeg"])
        cyan = (image[:,:,1] > 170) & (image[:,:,0] < 80)
        top = np.nonzero(cyan[:22])[1].mean()
        bottom = np.nonzero(cyan[-22:])[1].mean()
        self.assertGreater(bottom-top, 300)

    def test_shared_slanted_edge_requires_local_evidence(self):
        pair = [
            dict(x=0, y=0, w=.6, h=1, polygon=[[0,0], [.4,0], [.6,1], [0,1]]),
            dict(x=.4, y=0, w=.6, h=1, polygon=[[.4,0], [1,0], [1,1], [.6,1]]),
        ]
        def merges():
            options = layout["refine"](self.page, dict(raw=pair))
            return [p for p in options["proposals"] if p["kind"] == "merge"]
        self.assertEqual([p["seam"] for p in merges()], [[400, 0, 600, 1000]])
        self.draw.line((240, 0, 360, 500), fill="black", width=7)
        self.assertEqual(merges(), [])

    def test_tilted_crossbar_clips_the_stem_before_checking_support(self):
        self.draw.line((0, 170, 600, 370), fill="white", width=8)
        self.draw.line((190, 0, 240, 250), fill="white", width=8)
        top = dict(x=0, y=0, w=1, h=.74, polygon=[[0,0], [1,0], [1,.74], [0,.34]])
        bottom = dict(x=0, y=.34, w=1, h=.66, polygon=[[0,.34], [1,.74], [1,1], [0,1]])
        settings = dict(raw=[top, bottom], focus=[0])
        options = layout["refine"](self.page, settings)
        self.assertEqual(len(options["proposals"]), 1)
        seam = options["proposals"][0]["seam"]
        np.testing.assert_allclose(seam, [317, 0, 400, 500], atol=4)

    def test_broad_gutters_remain_visible_over_fine_texture(self):
        rng = np.random.default_rng(42)
        page = Image.fromarray(rng.integers(0, 256, (500, 600), dtype=np.uint8))
        ImageDraw.Draw(page).line((300, 0, 300, 500), fill=255, width=12)
        options = layout["refine"](page, dict(raw=[FULL]))
        self.assertEqual(len(options["proposals"]), 1)
        seam = options["proposals"][0]["seam"]
        np.testing.assert_allclose(seam, [500, 0, 500, 1000], atol=3)

    def test_box_needs_four_local_edges_and_must_be_new(self):
        hint = dict(x=.16, y=.19, w=.35, h=.44)
        def verify(box=hint, raw=None):
            return layout["verify_inset"](np.array(self.page.convert("L")), raw or [FULL], box)
        self.assertIsNone(verify())
        self.draw.line((100, 320, 100, 100, 300, 100, 300, 320), fill="black", width=3)
        self.assertIsNone(verify())
        self.draw.line((100, 320, 300, 320), fill="black", width=3)
        inset = verify()
        self.assertIsNotNone(inset)
        np.testing.assert_allclose(layout["decode"](inset), [1/6, .2, .5, .64], atol=.005)
        self.assertIsNone(verify(raw=[FULL, inset]))
        for bad in (dict(hint, y=.3), dict(hint, w=.9), dict(hint, h=float("nan")), {}, None):
            self.assertIsNone(verify(bad))

    def test_refine_pipe_and_cap(self):
        for x in (100, 200, 300, 400, 500):
            self.draw.line((x, 0, x, 500), fill="white", width=10)
        data = io.BytesIO()
        self.page.save(data, "JPEG")
        options = json.dumps(dict(raw=[FULL], excluded=[[500, 0, 500, 1000]])).encode()
        result = subprocess.run(
            [sys.executable, "-B", str(SCRIPT), "--refine"], check=True, timeout=30,
            input=struct.pack("<I", len(options)) + options + data.getvalue(), stdout=subprocess.PIPE,
        )
        output = json.loads(result.stdout)
        self.assertEqual(len(output["proposals"]), 3)
        self.assertEqual([p["name"] for p in output["proposals"]], list("ABC"))
        self.assertTrue(all(abs(p["seam"][0]-500) > 15 for p in output["proposals"]))
        self.assertLessEqual(max(decode(output["overlay"]).shape), 768)
