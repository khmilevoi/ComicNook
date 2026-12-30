"""Refresh page-sizes.json in the local library profile, or pass --check to verify only."""
import argparse
import hashlib
import inspect
import json
import library_profile
from pathlib import Path
import subprocess
from tempfile import NamedTemporaryFile


def measure(catalog):
    import re
    import socket
    import stat

    root = Path('/home/paneluser/apps/panel-comics/public/library')
    index = root / 'index.json'
    if (socket.gethostname() != 'panelhost' or Path.home() != Path('/home/paneluser')
            or index.resolve() != index or not index.is_file()):
        raise ValueError('Unexpected library host or path')
    raw = index.read_bytes()
    if hashlib.sha256(raw).hexdigest() != catalog:
        raise ValueError('Local and remote catalogs differ')

    sizes = {}
    for book in json.loads(raw):
        slug, count = book['id'], book['pages']
        folder = root / slug
        if (not re.fullmatch('[a-z0-9][a-z0-9-]{0,80}', slug) or slug in sizes
                or folder.resolve() != folder or type(count) is not int or not 1 <= count <= 10000):
            raise ValueError(f'Invalid book: {slug}')
        sizes[slug] = []
        for n in range(1, count + 1):
            page = folder / f'{n}.jpg'
            info = page.lstat()
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 25 * 1024**2:
                raise ValueError(f'Invalid page: {page}')
            sizes[slug].append(info.st_size)
    if index.read_bytes() != raw:
        raise ValueError('Remote catalog changed during scan')
    print(json.dumps(sizes))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='fail on differences without writing')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    profile = library_profile.directory(root / '.panel-stage')
    library_profile.read(root / '.panel-stage')
    index = root / '.panel-stage/library/index.json'
    raw = index.read_bytes()
    catalog = hashlib.sha256(raw).hexdigest()
    program = 'import hashlib, json\nfrom pathlib import Path\n' + inspect.getsource(measure)
    program += f'\nmeasure({catalog!r})\n'
    ssh = ['ssh', '-4', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
           '-o', 'UpdateHostKeys=no', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=20',
           'panelhost.local', 'nice -n 19 python3 -B -']
    sizes = json.loads(subprocess.check_output(ssh, input=program.encode(), timeout=120))
    if index.read_bytes() != raw:
        raise ValueError('Local catalog changed during scan')
    output = profile / 'page-sizes.json'
    if output.is_symlink() or output.parent.resolve() != output.parent:
        raise ValueError('Unexpected output path')
    data = json.dumps(dict(catalog=catalog, sizes=sizes), separators=(',', ':')) + '\n'
    if not output.exists() or output.read_text(encoding='utf-8') != data:
        if args.check:
            raise SystemExit('page-sizes.json is stale. Run python -B tools/page_sizes.py')
        with NamedTemporaryFile(dir=output.parent, delete=False) as tmp:
            tmp.write(data.encode())
        Path(tmp.name).replace(output)
    print(len(sizes), 'books,', sum(map(len, sizes.values())), 'pages,',
          sum(map(sum, sizes.values())), 'bytes')


if __name__ == '__main__':
    main()
