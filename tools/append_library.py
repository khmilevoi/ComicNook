"""Incremental Panel publication. Run from the project root.

python -B tools/append_library.py upload <id> <page-count>
python -B tools/append_library.py prepare [--manifest partial-batch.json]
python -B tools/append_library.py release <current-catalog-sha256>

Only release updates the public index. The managed web app is deployed separately.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import tempfile

import library_profile
import publish_library as publisher

STAGE = publisher.STAGE
CATALOG = STAGE / "library" / "index.json"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read(path):
    if path.resolve(strict=True) != path:
        raise ValueError(f"Unexpected link: {path.name}")
    return path.read_bytes()


def records(data):
    rows = json.loads(data)
    if not isinstance(rows, list) or not rows:
        raise ValueError("Empty catalog")
    seen = set()
    for row in rows:
        key = row["id"]
        if (not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,80}", key) or key in seen
                or not isinstance(row["title"], str) or not row["title"].strip()
                or type(row["pages"]) is not int or row["pages"] < 1):
            raise ValueError(f"Invalid or duplicate record: {key}")
        seen.add(key)
    return rows


MANAGED_WEB = r"""
container = json.loads(subprocess.check_output(['docker','inspect','panel-web-1']))[0]
require(container['State']['Running'] and
        {'HostIp':'192.168.50.10','HostPort':'8731'} in
        (container['NetworkSettings']['Ports'].get('80/tcp') or []), 'Unexpected Panel port')
require(any(m['Source']==str(library) and not m['RW'] and
            m['Destination']=='/usr/share/nginx/html/library' for m in container['Mounts']),
        'Unexpected library mount')
"""
CHECKS = publisher.HOST_CHECKS + MANAGED_WEB + publisher.LIBRARY_CHECKS + publisher.FILE_CHECKS
REMOTE = CHECKS + r"""
import fcntl
import urllib.request

def sha(data):
    return hashlib.sha256(data).hexdigest()

def read(path):
    require(not path.is_symlink() and path.is_file(), 'Invalid file: '+path.name)
    return path.read_bytes()

def check_folder(row):
    key, n = row['id'], row['pages']
    require(re.fullmatch('[a-z0-9][a-z0-9-]{0,80}',key) and type(n) is int and n>0,
            'Invalid catalog record')
    folder = library/key
    require(not folder.is_symlink() and folder.is_dir() and
            stat.S_IMODE(folder.stat().st_mode)==0o755, 'Invalid folder: '+key)
    expected = {'cover.jpg', *(f'{i}.jpg' for i in range(1,n+1))}
    require(set(os.listdir(folder))==expected, 'Incomplete folder: '+key)
    for name in expected:
        info = (folder/name).lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_size>2 and
                stat.S_IMODE(info.st_mode)==0o644, 'Invalid JPEG: '+key+'/'+name)

def backup(path, data):
    target = root/(path.name+'.before.'+sha(data))
    if not os.path.lexists(target):
        with target.open('xb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
    require(read(target)==data, 'Backup mismatch')
    print('Verified backup',target.name)

def stage(folder, name, data):
    path = folder / name
    with path.open('xb') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    require(read(path)==data, 'Staging mismatch')
    return path

request = json.load(sys.stdin)
lock = os.open(root,os.O_RDONLY|os.O_DIRECTORY)
fcntl.flock(lock,fcntl.LOCK_EX)
catalog = library/'index.json'
before = read(catalog)
current = json.loads(before)
desired = request['catalog'].encode()
require(sha(desired)==request['sha'], 'Catalog checksum mismatch')
rows = json.loads(desired)
require(rows[:len(current)]==current, 'Existing records changed')
require(len({r['id'] for r in rows})==len(rows), 'Duplicate IDs')
require(sha(before) in (request['previous'],sha(desired)), 'Catalog changed')
if before != desired:
    require(set(request['new'])=={r['id'] for r in rows[len(current):]}, 'Wrong additions')
for row in rows:
    check_folder(row)
require(not pending(request['new']), 'Upload missing')
print('Checked',len(rows),'books,',sum(r['pages'] for r in rows),'pages')
if sys.argv[1]=='prepare':
    sys.exit(0)
require(sys.argv[1]=='release','Invalid action')
client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
with tempfile.TemporaryDirectory(dir=root,prefix='.release-') as tmp:
    if before != desired:
        backup(catalog,before)
        path = stage(Path(tmp),catalog.name,desired)
        require(read(catalog)==before, 'Concurrent change detected')
        os.replace(path,catalog)
    try:
        with client.open('http://192.168.50.10:8731/library/index.json', timeout=15) as result:
            require(result.status==200 and result.read()==desired, 'GET mismatch /library/index.json')
            print('/library/index.json',result.status,sha(desired))
    except Exception:
        if before != desired and read(catalog)==desired:
            os.replace(stage(Path(tmp),catalog.name,before),catalog)
        raise
"""


def remote(action, data):
    cmd = publisher.SSH + ["python3 -B -c " + shlex.quote(REMOTE) + " " + action]
    subprocess.run(cmd, input=json.dumps(data).encode(), check=True)


def normalize_additions(existing, additions):
    # Тот же расчёт, что при первичной сборке каталога. Node запускается только локально.
    result = subprocess.run(
        ["node", str(Path(__file__).with_name("catalog-arcs.mjs"))],
        input=json.dumps({"existing": existing, "additions": additions,
                          "profile": library_profile.read(STAGE)}).encode(),
        stdout=subprocess.PIPE, check=True,
    )
    return records(result.stdout)


def prepare(manifest="additions.json"):
    if not re.fullmatch(r"(additions|partial-[a-z0-9-]+)\.json", manifest):
        raise ValueError("Invalid manifest filename")
    original = read(CATALOG)
    existing = records(original)
    additions = normalize_additions(existing, records(read(STAGE / manifest)))
    known = {row["id"]: row for row in existing}
    for row in additions:
        if row["id"] in known and known[row["id"]] != row:
            raise ValueError("Refusing to overwrite an existing book")
    extra = [row for row in additions if row["id"] not in known]
    combined = existing + extra
    data = ((json.dumps(combined, ensure_ascii=False, indent=2) + "\n").encode()
            if extra else original)
    remote("prepare", {"catalog": data.decode(), "previous": digest(original),
                       "sha": digest(data), "new": publisher.validate_books(extra or additions)})
    if data != original:
        backup = STAGE / ("index.before." + digest(original) + ".json")
        if not os.path.lexists(backup):
            with backup.open("xb") as file:
                file.write(original)
        if read(backup) != original or read(CATALOG) != original:
            raise ValueError("Local catalog changed")
        with tempfile.TemporaryDirectory(dir=STAGE) as tmp:
            staged = Path(tmp) / "index.json"
            staged.write_bytes(data)
            os.replace(staged, CATALOG)
    print("Local catalog:", digest(read(CATALOG)), "books:", len(combined))


def release(previous_catalog):
    data = read(CATALOG)
    desired = records(data)
    new = {}
    if digest(data) != previous_catalog:
        original = read(STAGE / ("index.before." + previous_catalog + ".json"))
        base = records(original)
        if digest(original) != previous_catalog or desired[:len(base)] != base:
            raise ValueError("Catalog is not an extension of the specified snapshot")
        additions = desired[len(base):]
        if additions and normalize_additions(base, additions) != additions:
            raise ValueError("Missing or incomplete arc metadata: run prepare before release")
        new = publisher.validate_books(additions)
    remote("release", {"catalog": data.decode(), "sha": digest(data),
                       "previous": previous_catalog, "new": new})


def checksum(text):
    if not re.fullmatch("[0-9a-fA-F]{64}", text):
        raise argparse.ArgumentTypeError("Expected SHA-256")
    return text.lower()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    modes = cli.add_subparsers(dest="action", required=True)
    upload = modes.add_parser("upload")
    upload.add_argument("id")
    upload.add_argument("pages", type=int)
    prepare_cli = modes.add_parser("prepare")
    prepare_cli.add_argument("--manifest", default="additions.json")
    publish = modes.add_parser("release")
    publish.add_argument("previous_catalog", type=checksum)
    args = cli.parse_args()
    publisher.SSH.insert(1, "-4")
    if args.action == "upload":
        if args.id in {row["id"] for row in records(read(CATALOG))}:
            cli.error("Book already listed in the local catalog")
        books = publisher.validate_books([{"id": args.id, "title": args.id, "pages": args.pages}])
        publisher.upload(books, CHECKS + publisher.UPLOAD)
    elif args.action == "prepare":
        prepare(args.manifest)
    else:
        release(args.previous_catalog)
