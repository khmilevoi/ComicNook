"""Prepare the local Panel archive shelf. Run with Python 3.12+ and Pillow on Windows."""
import argparse
import io
import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path, PurePosixPath

import library_profile

ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / ".panel-stage"
LIBRARY = STAGE / "library"
TAR = Path(os.environ["SystemRoot"]) / "System32" / "tar.exe" if os.name == "nt" else "tar"


def downloads():
    import winreg

    key = r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders"
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as folder:
        value = winreg.QueryValueEx(folder, "{374DE290-123F-4565-9164-39C4925E467B}")[0]
    return Path(os.path.expandvars(value))


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def check_path(path):
    require(not path.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT, path)


def ensure_dir(path):
    path.mkdir(exist_ok=True)
    check_path(path)
    require(path.is_dir(), path)


def check_member(name, size, limit=24 * 1024**2):
    require(name and not name.startswith("/") and "\\" not in name and ":" not in name
            and ".." not in name.split("/") and 0 <= size <= limit, name)


@contextmanager
def comic_archive(source):
    if source.suffix.lower() != ".zip":
        yield source
        return
    with zipfile.ZipFile(source) as outer, tempfile.TemporaryDirectory(dir=STAGE) as scratch:
        item, = outer.infolist()
        check_member(item.filename, item.file_size, 128 * 1024**2)
        require(item.filename.lower().endswith(".cbr") and not stat.S_ISLNK(item.external_attr >> 16), source)
        temp = Path(scratch) / "archive.cbr"
        with outer.open(item) as src, temp.open("xb") as dst:
            shutil.copyfileobj(src, dst, 1024**2)
        yield temp


def ordered(entries, book):
    slug, expected = book["id"], book["pages"]
    start = book.get("start", 0)
    last = book.get("extra")
    numbers = {}
    seen = set()
    extra = None
    for name, size in entries:
        check_member(name, size)
        leaf = PurePosixPath(name).name.casefold()
        require(leaf not in seen, name)
        seen.add(leaf)
        if leaf == "comicinfo.xml":
            continue
        if last and leaf == last.casefold():
            extra = name
            continue
        match = re.search(r"-(\d+)\.jpg$", leaf)
        require(match, name)
        index = int(match[1])
        require(index not in numbers, name)
        numbers[index] = name
    require(sorted(numbers) == list(range(start, start + len(numbers))), slug)
    pages = [numbers[i] for i in sorted(numbers)]
    if extra:
        pages.append(extra)
    require(len(pages) == expected, slug)
    print(slug, "first", PurePosixPath(pages[0]).name, "last", PurePosixPath(pages[-1]).name, flush=True)
    return {name: i for i, name in enumerate(pages, 1)}


def images(path, config):
    if path.suffix.lower() == ".cbz":
        with zipfile.ZipFile(path) as book:
            entries = []
            for item in book.infolist():
                require(not stat.S_ISLNK(item.external_attr >> 16), item.filename)
                if not item.is_dir():
                    entries.append((item.filename, item.file_size))
            for name, number in ordered(entries, config).items():
                yield number, book.read(name)
        return

    # bsdtar only writes to stdout. Archive names never determine filesystem paths.
    listing = subprocess.check_output([TAR, "-tvf", path]).splitlines()
    entries = []
    for line in listing:
        if line.startswith(b"d"):
            continue
        require(line.startswith(b"-"), line)
        fields = line.split(None, 8)
        entries.append((fields[8].decode("ascii"), int(fields[4])))
    numbers = ordered(entries, config)
    with subprocess.Popen([TAR, "-xOf", path], stdout=subprocess.PIPE) as process:
        try:
            for name, size in entries:
                data = process.stdout.read(size)
                require(len(data) == size, name)
                if name in numbers:
                    yield numbers[name], data
            require(not process.stdout.read(1) and process.wait() == 0, path)
        finally:
            process.stdout.close()


def encode(image, quality):
    from PIL import Image

    buf = io.BytesIO()
    image.convert("RGB").save(buf, "JPEG", quality=quality, subsampling=0)
    data = buf.getvalue()
    with Image.open(io.BytesIO(data)) as decoded:
        decoded.load()
        require(decoded.size == image.size, "Encoded size mismatch")
    return data


def save(path, data):
    # A rerun verifies existing output without overwriting any changed file.
    if path.exists():
        check_path(path)
        require(path.is_file() and path.read_bytes() == data, path)
    else:
        with path.open("xb") as output:
            output.write(data)
        require(path.read_bytes() == data, path)


def convert(folder, number, original):
    from PIL import Image, ImageOps

    with Image.open(io.BytesIO(original)) as image:
        require(image.format == "JPEG" and image.width * image.height <= 50_000_000, number)
        image.load()
        orientation = image.getexif().get(274, 1)
        if orientation != 1:
            image = ImageOps.exif_transpose(image)
        data = original
        if image.height > 3200 or len(original) > 4 * 1024**2:
            image.thumbnail((image.width, 2900), Image.Resampling.LANCZOS)
            data = encode(image, 92)
        elif orientation != 1:
            data = encode(image, 95)
        save(folder / f"{number}.jpg", data)
        if number == 1:
            image.thumbnail((480, image.height), Image.Resampling.LANCZOS)
            save(folder / "cover.jpg", encode(image, 93))
        return int(data is not original), int(orientation != 1)


def prepare(book):
    slug, title, pattern, pages = book["id"], book["title"], book["file"], book["pages"]
    require(re.fullmatch("[a-z0-9-]+", slug), slug)
    source, = downloads().glob(pattern)
    check_path(source)
    folder = LIBRARY / slug
    ensure_dir(folder)
    changed = rotated = 0
    with comic_archive(source) as archive:
        for number, data in images(archive, book):
            modified, corrected = convert(folder, number, data)
            changed += modified
            rotated += corrected
    names = {f"{i}.jpg" for i in range(1, pages + 1)} | {"cover.jpg"}
    require({file.name for file in folder.iterdir()} == names, slug)
    total = sum(file.stat().st_size for file in folder.iterdir())
    print(slug, "pages", pages, "bytes", total, "re-encoded", changed, "rotated", rotated, flush=True)
    return {"id": slug, "title": title, "pages": pages}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--additions", action="store_true")
    section = "additions" if cli.parse_args().additions else "archives"
    books = library_profile.books(STAGE, section)
    ensure_dir(STAGE)
    ensure_dir(LIBRARY)
    with ThreadPoolExecutor(max_workers=2 if section == "additions" else 3) as pool:
        records = list(pool.map(prepare, books))
    data = json.dumps(records, ensure_ascii=section == "archives", indent=2) + "\n"
    save(STAGE / f"{section}.json", data.encode("utf-8"))
