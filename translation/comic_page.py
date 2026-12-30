"""Local Comic Translate engines, using preinstalled CPU models only."""
from dataclasses import replace
from io import BytesIO
import os
from pathlib import Path
import re
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont

STAGE = Path(__file__).resolve().parents[1] / ".panel-stage"
sys.path.insert(0, str(Path(os.environ.get("PANEL_CT_ROOT", STAGE / "ct/upstream")).resolve()))

from modules.detection.rtdetr_v2_onnx import RTDetrV2ONNXDetection
from modules.inpainting.mi_gan import MIGAN, Config
from modules.ocr.ppocr.engine import PPOCRv5Engine
from modules.utils.download import ModelDownloader, ModelID
from modules.utils.image_utils import generate_mask


def local_models(detect_only=False):
    # CT normally writes into a per-user cache and tries to download missing files.
    # Point its resolver at a flat read-only installation. Fail before any paid call.
    root = Path(os.environ.get("PANEL_CT_MODELS", STAGE / "ct-models")).resolve()
    for model in (ModelID.RTDETR_INT8_ONNX, ModelID.COMIC_PPOCR_DET,
                  ModelID.PPOCR_V5_REC_EN_MOBILE, ModelID.MIGAN_PIPELINE_ONNX):
        if detect_only and model == ModelID.MIGAN_PIPELINE_ONNX:
            continue
        spec = replace(ModelDownloader.registry[model], save_dir=str(root))
        if model == ModelID.MIGAN_PIPELINE_ONNX:
            # The CT registry omits a digest for the original GitHub release.
            spec = replace(spec, sha256=["6f1f3530a1a2324b19752018ce756088b07973cda8d7d890034ace5c8a48c40b"])
        ModelDownloader.register(spec)
        if not ModelDownloader.is_downloaded(model):
            raise FileNotFoundError(model.value)


def fit_text(draw, text, font, width, height):
    """Keep long words inside the original bubble, even for narrow lettering."""
    for size in range(min(font.size, height), 3, -1):
        face = font.font_variant(size=size)
        lines, current = [], ""
        for word in text.split():
            candidate = f"{current} {word}".strip()
            if face.getlength(candidate) <= width:
                current = candidate
                continue
            if current:
                lines.append(current)
            current = ""
            for char in word:
                if current and face.getlength(current + char) > width:
                    lines.append(current)
                    current = ""
                current += char
        wrapped = "\n".join(lines + [current])
        bounds = draw.multiline_textbbox((0, 0), wrapped, font=face, spacing=1, align="center")
        left, top, right, bottom = bounds
        if right - left <= width and bottom - top <= height:
            return wrapped, face, (left + right) / 2, (top + bottom) / 2
    return None


class ComicPage:
    def __init__(self, path, *, detect_only=False, refine=None):
        with Image.open(path) as source:
            if source.format != "JPEG" or source.width * source.height > 32_000_000:
                raise ValueError("Invalid source page")
            self.image = np.array(source.convert("RGB"))
        default = ("C:/Windows/Fonts/comic.ttf" if os.name == "nt"
                   else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
        if not detect_only:
            self.font = ImageFont.truetype(os.environ.get("PANEL_CT_FONT", default), 24)
        local_models(detect_only)
        detector = RTDetrV2ONNXDetection()
        detector.initialize()
        blocks = refine(self.image, detector.detect) if refine else detector.detect(self.image)
        ocr = PPOCRv5Engine()
        ocr.initialize(lang="en")
        self.blocks = []
        self.unread_bubbles = []
        for block in ocr.process_image(self.image, blocks):
            block.text = " ".join(block.text.split())
            if re.search(r"https?://|www\.", block.text, re.I):
                continue
            if re.search(r"[a-zA-Z]", block.text):
                self.blocks.append(block)
            elif block.bubble_xyxy is not None and block.lines:
                # The detector and line finder agree, even if OCR missed a short reply.
                self.unread_bubbles.append(block)
        self.blocks.sort(key=lambda block: (block.xyxy[1], block.xyxy[0]))
        self.inpainter = None

    def restore_art(self, image, mask, bounds):
        if self.inpainter is None:
            # Use the ONNX pipeline variant. Its input is RGB and a 2D erase mask.
            class Pipeline(MIGAN):
                use_pipeline_for_onnx = True
                use_pipeline = True

            self.inpainter = Pipeline("cpu", backend="onnx")
        x, y, right, bottom = bounds
        area = np.s_[max(0, y-90):bottom+90, max(0, x-90):right+90]
        crop = image[area]
        submask = mask[area]
        if submask.any():
            filled = self.inpainter.forward(crop, submask, Config())
            crop[submask > 0] = filled[submask > 0]

    def render(self, translations):
        clean = self.image.copy()
        draw = ImageDraw.Draw(Image.fromarray(self.image))
        labels = []
        for block, text in zip(self.blocks, translations, strict=True):
            x, y, right, bottom = map(int, block.xyxy)
            w, h = right - x, bottom - y
            free = block.bubble_xyxy is None
            inset = 3 if free else max(3, min(w, h) // 14)
            layout = fit_text(draw, text, self.font, w - 2*inset, h - 2*inset)
            if not layout:
                continue  # Keep the original text if no layout fits.
            mask = generate_mask(self.image, [block])
            if not mask.any():
                continue
            region = self.image[y:bottom, x:right]
            dark = np.median(region) < 105
            if free:
                self.restore_art(clean, mask, (x, y, right, bottom))
            else:
                # Sample the bubble paper, excluding dark or bright ink.
                bg = np.percentile(region, 15 if dark else 85, axis=(0, 1)).astype(np.uint8)
                clean[y:bottom, x:right][mask[y:bottom, x:right] > 0] = bg
                for line in block.lines:
                    x1, y1 = np.min(line, axis=0).astype(int)
                    x2, y2 = np.max(line, axis=0).astype(int)
                    clean[max(y, y1-2):min(bottom, y2+3), max(x, x1-2):min(right, x2+3)] = bg
            wrapped, face, dx, dy = layout
            labels.append(((x+w/2-dx, y+h/2-dy), wrapped, face, dark, free))
        self.rendered_count = len(labels)
        result = Image.fromarray(clean)
        draw = ImageDraw.Draw(result)
        for pos, text, face, dark, outline in labels:
            ink, edge = ("white", "black") if dark else ("black", "white")
            draw.multiline_text(pos, text, font=face, fill=ink, align="center", spacing=1,
                                stroke_width=2 if outline else 0, stroke_fill=edge)
        output = BytesIO()
        result.save(output, "JPEG", quality=92, subsampling=0)
        return output.getvalue()
