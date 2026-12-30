"""Refresh page-matches.json in the local library profile: python -B tools/compare_pages.py

Run the reader's chapter logic locally with Node. Send the comparison code and
ranges to the trusted Pi over stdin. The worker only reads catalogued JPEGs.
A visual pair is a conservative reuse hint, never a claim of file equality.
"""
import inspect
import json
import library_profile
from pathlib import Path
import subprocess


def compare(job):
    import hashlib
    import re
    import socket
    import stat
    import sys
    from collections import defaultdict
    from PIL import Image, ImageChops

    def check(ok, reason):
        if not ok:
            raise ValueError(reason)

    root = Path('/home/paneluser/apps/panel-comics/public/library')
    check(socket.gethostname() == 'panelhost' and Path.home() == Path('/home/paneluser')
          and root.resolve() == root, 'Unexpected library host or path')
    index = root / 'index.json'
    check(index.resolve() == index, 'Unexpected index path')
    raw = index.read_bytes()
    check(hashlib.sha256(raw).hexdigest() == job['catalog'], 'Catalog mismatch')
    files = {}
    counts = {}
    sizes = defaultdict(list)

    def metadata(path):
        s = path.lstat()
        check(stat.S_ISREG(s.st_mode) and s.st_size > 0, 'Invalid page')
        return s.st_size, s.st_ino, s.st_mtime_ns, s.st_ctime_ns

    for item in json.loads(raw):
        slug, count = item['id'], item['pages']
        folder = root / slug
        check(re.fullmatch('[a-z0-9-]+', slug) and slug not in counts and folder.resolve() == folder
              and type(count) is int and count > 0, 'Bad book')
        counts[slug] = count
        for n in range(1, count + 1):
            key = f'{slug}/{n}'
            path = folder / f'{n}.jpg'
            info = metadata(path)
            files[key] = path, info
            sizes[info[0]].append(key)

    # Hash only size collisions, then verify every group byte by byte.
    exact = []
    for keys in sizes.values():
        if len(keys) < 2:
            continue
        hashes = defaultdict(list)
        for key in keys:
            h = hashlib.sha256()
            with files[key][0].open('rb') as f:
                while data := f.read(262144):
                    h.update(data)
            hashes[h.digest()].append(key)
        for group in hashes.values():
            if len(group) < 2:
                continue
            for other in group[1:]:
                with files[group[0]][0].open('rb') as a, files[other][0].open('rb') as b:
                    while data := a.read(262144):
                        check(data == b.read(len(data)), 'Byte mismatch')
                    check(not b.read(1), 'Length mismatch')
            exact.append(group)
    used = {key for group in exact for key in group}
    print(len(files), 'pages,', len(exact), 'exact groups,', len(used), 'members', file=sys.stderr)

    def keyrange(book, first, last):
        check(type(first) is int and type(last) is int and 1 <= first <= last <= counts[book],
              'Bad issue range')
        return [f'{book}/{n}' for n in range(first, last+1)]

    def geometry(key):
        with Image.open(files[key][0]) as im:
            if im.format != 'JPEG' or im.mode != 'RGB' or im.info.get('icc_profile') or im.info.get('exif'):
                return None
            return im.size

    def preview(key):
        with Image.open(files[key][0]) as im:
            im.draft('L', (48, 72))
            return im.convert('L').resize((48, 72), Image.Resampling.BOX)

    def means(im):
        hist = im.histogram()
        pixels = im.width * im.height
        return [sum(j * hist[i+j] for j in range(256)) / pixels
                for i in range(0, len(hist), 256)]

    def maximum(rgb):
        return max(hi for lo, hi in rgb.getextrema())

    def similar(a, b):
        # No registration, cropping or masking. Check the original RGB samples
        # and local blocks so a small changed glyph cannot hide in a global mean.
        with Image.open(files[a][0]) as x, Image.open(files[b][0]) as y:
            diff = ImageChops.difference(x, y)
            if maximum(diff) > 96 or max(means(diff)) > 3.5 or maximum(diff.reduce(16)) > 14:
                return False
            # Area means suppress JPEG noise but retain changes in colour and ink.
            blocks = ImageChops.difference(x.reduce(4), y.reduce(4))
            return maximum(blocks) <= 12 and maximum(blocks.reduce(4)) <= 5

    def nearest(row):
        ranked = sorted((value, i) for i, value in enumerate(row))
        if len(ranked) >= 2 and ranked[0][0] <= 3 and ranked[1][0] - ranked[0][0] >= 2:
            return ranked[0][1]
        return None

    blocked = set(job['blocked'])
    visual = []
    seen = set()
    for pos, (left, right) in enumerate(job['ranges'], 1):
        a, b = keyrange(*left), keyrange(*right)
        check(left[0] != right[0] and not seen.intersection(a+b), 'Overlapping issues')
        seen.update(a+b)
        dims = {k: geometry(k) for k in a+b}
        if not ({dims[k] for k in a} & {dims[k] for k in b} - {None}):
            print(pos, left, 'incompatible editions', file=sys.stderr)
            continue
        # Use every page (including the titles) as a possible competing neighbour.
        thumbs = {k: preview(k) for k in a+b}
        matrix = [[means(ImageChops.difference(thumbs[x], thumbs[y]))[0] for y in b] for x in a]
        reverse = [nearest(row) for row in zip(*matrix)]
        candidates = []
        for i, row in enumerate(matrix):
            j = nearest(row)
            if j is None or reverse[j] != i or not i or not j:
                continue
            x, y = a[i], b[j]
            if {x, y} & (blocked | used) or not dims[x] or dims[x] != dims[y]:
                continue
            candidates.append((i, j))
        # Never fill a gap by offset. Drop both sides of any crossing, and
        # isolated pairs without independent support from an adjacent page.
        ordered = {(i, j) for i, j in candidates
                   if all((i-p)*(j-q) >= 0 for p, q in candidates)}
        close = {(i, j) for i, j in sorted(ordered) if similar(a[i], b[j])}
        pairs = [[a[i], b[j]] for i, j in sorted(close)
                 if (i-1, j-1) in close or (i+1, j+1) in close]
        visual.extend(pairs)
        used.update(k for pair in pairs for k in pair)
        print(pos, left, 'candidates', len(ordered), 'accepted', len(pairs),
              'target bytes', sum(files[y][1][0] for x, y in pairs), file=sys.stderr)

    check(index.read_bytes() == raw and all(metadata(p) == info for p, info in files.values()),
          'Library changed during comparison')
    check(len(used) == sum(map(len, exact)) + 2 * len(visual), 'Overlapping matches')
    print(json.dumps(dict(catalog=job['catalog'], exact=exact, visual=visual)))


def main():
    root = Path(__file__).resolve().parents[1]
    stage = root / '.panel-stage'
    profile = library_profile.directory(stage)

    def request():
        config = library_profile.read(stage, 'imports.json')
        blocked = config.get('blockedMatches', [])
        if not isinstance(blocked, list) or not all(isinstance(k, str) for k in blocked):
            raise ValueError('Invalid blockedMatches')
        args = ['node', 'tools/compare_ranges.mjs', str(profile)]
        return dict(json.loads(subprocess.check_output(args, cwd=root)), blocked=blocked)

    job = request()
    program = 'import json\nfrom pathlib import Path\n' + inspect.getsource(compare)
    program += '\ncompare(' + repr(job) + ')\n'
    ssh = ['ssh', '-4', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
           '-o', 'UpdateHostKeys=no', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=20',
           'panelhost.local', 'nice -n 19 python3 -B -u -']
    result = json.loads(subprocess.check_output(ssh, input=program.encode()))
    if result['catalog'] != job['catalog'] or job != request():
        raise ValueError('Catalog or chapter ranges changed')
    output = profile / 'page-matches.json'
    if output.is_symlink() or output.parent.resolve() != output.parent:
        raise ValueError('Unexpected output path')
    output.write_text(json.dumps(result, separators=(',', ':')) + '\n', encoding='utf-8', newline='\n')
    print(len(result['exact']), 'exact groups,', len(result['visual']), 'visual pairs')


if __name__ == '__main__':
    main()
