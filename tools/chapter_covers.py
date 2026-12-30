"""Generate local chapter covers on the Pi. Run python -B tools/chapter_covers.py [--publish].

The default stages and verifies a temporary preview. --publish installs a new
directory only if absent. Existing sets must already match byte for byte.
"""
import argparse
import hashlib
import json
import library_profile
import shlex
import subprocess

import publish_library as panel


def request(publish):
    groups = library_profile.read(panel.STAGE)["extraChapters"]
    covers = library_profile.read(panel.STAGE, "imports.json").get("chapterCovers", {})
    data = (panel.STAGE / "library/index.json").read_bytes()
    books = {r["id"]: r for r in json.loads(data)}
    if not groups or not isinstance(covers, dict):
        raise ValueError("Missing chapters or invalid cover options")
    known = set()
    for key, entries in groups.items():
        book = books[key]
        seen, last = set(), 0
        for start, label, end in entries:
            if not (type(start) is int and type(end) is int and last < start <= end <= book["pages"]
                    and isinstance(label, str) and label.strip() and label not in seen):
                raise ValueError(f"Bad chapter in {key}: {label}")
            last = end
            seen.add(label)
            name = f"{key}/{start}"
            known.add(name)
            item = covers.get(name, {})
            source = item.get("source", start)
            left, top, right, bottom = item.get("crop", [0, 0, 1, 1])
            if not (set(item) <= {"source", "crop"} and type(source) is int
                    and 1 <= source <= book["pages"] and 0 <= left < right <= 1
                    and 0 <= top < bottom <= 1):
                raise ValueError(f"Bad cover for {name}")
        print(key, book["title"], len(entries), flush=True)
    if not set(covers) <= known:
        raise ValueError("Unknown chapter cover")
    return {"catalog": hashlib.sha256(data).hexdigest(), "groups": groups,
            "covers": covers, "publish": publish}


REMOTE = panel.GUARDS + r"""
import fcntl
from PIL import Image, ImageOps

os.nice(16)
job = json.load(sys.stdin)
index = library/'index.json'
def verify_catalog():
    require(index.resolve()==index and hashlib.sha256(index.read_bytes()).hexdigest()==job['catalog'],
            'Catalog does not match local edition')
verify_catalog()
books = {r['id']:r['pages'] for r in json.loads(index.read_bytes())}
dest = public/'chapters'
lock = os.open(root,os.O_RDONLY | os.O_DIRECTORY)
fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
with tempfile.TemporaryDirectory(prefix='.chapter-check-',dir=root) as tmp:
    stage = Path(tmp)/'chapters'
    stage.mkdir(mode=0o755)
    sizes = {}
    for key, rows in job['groups'].items():
        require(re.fullmatch('[a-z0-9-]+',key) and key in books, 'Unknown edition')
        for page,label,end in rows:
            require(type(page) is int and 1<=page<=end<=books[key], 'Bad page')
            options = job['covers'].get(f'{key}/{page}',{})
            source = options.get('source',page)
            require(type(source) is int and 1<=source<=books[key], 'Bad cover source')
            path = library/key/(str(source)+'.jpg')
            require(path.resolve()==path and path.is_file(), 'Invalid source')
            name = key+'-'+str(page)+'.jpg'
            require(name not in sizes, 'Duplicate file')
            with Image.open(path) as original:
                require(original.format=='JPEG', 'Invalid source image')
                original.draft('RGB',(800,1120))
                im = ImageOps.exif_transpose(original).convert('RGB')
            w,h = im.size
            if 'crop' in options:
                l,t,r,b = options['crop']
                require(0<=l<r<=1 and 0<=t<b<=1, 'Bad cover crop')
                im = im.crop((int(l*w),int(t*h),int(r*w),int(b*h)))
            cover = im.resize((350,round(350*im.height/im.width)),Image.Resampling.LANCZOS)
            cover.info.clear()
            with (stage/name).open('xb') as f:
                cover.save(f,format='JPEG',quality=84,optimize=True)
            with Image.open(stage/name) as check:
                check.load()
                require(check.format=='JPEG' and check.size==cover.size and check.width==350, 'Bad thumbnail')
                sizes[name]=(stage/name).stat().st_size
    verify_catalog()
    require(sizes and set(os.listdir(stage))==set(sizes), 'Staging mismatch')
    if job['publish'] and not os.path.lexists(dest):
        subprocess.run(['mv','-Tn','--',str(stage),str(dest)],check=True)
        require(not stage.exists(), 'Refusing a concurrent change')
    if os.path.lexists(dest):
        require(dest.resolve()==dest and dest.is_dir() and set(os.listdir(dest))==set(sizes), 'Conflicting directory')
        for name,n in sizes.items():
            path=dest/name
            require(path.resolve()==path and path.is_file() and path.stat().st_size==n, 'Unexpected thumbnail')
            if stage.exists():
                require(path.read_bytes()==(stage/name).read_bytes(), 'Existing cover differs')
        print('Published set verified')
    print(len(sizes),'JPEGs,',sum(sizes.values()),'bytes')
"""

if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--publish", action="store_true")
    data = request(cli.parse_args().publish)
    ssh = [panel.SSH[0], "-4", *panel.SSH[1:], "python3 -B -c " + shlex.quote(REMOTE)]
    raise SystemExit(subprocess.run(ssh, input=json.dumps(data).encode()).returncode)
