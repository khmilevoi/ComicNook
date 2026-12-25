"""Import the confirmed local English collections into Panel staging on Windows.

Run one process at a time: python -B tools/import_doomsday.py <id> [<id> ...]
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

from PIL import Image, ImageOps

from import_archives import LIBRARY, STAGE, TAR, check_path, downloads, encode, ensure_dir, require, save


MANIFEST = STAGE / "doomsday.json"
SERIES = "Avengers by Jonathan Hickman - The Complete Collection"
BOOKS = {
    f"hickman-avengers-{n}": (
        f"Avengers by Jonathan Hickman · Vol. {n}",
        f"{SERIES} v{n:02} ({year}) (Digital) (EJGriffin-Empire).cbz",
        size, pages, f"{SERIES} v{n:02}", "zzzzzzzzzzz.jpg",
    )
    for n, (year, size, pages) in enumerate([
        (2020, 420693768, 330),
        (2020, 447388206, 338),
        (2021, 663919931, 506),
        (2021, 645097476, 515),
        (2022, 615606281, 516),
    ], 1)
}
BOOKS["avengers-world"] = (
    "Avengers World · The Complete Collection",
    "Avengers World - The Complete Collection (2019) (Digital) (Zone-Empire).cbr",
    863566276, 510, "Avengers World - The Complete Collection", "zWater.jpg",
)
BOOKS["battleworld-2025-tpb"] = (
    "Battleworld · Vol. 1 (2026)",
    "Battleworld v01 (2026) (digital) (Marika-Empire).cbz",
    446856079, 135, "P", None,
)


def ordered(entries, pages, prefix, extra):
    # Exact ASCII names exclude path components, streams, control bytes and executables.
    by_name = {}
    for name, size in entries:
        require(name not in by_name and 0 < size <= 24 * 1024**2, "Duplicate or invalid member")
        by_name[name] = size
    if prefix == "P":
        names = [f"P{n:05}.jpg" for n in range(1, pages + 1)]
    else:
        names = [f"{prefix}-{n:03}.jpg" for n in range(pages - bool(extra))]
    if extra:
        names.append(extra)
    if "ComicInfo.xml" in by_name:
        require(by_name.pop("ComicInfo.xml") <= 1024**2, "Oversized metadata")
    require(set(by_name) == set(names), "Unexpected entry, wrong volume or missing page")
    require(sum(by_name.values()) <= 2 * 1024**3, "Book too large")
    require(shutil.disk_usage(STAGE).free > sum(by_name.values()) + 64 * 1024**2,
            "Not enough disk space for staging")
    return {name: n for n, name in enumerate(names, 1)}


def images(source, pages, prefix, extra):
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
            for name, number in ordered(entries, pages, prefix, extra).items():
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
    numbers = ordered(entries, pages, prefix, extra)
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


def prepare(key):
    title, filename, size, pages, prefix, extra = BOOKS[key]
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
        for row in json.loads(previous):
            old = row["id"]
            require(old in BOOKS and old not in records and row["pages"] == BOOKS[old][3],
                    "Unexpected manifest record")
            records[old] = row
    require(key not in records, f"Book already prepared: {key}")
    print("Preparing", key, pages, "pages", flush=True)
    with tempfile.TemporaryDirectory(dir=STAGE, prefix=".doomsday-") as tmp:
        output = Path(tmp) / key
        output.mkdir()
        total = 0
        for n, data in images(source, pages, prefix, extra):
            validate_page(output, n, data)
            total += len(data)
        expected = {"cover.jpg", *(f"{i}.jpg" for i in range(1, pages + 1))}
        require(set(os.listdir(output)) == expected, "Incomplete staged book")
        require(source_identity(source) == identity, "Source changed while importing")
        total += (output / "cover.jpg").stat().st_size
        records[key] = {"id": key, "title": title, "pages": pages}
        data = [records[k] for k in BOOKS if k in records]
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
    cli.add_argument("ids", nargs="+", choices=list(BOOKS))
    args = cli.parse_args()
    require(len(set(args.ids)) == len(args.ids), "Duplicate requested ID")
    ensure_dir(STAGE)
    ensure_dir(LIBRARY)
    for key in args.ids:
        prepare(key)
