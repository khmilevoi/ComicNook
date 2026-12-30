"""Prepare PDFs configured in imports.json for Panel. Requires Pillow and pypdfium2."""

import json
from concurrent.futures import ProcessPoolExecutor
from io import BytesIO
from pathlib import Path

import library_profile
import pypdfium2 as pdf
from PIL import Image, ImageChops, ImageStat

STAGE = Path(__file__).resolve().parents[1] / ".panel-stage"


def render(page, height):
    bitmap = page.render(scale=height / page.get_height())
    try:
        return bitmap.to_pil().convert("RGB")
    finally:
        bitmap.close()


def single_jpeg(page):
    # The PDF rotates landscape images in the opposite direction to the page.
    # Keep the encoded JPEG, omitting only the white PDF margins.
    obj, = page.get_objects()
    if obj.type != pdf.raw.FPDF_PAGEOBJ_IMAGE or obj.get_filters() != ["DCTDecode"]:
        raise ValueError("Expected a single JPEG")
    return bytes(obj.get_data())


def verify(page, image, original_jpeg, number):
    # Compare with an independent, low-resolution render including PDF rotation.
    ref = render(page, 192)
    if original_jpeg:
        width = round(192 * image.width / image.height)
        x = (ref.width - width) // 2
        ref = ref.crop((x, 0, x + width, ref.height))
    if abs(image.width / image.height - ref.width / ref.height) > 0.02:
        raise ValueError("Incorrect aspect ratio")
    preview = image.convert("RGB").resize((64, 64))
    diff = ImageChops.difference(preview, ref.resize((64, 64)))
    if max(ImageStat.Stat(diff).mean) > 18:
        raise ValueError("Page differs from the original render")
    if max(ImageStat.Stat(preview).stddev) < 3:
        print(f"Low contrast on page {number}", flush=True)


def prepare(book):
    key, title, filename, count = book["id"], book["title"], book["file"], book["pages"]
    original_jpeg = book["mode"] == "jpeg"
    source = Path.home() / "Downloads" / filename
    target = STAGE / "library" / key
    target.mkdir(parents=True, exist_ok=False)
    doc = pdf.PdfDocument(source)
    if len(doc) != count:
        raise ValueError(f"{title}: unexpected page count")
    for number, page in enumerate(doc, 1):
        try:
            if original_jpeg:
                data = single_jpeg(page)
            else:
                # Layered scan. Composite the foreground + background.
                scan = render(page, 2500)
                out = BytesIO()
                scan.save(out, "JPEG", quality=91, subsampling=0)
                data = out.getvalue()
            with Image.open(BytesIO(data)) as image:
                # Decode a reduced JPEG for checks, leaving the page bytes intact.
                if number != 1:
                    image.draft("RGB", (200, 180))
                image.load()
                verify(page, image, original_jpeg, number)
                if number == 1:
                    image.thumbnail((480, 900), Image.Resampling.LANCZOS)
                    image.save(target / "cover.jpg", "JPEG", quality=92, subsampling=0)
            (target / f"{number}.jpg").write_bytes(data)
            if number % 25 == 0 or number == count:
                print(f"{title} {number}/{count}", flush=True)
        except Exception as error:
            raise RuntimeError(f"{title}, page {number}: {error}") from error
        finally:
            page.close()
    doc.close()
    return {"id": key, "title": title, "pages": count}


if __name__ == "__main__":
    books = library_profile.books(STAGE, "pdfs")
    if any(row["mode"] not in ("jpeg", "render") for row in books):
        raise ValueError("Invalid PDF mode")
    with ProcessPoolExecutor(max_workers=2) as pool:
        records = list(pool.map(prepare, books))
    (STAGE / "pdfs.json").write_text(json.dumps(records, indent=2) + "\n", encoding="utf-8")
