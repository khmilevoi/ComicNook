"""Translate a single local comic page. The caller schedules jobs and owns the JPEG cache."""
import hashlib
import json
import os
from pathlib import Path
import random
import re
import sys
import tempfile
import time

import requests


class WorkerError(Exception):
    """Only these fixed codes may cross the process boundary."""


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temp = Path(handle.name)
    try:
        temp.write_bytes(data)
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def payload(texts):
    body = {"source_lang": "EN", "target_lang": "RU", "text": texts}
    return json.dumps(body, ensure_ascii=False).encode("utf-8")


def batches(texts):
    batch = []
    for text in texts:
        if len(batch) == 50 or len(payload(batch + [text])) > 128 * 1024:
            if batch:
                yield batch
            batch = []
        if len(payload([text])) > 128 * 1024:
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
            raise WorkerError("unavailable") from None
        code = response.status_code
        if code == 200:
            try:
                return [item["text"] for item in response.json()["translations"]]
            except (KeyError, ValueError, TypeError):
                raise WorkerError("unavailable") from None
        if code in (401, 403):
            raise WorkerError("auth")
        if code == 456:
            raise WorkerError("quota")
        if code not in (429, 529, 500, 503, 504) or attempt == 2:
            raise WorkerError("unavailable")
        delay = response.headers.get("Retry-After")
        if delay and (not delay.isdecimal() or int(delay) > 10):
            raise WorkerError("unavailable")
        time.sleep(int(delay) if delay else 2**attempt + random.random())


def translate(texts, key, cache):
    # Store every successful batch before requesting the next or starting typesetting.
    # Cache keys cover the exact request, including source/target and text order.
    result = []
    for batch in batches(texts):
        body = payload(batch)
        path = cache / (hashlib.sha256(body).hexdigest() + ".json")
        if path.exists():
            values = json.loads(path.read_bytes())
        else:
            values = request_translation(body, key)
        if (not isinstance(values, list) or len(values) != len(batch)
                or not all(isinstance(s, str) and s.strip() for s in values)):
            raise WorkerError("unavailable")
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


def process(source, output):
    secret = os.environ.get("DEEPL_AUTH_KEY_FILE")
    key = (Path(secret).read_text(encoding="utf-8-sig") if secret
           else os.environ.get("DEEPL_AUTH_KEY", "")).strip()
    if not key:
        raise WorkerError("auth")
    if output.resolve() == source.resolve():
        raise WorkerError("invalid")
    from comic_page import ComicPage

    cache = Path(os.environ.get("PANEL_CT_CACHE", output.parent / ".texts"))
    page = ComicPage(source)
    texts = [correct_ocr(block.text) for block in page.blocks]
    if not texts:
        atomic_write(output, source.read_bytes())
        return
    translations = translate(texts, key, cache)
    atomic_write(output, page.render(translations))


def main():
    if len(sys.argv) != 3:
        print("invalid", file=sys.stderr)
        return 2
    try:
        process(Path(sys.argv[1]), Path(sys.argv[2]))
    except WorkerError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    except Exception:
        # Never pass remote responses, OCR text, paths or credentials to clients.
        print("processing", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
