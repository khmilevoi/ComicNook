"""Publish a prepared Panel manifest to the LAN-only Raspberry Pi over SSH."""

import hashlib
import io
import json
import os
from pathlib import Path
import re
import shlex
import stat
import subprocess
import sys
import tarfile
import time

STAGE = Path(__file__).resolve().parents[1] / ".panel-stage"
SSH = [
    "ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
    "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=20", "panelhost.local",
]


def local_manifest(arg):
    source = Path(os.path.abspath(arg))
    library = STAGE / "library"
    if source.parent != STAGE or not re.fullmatch(r"(archives|pdfs|partial-[a-z0-9-]+)\.json", source.name):
        raise ValueError("Expected .panel-stage/{archives,pdfs,partial-*}.json")
    for path in (STAGE, source, library):
        if path.resolve(strict=True) != path:
            raise ValueError("Links in the staging path are not allowed")
    return validate_books(json.loads(source.read_text(encoding="utf-8-sig")))


def validate_books(rows):
    library = STAGE / "library"
    if library.resolve(strict=True) != library:
        raise ValueError("Links in the staging path are not allowed")
    if not isinstance(rows, list) or not rows:
        raise ValueError("No books in manifest")
    books = {}
    for row in rows:
        key, pages = row["id"], row["pages"]
        if not re.fullmatch(r"[a-z0-9-]+", key) or key in books or len(key) > 155:
            raise ValueError("Invalid or duplicate book ID")
        if type(pages) is not int or pages < 1 or not isinstance(row["title"], str):
            raise ValueError(f"Invalid record: {key}")
        folder = library / key
        if folder.resolve(strict=True) != folder or not folder.is_dir():
            raise ValueError(f"Invalid directory: {key}")
        names = ["cover.jpg", *(f"{i}.jpg" for i in range(1, pages + 1))]
        if set(os.listdir(folder)) != set(names):
            raise ValueError(f"Missing or unexpected files in {key}")
        files = {}
        for name in names:
            path = folder / name
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_size < 3 or path.resolve() != path:
                raise ValueError(f"Invalid page: {key}/{name}")
            with path.open("rb") as stream:
                if stream.read(3) != b"\xff\xd8\xff":
                    raise ValueError(f"Not a JPEG: {key}/{name}")
                stream.seek(0)
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            files[name] = [info.st_size, digest]
        books[key] = files
        print(f"Checked {key}: {len(files)} JPEGs", flush=True)
    return books


# The remote program receives only validated IDs, relative filenames and checksums.
# No server-side script or list of local paths is persisted.
HOST_CHECKS = r"""
import hashlib, json, os, re, shutil, socket, stat, subprocess, sys, tarfile, tempfile
from pathlib import Path

def require(ok, message):
    if not ok:
        raise ValueError(message)

root = Path('/home/paneluser/apps/panel-comics')
public = root / 'public'
library = public / 'library'
require(socket.gethostname() == 'panelhost' and Path.home() == root.parents[1]
        and Path('/proc/device-tree/model').read_bytes().startswith(b'Raspberry Pi 5 '),
        'Unexpected SSH host')
require(public.resolve(strict=True) == public and root.stat().st_uid == os.getuid(), 'Wrong Panel path')
"""

LEGACY_WEB = r"""
require((public / 'index.html').is_file(), 'Missing Panel HTML')
container = json.loads(subprocess.check_output(['docker','inspect','panel-comics-web-1']))[0]
require(container['State']['Running'] and container['NetworkSettings']['Ports'] ==
        {'80/tcp': [{'HostIp':'192.168.50.10','HostPort':'8731'}]}, 'Unexpected Panel port')
require(any(m['Source'] == str(public) and not m['RW'] and m['Destination'] == '/usr/share/nginx/html'
            for m in container['Mounts']), 'Unexpected web root')
"""

LIBRARY_CHECKS = r"""
os.umask(0o022)
require(not library.is_symlink() and (not library.exists() or
        (library.is_dir() and stat.S_IMODE(library.stat().st_mode) == 0o755)),
        'Unexpected library directory')
require(root.stat().st_dev == (library if library.exists() else public).stat().st_dev,
        'Atomic moves need a single filesystem')
"""

GUARDS = HOST_CHECKS + LEGACY_WEB + LIBRARY_CHECKS
FILE_CHECKS = r"""

def verify(folder, files):
    require(not folder.is_symlink() and folder.is_dir() and
            stat.S_IMODE(folder.stat().st_mode) == 0o755 and
            set(os.listdir(folder)) == set(files), 'Unexpected folder: ' + folder.name)
    for name, (size, digest) in files.items():
        path = folder / name
        info = path.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_size == size and
                stat.S_IMODE(info.st_mode) == 0o644, 'Unexpected file: ' + name)
        with path.open('rb') as stream:
            require(hashlib.file_digest(stream,'sha256').hexdigest() == digest,
                    'Checksum mismatch: ' + folder.name + '/' + name)

def pending(books):
    missing = []
    needed = 0
    for key, files in books.items():
        require(re.fullmatch('[a-z0-9-]{1,155}', key) and len(files) >= 2 and
                set(files) == {'cover.jpg', *(f'{i}.jpg' for i in range(1,len(files)))},
                'Invalid book manifest')
        folder = library / key
        if os.path.lexists(folder):
            verify(folder, files)
        else:
            missing.append(key)
            needed += sum(size + 4096 for size, digest in files.values())
    require(not needed or shutil.disk_usage(root).free > needed + 64*1024**2, 'Insufficient space')
    return missing

"""

UPLOAD = r"""
if sys.argv[1] == 'check':
    print(json.dumps(pending(json.load(sys.stdin))))
    sys.exit(0)

with tempfile.TemporaryDirectory(prefix='.incoming-', dir=root) as tmp:
    stage = Path(tmp)
    with tarfile.open(fileobj=sys.stdin.buffer, mode='r|', bufsize=1024*1024) as archive:
        first = archive.next()
        require(first and first.name == 'manifest.json' and first.isreg(), 'Missing manifest')
        books = json.loads(archive.extractfile(first).read())
        require(pending(books) == list(books), 'Destination changed during upload')
        for key, files in books.items():
            folder = stage / key
            folder.mkdir(mode=0o755)
            for name, (size, digest) in files.items():
                member = archive.next()
                require(member and member.isreg() and member.name == key+'/'+name
                        and member.size == size, 'Unexpected or truncated tar entry')
                with (folder / name).open('xb') as out:
                    shutil.copyfileobj(archive.extractfile(member), out, 1024*1024)
        require(archive.next() is None, 'Unexpected tar entries')
    for key, files in books.items():
        verify(stage / key, files)
    library.mkdir(mode=0o755, exist_ok=True)
    for key in books:
        # GNU mv -Tn never overwrites even an empty directory or nests under it.
        subprocess.run(['mv', '-Tn', '--', str(stage/key), str(library/key)], check=True)
        require(not (stage/key).exists(), 'Destination exists: ' + key)
    print('Published',len(books),'books,',sum(map(len,books.values())),'verified files')
"""


CHECKS = GUARDS + FILE_CHECKS
REMOTE = CHECKS + UPLOAD
SITE = GUARDS + r"""
html, catalog = public/'index.html', library/'index.json'
require(not html.is_symlink() and not catalog.is_symlink(), 'Unexpected link')
prior = 'e00dd008e4bd0b23680f82d2f88a99875ae7ad98e3c5d45d384d99822bc88dc4'
def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

items = json.load(sys.stdin)
with tempfile.TemporaryDirectory(prefix='.site-', dir=root) as tmp:
    page, listing = Path(tmp)/'index.html', Path(tmp)/'index.json'
    for path in (page, listing):
        body, digest = items[path.name]
        path.write_bytes(body.encode('utf-8'))
        require(sha(path) == digest, 'Payload mismatch')
    records = json.loads(listing.read_bytes())
    require(isinstance(records,list) and records, 'Missing catalog')
    ids = set()
    for row in records:
        key,n = row['id'],row['pages']
        require(re.fullmatch('[a-z0-9-]{1,155}',key) and key not in ids and type(n) is int and n>0,
                'Invalid catalog')
        ids.add(key)
        folder = library/key
        require(not folder.is_symlink() and folder.is_dir() and
                set(os.listdir(folder)) == {'cover.jpg', *(f'{i}.jpg' for i in range(1,n+1))},
                'Book is incomplete: '+key)
    if catalog.exists():
        require(sha(catalog) == sha(listing), 'Unexpected previous catalog')
    if sha(html) != sha(page):
        require(sha(html) == prior, 'Existing site changed')
        backup = root / ('index.before-library.' + prior[:12] + '.html')
        if not os.path.lexists(backup):
            with backup.open('xb') as f:
                f.write(html.read_bytes())
        require(not backup.is_symlink() and sha(backup) == prior, 'Backup mismatch')
        print('Backup:',backup.name)
    if not catalog.exists():
        os.link(listing,catalog)
    if sha(html) != sha(page):
        os.replace(page,html)
    print('Published site:',sha(html),'catalog:',sha(catalog),'records:',len(ids))
"""


def command(mode, upload_script=REMOTE):
    script = SITE if mode == "site" else upload_script
    return SSH + ["python3 -B -c " + shlex.quote(script) + " " + mode]


def publish_site():
    files = {}
    for path in (STAGE.parent / "public/index.html", STAGE / "library/index.json"):
        if path.resolve(strict=True) != path:
            raise ValueError("Unexpected link")
        data = path.read_bytes()
        files[path.name] = [data.decode("utf-8"), hashlib.sha256(data).hexdigest()]
    subprocess.run(command("site"), input=json.dumps(files).encode(), check=True)


def write_entry(archive, name, size, stream):
    entry = tarfile.TarInfo(name)
    entry.size = size
    entry.mode = 0o644
    archive.addfile(entry, stream)


def upload(books, script=REMOTE):
    result = subprocess.run(command("check", script), input=json.dumps(books).encode(),
                            stdout=subprocess.PIPE, check=True)
    missing = json.loads(result.stdout)
    print(f"Already verified: {len(books)-len(missing)}. To upload: {len(missing)}.", flush=True)
    if not missing:
        return
    subset = {key: books[key] for key in missing}
    metadata = json.dumps(subset).encode()
    total = sum(size for files in subset.values() for size, _ in files.values())
    sent = 0
    last = time.monotonic()
    with subprocess.Popen(command("upload", script), stdin=subprocess.PIPE) as ssh:
        with tarfile.open(fileobj=ssh.stdin, mode="w|", format=tarfile.USTAR_FORMAT,
                          bufsize=1024*1024) as archive:
            write_entry(archive, "manifest.json", len(metadata), io.BytesIO(metadata))
            for key, files in subset.items():
                for name, (size, _) in files.items():
                    with (STAGE / "library" / key / name).open("rb") as stream:
                        write_entry(archive, f"{key}/{name}", size, stream)
                    sent += size
                    if time.monotonic() - last >= 10 or sent == total:
                        print(f"Sent {sent/2**20:.1f} of {total/2**20:.1f} MiB", flush=True)
                        last = time.monotonic()
    if ssh.returncode:
        raise SystemExit(ssh.returncode)


def main(arg):
    upload(local_manifest(arg))


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python tools/publish_library.py .panel-stage/archives.json|.panel-stage/pdfs.json|--site")
    if sys.argv[1] == "--site":
        publish_site()
    else:
        main(sys.argv[1])
