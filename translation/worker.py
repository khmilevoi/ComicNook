"""Translate a single local comic page. The caller schedules jobs and owns the JPEG cache."""
import base64
import hashlib
import json
import os
from pathlib import Path
import random
import re
import shutil
import subprocess
import sys
import tempfile
import time

import requests

NODE = os.environ.get("PANEL_NODE") or shutil.which("node")
# При запуске Node с изолированным окружением Windows нужен SystemRoot.
NODE_ENV = {"SystemRoot": os.environ["SystemRoot"]} if os.name == "nt" else {}


class WorkerError(Exception):
    """Only these fixed codes may cross the process boundary."""

    def __init__(self, code, reason=None):
        super().__init__(code)
        self.reason = reason or code


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temp = Path(handle.name)
    try:
        temp.write_bytes(data)
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def payload(texts, context=None):
    body = {"source_lang": "EN", "target_lang": "RU", "text": texts}
    if context:
        body["context"] = context
    return json.dumps(body, ensure_ascii=False).encode("utf-8")


def batches(texts, context=None):
    batch = []
    for text in texts:
        if len(batch) == 50 or len(payload(batch + [text], context)) > 128 * 1024:
            if batch:
                yield batch
            batch = []
        if len(payload([text], context)) > 128 * 1024:
            raise WorkerError("too_large")
        batch.append(text)
    if batch:
        yield batch


def request_translation(body, key):
    host = "api-free.deepl.com" if key.endswith(":fx") else "api.deepl.com"
    headers = {"Authorization": f"DeepL-Auth-Key {key}", "Content-Type": "application/json"}
    for attempt in range(3):
        try:
            response = requests.post(
                f"https://{host}/v2/translate", headers=headers, data=body,
                timeout=(5, 30), allow_redirects=False,
            )
        except requests.RequestException:
            # A timeout may happen after billing. Don't blindly repeat a paid request.
            raise WorkerError("unavailable", "network") from None
        code = response.status_code
        if code == 200:
            try:
                return [item["text"] for item in response.json()["translations"]]
            except (KeyError, ValueError, TypeError):
                raise WorkerError("unavailable", "bad_response") from None
        if code in (401, 403):
            raise WorkerError("auth")
        if code == 456:
            raise WorkerError("quota")
        reason = "rate_limit" if code == 429 else "temporary" if 500 <= code < 600 else None
        if code not in (429, 529, 500, 503, 504) or attempt == 2:
            raise WorkerError("unavailable", reason)
        delay = response.headers.get("Retry-After")
        if delay and (not delay.isdecimal() or int(delay) > 10):
            raise WorkerError("unavailable", reason)
        time.sleep(int(delay) if delay else 2**attempt + random.random())


def translate(texts, key, cache, context=None):
    # Store every successful batch before requesting the next or starting typesetting.
    # Cache keys cover the exact request, including source/target and text order.
    result = []
    for batch in batches(texts, context):
        body = payload(batch, context)
        path = cache / (hashlib.sha256(body).hexdigest() + ".json")
        if path.exists():
            values = json.loads(path.read_bytes())
        else:
            values = request_translation(body, key)
        if (not isinstance(values, list) or len(values) != len(batch)
                or not all(isinstance(s, str) and s.strip() for s in values)):
            raise WorkerError("unavailable", "bad_response")
        if not path.exists():
            atomic_write(path, json.dumps(values, ensure_ascii=False).encode())
        result.extend(values)
    return result


# Only unambiguous candidates for the stylised S/5 and R/B glyphs.
LETTERING = {
    "WOBLD": "WORLD", "TBEE": "TREE", "LIE5": "LIES",
    "A5GARD": "ASGARD", "BULED": "RULED", "I5": "IS",
}


def correct_ocr(text):
    """Repair known lettering confusions before caching the translation request."""
    # S resembles 5 and R resembles B in stylised capitals. Require whole
    # words in prose or a standalone reply, never replace digits globally.
    text = re.sub(r"^(\s*)YE5(?=[.!?…]*\s*$)", r"\1YES", text, flags=re.I)
    tokens = re.compile(r"(?<![\w-])[A-Za-z5]+(?![\w-])")
    suspects = {word.upper() for word in tokens.findall(text)} & LETTERING.keys()
    if len(suspects) < 2:
        return text

    def repair(match):
        word = match.group()
        if word.upper() == "I5" and not re.search(r"\bIT\s+$", text[:match.start()], re.I):
            return word
        return LETTERING.get(word.upper(), word)

    text = tokens.sub(repair, text)
    # BO and WO can also be names. Only repair the interrupted relative clause.
    if "BULED" in suspects and re.search(r"\bRULED\s+BY\b", text, re.I):
        text = re.sub(r"([.,]\s*)[BW]O(?=--\s*$)", r"\1WHO", text, flags=re.I)
    return text


def sound_effect(text):
    """Only filter obvious standalone effects outside balloons, never translation input."""
    letters = re.sub("[^A-Z]", "", text.upper())
    # Distorted, oversized lettering can split into an elongated word and a
    # vowel-only fragment. Avoid filtering ordinary exclamations like "NOOO!".
    words = re.findall("[A-Z]+", text.upper())
    if (len(words) == 2 and re.fullmatch(r"[A-Z]{1,3}([AEIOU])\1+[A-Z]{0,2}", words[0])
            and re.fullmatch("[AEIOU]{3,}", words[1])):
        return True
    folded = re.sub(r"(.)\1+", r"\1", letters)
    return (len(letters) >= 3 and len(folded) == 1) or folded in {
        "BAM", "BANG", "BEDOP", "BEP", "BOM", "BUZ", "CLANG", "CRASH", "DING",
        "KABOM", "POW", "SPLASH", "SWISH", "THUD", "THUNK", "THWACK", "THWOP",
        "WHAM", "WHOSH", "ZAP",
    }


def reading_rasters(image, request):
    """Используем тот же размер растра для каждого детектора, что и читалка."""
    frames = not request["panels"]
    bubbles = any("bubble" in box for box in request["dialogues"])
    if not (frames or bubbles) or not hasattr(image, "__array_interface__"):
        return
    from PIL import Image
    source = Image.fromarray(image)

    def raster(limit, mode, *args):
        scale = min(1, limit / max(source.size))
        size = tuple(max(1, int(n * scale + .5)) for n in source.size)
        small = source if scale == 1 else source.resize(size, Image.Resampling.BILINEAR)
        data = small.convert(mode, *args).tobytes()
        return {"width": size[0], "height": size[1], "data": base64.b64encode(data).decode("ascii")}

    if frames:
        request["framePixels"] = raster(800, "RGBA")
    if bubbles:
        # Та же яркость, что при проверке перемычки на холсте читалки.
        request["pixels"] = raster(1500, "L", (.25, .5, .25, 0))


def reading_order(page, boxes, layout):
    """Локальный модуль читалки получает геометрию, без текста и ключей служб."""
    if len(boxes) < 2:
        return list(range(len(boxes)))
    height, width = page.image.shape[:2]
    request = {"pageWidth": width, "pageHeight": height, "dialogues": boxes,
               "panels": layout.get("panels", []), "reviewed": layout.get("dialogues", [])}
    reading_rasters(page.image, request)
    if not NODE:
        raise WorkerError("processing")
    result = subprocess.run(
        [NODE, str(Path(__file__).with_name("order.cjs"))],
        input=json.dumps(request, separators=(",", ":")).encode(),
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=10,
        env=NODE_ENV,
    )
    order = json.loads(result.stdout)
    if (not isinstance(order, list) or not all(type(i) is int for i in order)
            or sorted(order) != list(range(len(boxes)))):
        raise WorkerError("processing")
    return order


def page_order(page, layout):
    """Одна видимая область может содержать несколько исходных блоков OCR."""
    height, width = page.image.shape[:2]

    def rect(bounds):
        try:
            x, y, right, bottom = (
                round(max(0, min(1, float(value) / size)) * 10000)
                for value, size in zip(bounds, (width, height, width, height), strict=True)
            )
        except (ValueError, TypeError, OverflowError):
            return None
        if right <= x or bottom <= y:
            return None
        return {"x": x / 10000, "y": y / 10000,
                "w": (right - x) / 10000, "h": (bottom - y) / 10000}

    boxes, members, hidden = [], [], []
    for index, block in enumerate(page.blocks + page.unread_bubbles):
        box = rect(block.xyxy)
        recognized = index < len(page.blocks)
        if not box or (block.bubble_xyxy is None and sound_effect(block.text)):
            if recognized:
                hidden.append(index)
            continue
        if block.bubble_xyxy is not None:
            bubble = rect(block.bubble_xyxy)
            if bubble:
                box["bubble"] = bubble
        if box not in boxes:
            boxes.append(box)
            members.append([])
        if recognized:
            members[boxes.index(box)].append(index)
    order = reading_order(page, boxes, layout)
    indices = [index for i in order for index in members[i]]
    return [boxes[i] for i in order], indices + hidden


def refined_blocks(image, detect):
    """Keep the full-page pass and recover smaller text in overlapping tiles."""
    blocks = detect(image)
    height, width = image.shape[:2]
    dx, dy = width * 2 // 5, height * 2 // 5
    if not dx or not dy:
        return blocks

    def duplicate(a, b):
        x, y, r, s = map(int, a)
        u, v, p, q = map(int, b)
        area = max(0, min(r, p) - max(x, u)) * max(0, min(s, q) - max(y, v))
        return area >= 0.55 * min((r - x) * (s - y), (p - u) * (q - v))

    def shift(box, x, y):
        # Preserve the detector's array type for OCR and rendering.
        result = box.copy()
        for i, offset in enumerate((x, y, x, y)):
            result[i] += offset
        return result

    for y in (0, dy):
        for x in (0, dx):
            tile = image[y:y + height - dy, x:x + width - dx]
            for block in detect(tile):
                # Discard fragments at artificial seams, including clipped balloons.
                a, b, r, s = block.bubble_xyxy if block.bubble_xyxy is not None else block.xyxy
                if ((x and a <= 2) or (y and b <= 2)
                        or (not x and r >= width - dx - 2) or (not y and s >= height - dy - 2)):
                    continue
                block.xyxy = shift(block.xyxy, x, y)
                if block.bubble_xyxy is not None:
                    block.bubble_xyxy = shift(block.bubble_xyxy, x, y)
                old = next((item for item in blocks if duplicate(item.xyxy, block.xyxy)), None)
                if old is not None:
                    if old.bubble_xyxy is None and block.bubble_xyxy is not None:
                        old.bubble_xyxy = block.bubble_xyxy
                        old.text_class = block.text_class
                    continue
                block.lines = [[[u + x, v + y] for u, v in line] for line in block.lines or []]
                blocks.append(block)
    return blocks


def save_geometry(source, output, page, boxes, detailed=False):
    with source.open("rb") as handle:
        digest = hashlib.file_digest(handle, "sha256").hexdigest()
    metadata = {"sha256": digest, "dialogues": boxes}
    if detailed:
        metadata["recognized"] = len(page.blocks)
    atomic_write(output, json.dumps(metadata, separators=(",", ":")).encode())


def detect(source, output, detailed=False, layout=None):
    if source.resolve() == output.resolve():
        raise WorkerError("invalid")
    from comic_page import ComicPage

    options = {"refine": refined_blocks} if detailed else {}
    page = ComicPage(source, detect_only=True, **options)
    boxes, _ = page_order(page, layout or {})
    save_geometry(source, output, page, boxes, detailed)


def process(source, output, detailed=False, layout=None):
    secret = os.environ.get("DEEPL_AUTH_KEY_FILE")
    key = (Path(secret).read_text(encoding="utf-8-sig") if secret
           else os.environ.get("DEEPL_AUTH_KEY", "")).strip()
    if not key:
        raise WorkerError("auth")
    if output.resolve() == source.resolve():
        raise WorkerError("invalid")
    from comic_page import ComicPage

    cache = Path(os.environ.get("PANEL_CT_CACHE", output.parent / ".texts"))
    page = ComicPage(source, refine=refined_blocks) if detailed else ComicPage(source)
    boxes, order = page_order(page, layout or {})
    try:
        save_geometry(source, output.with_suffix(".geometry.json"), page, boxes, detailed)
    except (OSError, ValueError, TypeError, OverflowError):
        if detailed:
            raise
        boxes = []
    texts = [correct_ocr(page.blocks[i].text) for i in order]
    context = "\n".join(texts)[:8192] if detailed else None
    if texts:
        translated = translate(texts, key, cache, context)
        # Отрисовка работает с исходными индексами, в том числе для одинаковых строк.
        original = [None] * len(page.blocks)
        for i, value in zip(order, translated, strict=True):
            original[i] = value
        image = page.render(original)
    else:
        image = source.read_bytes()
    if detailed and (not texts or not page.rendered_count):
        raise WorkerError("no_text")
    # Publish the JPEG last: the queue treats its presence as a completed job.
    try:
        metadata = {"sha256": hashlib.sha256(image).hexdigest(), "dialogues": boxes}
        if detailed:
            metadata["translated"] = page.rendered_count
        atomic_write(output.with_name(output.name + ".dialogues.json"),
                     json.dumps(metadata, separators=(",", ":")).encode())
    except (OSError, ValueError, TypeError, OverflowError):
        pass  # Optional geometry must never invalidate a successful translation.
    atomic_write(output, image)


def main():
    mode = sys.argv[1] if len(sys.argv) == 4 else None
    if len(sys.argv) != 3 and mode not in ("--dialogues", "--refine", "--refine-dialogues"):
        print("invalid", file=sys.stderr)
        return 2
    try:
        action = detect if mode in ("--dialogues", "--refine-dialogues") else process
        layout = json.load(sys.stdin.buffer) if os.environ.get("PANEL_READING_LAYOUT") == "stdin" else None
        action(Path(sys.argv[-2]), Path(sys.argv[-1]), mode in ("--refine", "--refine-dialogues"), layout)
    except WorkerError as exc:
        print(exc.reason, file=sys.stderr)
        return 1
    except Exception:
        # Never pass remote responses, OCR text, paths or credentials to clients.
        print("processing", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
