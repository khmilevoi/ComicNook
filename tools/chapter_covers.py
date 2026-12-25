"""Generate local chapter covers on the Pi. Run python -B tools/chapter_covers.py [--publish].

The default stages and verifies a temporary preview. --publish installs a new
directory only if absent. Existing sets must already match byte for byte.
"""
import argparse
import ast
import hashlib
import json
import re
import shlex
import subprocess

import publish_library as panel


def request(publish):
    root = panel.STAGE.parent
    data = (panel.STAGE / "library/index.json").read_bytes()
    books = {r["id"]: r for r in json.loads(data)}
    # Read data literals only. Never run JS or send script text to the board.
    source = (root / "src/extra-chapters.js").read_text(encoding="utf-8")
    source = re.sub(r"(?m)^[ \t]*//.*$", "", source).strip()
    tree = ast.parse(source.removeprefix("export const extraChapters = ").removesuffix(";"), mode="eval")
    groups = ast.literal_eval(tree)
    if not groups or len(tree.body.keys) != len(groups):
        raise ValueError("Missing or repeated book ID")
    for key, entries in groups.items():
        book = books[key]
        seen, last = set(), 0
        for start, label, end in entries:
            if not (type(start) is int and type(end) is int and last < start <= end <= book["pages"]
                    and isinstance(label, str) and label.strip() and label not in seen):
                raise ValueError(f"Bad chapter in {key}: {label}")
            last = end
            seen.add(label)
        print(key, book["title"], len(entries), flush=True)
    return {"catalog": hashlib.sha256(data).hexdigest(), "groups": groups, "publish": publish}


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
            # Fan of a Fan starts directly with comic panels. Use the Robbie Reyes variant.
            source = 122 if (key,page)==('ghost-racers',97) else page
            path = library/key/(str(source)+'.jpg')
            require(path.resolve()==path and path.is_file(), 'Invalid source')
            name = key+'-'+str(page)+'.jpg'
            require(name not in sizes, 'Duplicate file')
            with Image.open(path) as original:
                require(original.format=='JPEG', 'Invalid source image')
                original.draft('RGB',(800,1120))
                im = ImageOps.exif_transpose(original).convert('RGB')
            w,h = im.size
            if (key,page)==('avengers-world',332):  # omit the previous issue recap
                im = im.crop((0,int(.146*h),w,h))
            if (key,page)==('marvel-1872',92):  # Red Wolf title panel only
                im = im.crop((int(.05*w),int(.485*h),int(.53*w),int(.943*h)))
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
