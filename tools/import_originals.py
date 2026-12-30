"""Import the configured archives into Panel staging on Windows.

Run one process at a time: python -B tools/import_originals.py <id> [<id> ...]
The original archives are only read. JPEG bodies are preserved byte for byte.
"""

import argparse
import io
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import zipfile

import library_profile

from import_archives import LIBRARY, STAGE, TAR, check_path, downloads, encode, ensure_dir, require, save


MANIFEST = STAGE / "partial-originals.json"


def ordered(entries, book):
    prefix, digits, extra = book["prefix"], book["digits"], book.get("extra")
    start = book["start"]
    require(type(start) is int and start >= 0 and type(digits) is int and 1 <= digits <= 8, "Invalid numbering")
    # Exact ASCII names exclude path components, streams, control bytes and executables.
    by_name = {}
    for name, size in entries:
        require(name not in by_name and 0 < size <= 24 * 1024**2, "Duplicate or invalid member")
        by_name[name] = size
    names = [f"{prefix}{n:0{digits}}.jpg" for n in range(start, start + book["pages"] - bool(extra))]
    if extra:
        names.append(extra)
    require(all(name.isascii() and name.isprintable() and not any(c in name for c in "/\\:")
                for name in names) and len(set(names)) == book["pages"], "Invalid page name")
    if "ComicInfo.xml" in by_name:
        require(by_name.pop("ComicInfo.xml") <= 1024**2, "Oversized metadata")
    require(set(by_name) == set(names), "Unexpected entry, wrong volume or missing page")
    require(sum(by_name.values()) <= 2 * 1024**3, "Book too large")
    require(shutil.disk_usage(STAGE).free > sum(by_name.values()) + 64 * 1024**2,
            "Not enough disk space for staging")
    return {name: n for n, name in enumerate(names, 1)}


def images(source, config):
    if source.suffix.lower() == ".cbz":
        with zipfile.ZipFile(source) as book:
            entries = []
            for item in book.infolist():
                require(item.orig_filename == item.filename and not item.flag_bits & 1 and
                        not item.external_attr & stat.FILE_ATTRIBUTE_REPARSE_POINT and
                        stat.S_IFMT(item.external_attr >> 16) in (0, stat.S_IFREG) and
                        item.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED),
                        "Non-regular or unsupported ZIP entry")
                entries.append((item.filename, item.file_size))
            for name, number in ordered(entries, config).items():
                yield number, book.read(name)
        return

    # RAR listing order differs from page order. Only pipe regular members to
    # stdout and map the known names to one-based numeric destination paths.
    require(source.suffix.lower() == ".cbr", "Unsupported archive")
    listing = subprocess.check_output([TAR, "-tvf", source]).splitlines()
    entries = []
    for line in listing:
        parts = line.split(None, 8)
        require(line.startswith(b"-") and len(parts) == 9, "Non-regular RAR entry")
        entries.append((parts[8].decode("ascii"), int(parts[4])))
    numbers = ordered(entries, config)
    with subprocess.Popen([TAR, "-xOf", source], stdout=subprocess.PIPE) as proc:
        try:
            for name, size in entries:
                body = proc.stdout.read(size)
                require(len(body) == size, "Incomplete RAR member")
                if name in numbers:
                    yield numbers[name], body
            require(not proc.stdout.read(1) and proc.wait() == 0, "RAR extraction failed")
        finally:
            proc.stdout.close()


def source_identity(path):
    check_path(path)
    info = path.stat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, "Expected ordinary file")
    return info.st_ino, info.st_size, info.st_mtime_ns


def validate_page(folder, number, data):
    from PIL import Image, ImageOps

    with Image.open(io.BytesIO(data), formats=["JPEG"]) as image:
        require(image.width * image.height <= 50_000_000, "Oversized JPEG")
        if number == 1:
            cover = ImageOps.exif_transpose(image)
            require(cover.width >= 480, "Unexpected cover size")
            cover.thumbnail((480, cover.height), Image.Resampling.LANCZOS)
            save(folder / "cover.jpg", encode(cover, 93))
        else:
            image.draft("RGB", (240, 240))
            image.load()
    save(folder / f"{number}.jpg", data)


def prepare(key, books):
    row = books[key]
    title, filename, size, pages = row["title"], row["file"], row["size"], row["pages"]
    directory = downloads()
    check_path(directory)
    source = directory / filename
    identity = source_identity(source)
    require(identity[1] == size, f"Wrong size or incomplete download: {key}")
    folder = LIBRARY / key
    require(not os.path.lexists(folder), f"Book folder already exists: {key}")
    previous = None
    records = {}
    if os.path.lexists(MANIFEST):
        check_path(MANIFEST)
        previous = MANIFEST.read_bytes()
        for previous_row in json.loads(previous):
            old = previous_row["id"]
            require(old in books and old not in records and previous_row["pages"] == books[old]["pages"],
                    "Unexpected manifest record")
            records[old] = previous_row
    require(key not in records, f"Book already prepared: {key}")
    print("Preparing", key, pages, "pages", flush=True)
    with tempfile.TemporaryDirectory(dir=STAGE, prefix=".originals-") as tmp:
        output = Path(tmp) / key
        output.mkdir()
        total = 0
        for n, data in images(source, row):
            validate_page(output, n, data)
            total += len(data)
        expected = {"cover.jpg", *(f"{i}.jpg" for i in range(1, pages + 1))}
        require(set(os.listdir(output)) == expected, "Incomplete staged book")
        require(source_identity(source) == identity, "Source changed while importing")
        total += (output / "cover.jpg").stat().st_size
        records[key] = {"id": key, "title": title, "pages": pages}
        data = [records[k] for k in books if k in records]
        temp = Path(tmp) / "manifest.json"
        save(temp, (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode())
        require((MANIFEST.read_bytes() if MANIFEST.exists() else None) == previous,
                "Another import updated the manifest")
        output.rename(folder)
        try:
            os.replace(temp, MANIFEST)
        except OSError:
            folder.rename(output)
            raise
    print("READY", key, pages, "original JPEGs + cover", total, "bytes", flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("ids", nargs="+")
    args = cli.parse_args()
    books = {b["id"]: b for b in library_profile.books(STAGE, "originals")}
    require(set(args.ids) <= set(books), "Unknown requested ID")
    require(len(set(args.ids)) == len(args.ids), "Duplicate requested ID")
    ensure_dir(STAGE)
    ensure_dir(LIBRARY)
    for key in args.ids:
        prepare(key, books)
