"""Incremental Panel publication. Run from the project root.

python -B tools/append_library.py upload <id> <page-count>
python -B tools/append_library.py prepare [--manifest additions.json|doomsday.json]
python -B tools/append_library.py release <current-html-sha256> <current-catalog-sha256>

Only release changes the public catalog or page. For an HTML-only release the
local catalog must equal the remote one, and no staged book files are needed.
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

import publish_library as publisher

STAGE = publisher.STAGE
CATALOG = STAGE / "library" / "index.json"
HTML = STAGE.parent / "public" / "index.html"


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


REMOTE = publisher.CHECKS + r"""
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
catalog, html = library/'index.json', public/'index.html'
before = {catalog:read(catalog), html:read(html)}
current = json.loads(before[catalog])
desired = request['catalog'].encode()
require(sha(desired)==request['sha'], 'Catalog checksum mismatch')
rows = json.loads(desired)
require(rows[:len(current)]==current, 'Existing records changed')
require(len({r['id'] for r in rows})==len(rows), 'Duplicate IDs')
require(sha(before[catalog]) in (request['previous'],sha(desired)), 'Catalog changed')
if before[catalog] != desired:
    require(set(request['new'])=={r['id'] for r in rows[len(current):]}, 'Wrong additions')
for row in rows:
    check_folder(row)
require(not pending(request['new']), 'Upload missing')
print('Checked',len(rows),'books,',sum(r['pages'] for r in rows),'pages')
if sys.argv[1]=='prepare':
    sys.exit(0)
require(sys.argv[1]=='release','Invalid action')
page = request['html'].encode()
require(sha(page)==request['html_sha'], 'HTML checksum mismatch')
require(sha(before[html]) in (request['previous_html'],sha(page)), 'HTML changed')
updates = {catalog:desired, html:page}
client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
with tempfile.TemporaryDirectory(dir=root,prefix='.release-') as tmp:
    staged = {}
    for target,data in updates.items():
        if before[target]!=data:
            backup(target,before[target])
            staged[target]=stage(Path(tmp),target.name,data)
    changed = []
    try:
        for target,path in staged.items():
            require(read(target)==before[target], 'Concurrent change detected')
            os.replace(path,target)
            changed.append(target)
        for target,url in [(catalog,'/library/index.json'),(html,'/')]:
            with client.open('http://192.168.50.10:8731'+url, timeout=15) as result:
                require(result.status==200 and result.read()==updates[target], 'GET mismatch '+url)
                print(url,result.status,sha(updates[target]))
    except Exception:
        for target in reversed(changed):
            if read(target)==updates[target]:
                os.replace(stage(Path(tmp),target.name,before[target]),target)
        raise
"""


def remote(action, data):
    cmd = publisher.SSH + ["python3 -B -c " + shlex.quote(REMOTE) + " " + action]
    subprocess.run(cmd, input=json.dumps(data).encode(), check=True)


def prepare(manifest="additions.json"):
    original = read(CATALOG)
    existing = records(original)
    additions = records(read(STAGE / manifest))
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


def release(previous_html, previous_catalog):
    data, html = read(CATALOG), read(HTML)
    desired = records(data)
    new = {}
    if digest(data) != previous_catalog:
        original = read(STAGE / ("index.before." + previous_catalog + ".json"))
        base = records(original)
        if digest(original) != previous_catalog or desired[:len(base)] != base:
            raise ValueError("Catalog is not an extension of the specified snapshot")
        new = publisher.validate_books(desired[len(base):])
    remote("release", {"catalog": data.decode(), "sha": digest(data),
                       "previous": previous_catalog, "new": new,
                       "html": html.decode(), "html_sha": digest(html),
                       "previous_html": previous_html})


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
    prepare_cli.add_argument("--manifest", choices=("additions.json", "doomsday.json"), default="additions.json")
    publish = modes.add_parser("release")
    publish.add_argument("previous_html", type=checksum)
    publish.add_argument("previous_catalog", type=checksum)
    args = cli.parse_args()
    publisher.SSH.insert(1, "-4")
    if args.action == "upload":
        if args.id in {row["id"] for row in records(read(CATALOG))}:
            cli.error("Book already listed in the local catalog")
        publisher.upload(publisher.validate_books([{"id": args.id, "title": args.id, "pages": args.pages}]))
    elif args.action == "prepare":
        prepare(args.manifest)
    else:
        release(args.previous_html, args.previous_catalog)
