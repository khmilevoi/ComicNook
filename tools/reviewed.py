"""Подготовка, передача и проверка редакторских страниц. См. REVIEWED.md."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import zipfile
from contextlib import contextmanager
from http.client import HTTPSConnection


MANIFEST = 2 * 1024**2
JPEG = 25 * 1024**2
ORIGINAL = 32 * 1024**2
NONE = 'none'


def check(ok, message):
    if not ok:
        raise ValueError(message)


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


def sha(value):
    check(isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value), 'Неверный SHA-256')
    return value


def book_id(value):
    check(isinstance(value, str) and re.fullmatch('[a-z0-9][a-z0-9-]{0,80}', value), 'Неверный id')
    return value


def encode(value):
    return json.dumps(value, separators=(',', ':'), allow_nan=False).encode()


def read(path, limit):
    info = path.lstat()
    check(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= limit, f'Недопустимый файл {path.name}')
    with path.open('rb') as stream:
        data = stream.read(limit + 1)
    check(len(data) == info.st_size, f'Файл изменился {path.name}')
    return data


def image_size(blob, decode=True):
    from PIL import Image

    check(blob.startswith(b'\xff\xd8'), 'Ожидался JPEG')
    with Image.open(io.BytesIO(blob), formats=['JPEG']) as image:
        if decode:
            check(image.width * image.height <= Image.MAX_IMAGE_PIXELS, 'Слишком большой растр')
            image.load()
        return image.size


def box(values):
    check(isinstance(values, list) and all(type(v) is int for v in values), 'Нужны целые координаты')
    left, top, right, bottom = values[:4]
    check(0 <= left < right <= 10000 and 0 <= top < bottom <= 10000, 'Границы прямоугольника')
    return left, top, right, bottom


def frames(rows):
    check(isinstance(rows, list) and len(rows) <= 128, 'Число кадров')
    for row in rows:
        left, top, right, bottom = box(row)
        if len(row) == 4:
            continue
        check(10 <= len(row) <= 132 and len(row) % 2 == 0, 'Число вершин')
        points = list(zip(row[4::2], row[5::2]))
        check(all(left <= x <= right and top <= y <= bottom for x, y in points), 'Контур вне рамки')
        check(sum(x*v - y*u for (x, y), (u, v) in zip(points, points[1:] + points[:1])),
              'Нулевая площадь контура')
    return rows


def options(values):
    check(isinstance(values, dict) and set(values) <= {'cover', 'ordered', 'editorial'} and
          all(type(v) is bool for v in values.values()), 'Параметры разметки')
    return values


def region(row):
    left, top, right, bottom = box(row)
    return dict(x=left/10000, y=top/10000, w=(right-left)/10000, h=(bottom-top)/10000)


def dialogue(row):
    check(isinstance(row, list) and len(row) in (4, 8), 'Координаты текста или облачка')
    result = region(row[:4])
    if len(row) == 8:
        result['bubble'] = region(row[4:])
    return result


def text_row(item):
    def coords(rect):
        x, y, w, h = (rect[k] for k in ('x', 'y', 'w', 'h'))
        check(all(type(v) in (int, float) for v in (x, y, w, h)), 'Ожидались числовые координаты')
        return [round(v*10000) for v in (x, y, x+w, y+h)]

    row = coords(item) + (coords(item['bubble']) if 'bubble' in item else [])
    check(dialogue(row) == item, 'Недопустимая геометрия текста')
    return row


def prepare(document, images):
    check(document.get('units', 10000) == 10000, 'Единицы координат')
    book = book_id(document['bookId'])
    pages, files = {}, {}
    entries = document['entries']
    check(isinstance(entries, list) and 1 <= len(entries) <= 10000, 'Число записей')
    for entry in entries:
        n = entry['page']
        check(type(n) is int and 1 <= n <= 10000 and str(n) not in pages, 'Номер или дубль страницы')
        item = dict(source=sha(entry['sha256']))
        if 'frames' in entry:
            item['frames'] = frames(entry['frames'])
        if 'options' in entry:
            check('frames' in entry, 'Параметры требуют поля frames')
            item['options'] = options(entry['options'])
        if 'captions' in entry:
            check('text' not in entry and isinstance(entry['captions'], list), 'Поле captions')
            text = []
            for caption in entry['captions']:
                check(isinstance(caption, list) and len(caption) in (4, 5) and
                      len(caption[1]) == 4 and (len(caption) == 4 or len(caption[4]) == 4),
                      'Формат подписи')
                text.append(caption[1] + (caption[4] if len(caption) == 5 else []))
        else:
            text = entry.get('text', [])
        check(isinstance(text, list) and len(text) <= 512, 'Число подписей')
        check(entry.get('frames') != [] or not text, 'Обзор без остановок не содержит текста')
        if 'captions' in entry or 'text' in entry:
            item['dialogues'] = [dialogue(row) for row in text]
        if n in images:
            blob = images[n]()
            size = image_size(blob)
            if 'width' in entry or 'height' in entry:
                check(size == (entry['width'], entry['height']), f'Размер JPEG страницы {n}')
            item['revision'] = digest(blob)
            files[item['revision']] = (images[n], size)
        check(len(item) > 1, f'Нет изменений страницы {n}')
        pages[str(n)] = item
    check(all(str(n) in pages for n in images), 'Для JPEG нет записи с SHA-256 оригинала')
    return dict(id=book, pages=pages), files


@contextmanager
def pictures(path):
    """Обращаемся к файлам по номеру, архив на диск не распаковываем."""
    images = {}

    def add(name, reader):
        match = re.fullmatch(r'([0-9]+)\.jpe?g', name, re.I)
        check(match and 1 <= int(match[1]) <= 10000 and int(match[1]) not in images,
              'Ожидаются JPEG с уникальными номерами')
        images[int(match[1])] = reader

    if path is None:
        yield images
        return
    check(not path.is_symlink(), 'Ссылка вместо каталога или архива')
    if path.is_dir():
        for file in path.iterdir():
            add(file.name, lambda file=file: read(file, JPEG))
        check(images, 'Пустой каталог')
        yield images
    else:
        check(path.is_file(), 'Нет архива')
        with zipfile.ZipFile(path) as archive:
            for member in archive.infolist():
                check(0 < member.file_size <= JPEG, 'Размер файла в архиве')
                add(member.filename, lambda member=member: archive.read(member))
            check(images, 'Пустой архив')
            yield images


def layout(data, count):
    """Валидация на приёме и ожидаемый ответ API."""
    pages = data['pages']
    check(set(data) == {'id', 'pages'} and isinstance(pages, dict) and len(pages) <= count,
          'Структура манифеста')
    result = {}
    for key, item in pages.items():
        check(key == str(int(key)) and 1 <= int(key) <= count, 'Страница вне каталога')
        check(set(item) <= {'source', 'revision', 'frames', 'dialogues', 'options'} and
              ('revision' in item or 'frames' in item), f'Нет кадра или перевода страницы {key}')
        check('options' not in item or 'frames' in item, 'Параметры требуют поля frames')
        sha(item['source'])
        if 'revision' in item:
            sha(item['revision'])
        boxes = item.get('dialogues', [])
        check(isinstance(boxes, list) and len(boxes) <= 512, 'Число подписей')
        text = [text_row(b) for b in boxes]
        if 'frames' in item:
            check(item['frames'] or not text, 'Обзор без остановок не содержит текста')
            result[key] = [item['source'], frames(item['frames']), text]
            if flags := options(item.get('options', {})):
                result[key].append(flags)
    return dict(version=1, id=data['id'], count=count, pages=result)


def directory(path, create=False):
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    info = path.lstat()
    check(stat.S_ISDIR(info.st_mode), f'Не каталог {path.name}')
    if os.name == 'posix':
        check(info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700,
              f'Права каталога {path.name}')


def store(path, blob, replace=False):
    """Атомарная замена только для указателя manifest.json. Остальные файлы неизменяемы."""
    fd, name = tempfile.mkstemp(dir=path.parent)
    tmp = Path(name)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(blob)
            f.flush()
            os.fsync(f.fileno())
        check(read(tmp, len(blob)) == blob, 'Ошибка записи')
        if replace:
            os.replace(tmp, path)
        elif os.name == 'nt':
            os.rename(tmp, path)  # На Windows отказывает, если назначение уже существует.
        else:
            os.link(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
    sync_directory(path.parent)


def sync_directory(path):
    if os.name == 'posix':
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def edition(library, book):
    rows = json.loads(read(library / 'index.json', ORIGINAL))
    counts = [row['pages'] for row in rows if row['id'] == book]
    check(len(counts) == 1 and type(counts[0]) is int and 1 <= counts[0] <= 10000 and
          stat.S_ISDIR((library / book).lstat().st_mode), 'Проверьте id и каталог издания')
    return counts[0]


def apply(request, library, cache, receive):
    action = request['action']
    check(action in ('plan', 'publish', 'rollback', 'verify'), 'Неизвестная команда')
    book = book_id(request['id'])
    count = edition(library, book)
    reviewed = cache / 'reviewed'
    base = reviewed / book
    active, history = base / 'manifest.json', base / '.history'
    write = action in ('publish', 'rollback')
    for path in (reviewed, base, history):
        if os.path.lexists(path):
            directory(path)
    old = read(active, MANIFEST) if os.path.lexists(active) else None
    before = digest(old) if old else NONE
    if write or request.get('expect') is not None:
        check(before == request.get('expect'), f'Версия изменилась, сейчас {before}')
    current = json.loads(old) if old else dict(id=book, pages={})
    check(current['id'] == book, 'Чужой манифест')
    data = current
    raw = old
    offered = set()
    if action in ('plan', 'publish'):
        pages = current['pages'].copy()
        check(request['pages'], 'Нет изменений')
        for key, item in request['pages'].items():
            previous = pages.get(key, {})
            if previous.get('source') != item['source']:
                previous = {}
            pages[key] = previous | item
            if 'revision' in item:
                offered.add(sha(item['revision']))
        data = dict(id=book, pages=dict(sorted(pages.items(), key=lambda p: int(p[0]))))
        if data != current:
            raw = encode(data)
    elif action == 'rollback':
        target = request['target']
        raw = None if target == NONE else read(history / (sha(target) + '.json'), MANIFEST)
        check(not raw or digest(raw) == target, 'Ошибка SHA-256 резервной копии')
        data = json.loads(raw) if raw else dict(id=book, pages={})
    check(data['id'] == book and len(raw or b'') <= MANIFEST, 'Неверный манифест или размер')
    geometry = layout(data, count)
    check(len(encode(geometry)) <= MANIFEST, 'Разметка превышает 2 МиБ')
    images = {}

    def originals():
        for key, item in data['pages'].items():
            source = read(library / book / (key + '.jpg'), ORIGINAL)
            check(source.startswith(b'\xff\xd8') and digest(source) == item['source'],
                  f'Проверьте оригинал страницы {key}')
            if 'revision' in item:
                size = image_size(source, decode=False)
                check(images.setdefault(item['revision'], size) == size, 'Разные размеры оригиналов')

    originals()
    if write:
        for path in (reviewed, base, history):
            directory(path, create=True)
            sync_directory(path.parent)
    missing = 0
    for rev, size in images.items():
        path = base / (rev + '.jpg')
        exists = os.path.lexists(path)
        if not exists:
            check(rev in offered, f'Отсутствует сохранённый перевод {rev}')
            check(request['sizes'][rev] == list(size), f'Размер JPEG не совпал с оригиналом {rev}')
            missing += 1
            if action == 'plan':
                continue
        blob = read(path, JPEG) if exists else receive(rev)
        check(0 < len(blob) <= JPEG and digest(blob) == rev and image_size(blob) == size,
              f'Проверьте размер и SHA-256 перевода {rev}')
        if not exists:
            store(path, blob)
    after = digest(raw) if raw else NONE
    if write and after != before:
        if old:
            backup = history / (before + '.json')
            if not os.path.lexists(backup):
                store(backup, old)
            check(read(backup, MANIFEST) == old, 'Ошибка резервной копии')
        check(edition(library, book) == count, 'Каталог изменился')
        originals()
        if raw:
            store(active, raw, replace=True)
            check(read(active, MANIFEST) == raw, 'Ошибка установки')
        else:
            active.unlink()
            sync_directory(base)
    result = dict(id=book, before=before, after=after, count=count, frames=len(geometry['pages']),
                  translations=sum('revision' in i for i in data['pages'].values()), upload=missing)
    if action == 'verify':
        result['data'] = data
    return result


def receiver():
    import fcntl

    def receive(rev):
        print('JPEG', rev, flush=True)
        size = int.from_bytes(sys.stdin.buffer.read(4), 'big')
        check(0 < size <= JPEG, 'Размер JPEG')
        blob = sys.stdin.buffer.read(size)
        check(len(blob) == size, 'Неполная передача JPEG')
        return blob

    message = sys.stdin.buffer.readline(MANIFEST + 2)
    check(message.endswith(b'\n') and len(message) <= MANIFEST + 1, 'Неполный запрос')
    request = json.loads(message)
    cache = Path('/data/ru')
    directory(cache)
    fd = os.open(cache, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        result = apply(request, Path('/library'), cache, receive)
        sys.stdout.buffer.write(encode(result) + b'\n')
    finally:
        os.close(fd)


def transfer(request, files):
    message = encode(request)
    check(len(message) <= MANIFEST, 'Слишком большой запрос')
    script = Path(__file__).read_bytes()
    # Код и данные идут по stdin. Пользовательские строки не входят в команду SSH.
    command = """set -eu
test "$(hostname)" = panelhost
test "$(id -un)" = paneluser
c=$(docker ps -q --filter label=com.docker.compose.project=panel --filter label=com.docker.compose.service=progress)
test -n "$c"
test "$(printf '%s\\n' "$c" | wc -l)" = 1
test "$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}:{{.RW}}{{end}}{{end}}' "$c")" = panel-comics_panel-progress:true
test "$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/library"}}{{.Source}}:{{.RW}}{{end}}{{end}}' "$c")" = /home/paneluser/apps/panel-comics/public/library:false
exec docker exec -i "$c" /opt/venv/bin/python -IB -c """ + (
        f"""'import sys;__name__="receiver";exec(sys.stdin.buffer.read({len(script)}));receiver()'""")
    args = ['ssh', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
            '-o', 'UpdateHostKeys=no', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=20',
            '-o', 'ServerAliveCountMax=3', 'panelhost.local', command]
    with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as process:
        process.stdin.write(script + message + b'\n')
        process.stdin.flush()
        while True:
            answer = process.stdout.readline(MANIFEST + 4096)
            check(answer.endswith(b'\n'), 'Приём на Pi прерван')
            if not answer.startswith(b'JPEG '):
                result = json.loads(answer)
                break
            rev = sha(answer[5:-1].decode())
            check(request['action'] == 'publish' and rev in files, 'Неожиданный запрос JPEG')
            blob = files.pop(rev)[0]()
            check(digest(blob) == rev, 'Файл изменился после проверки')
            process.stdin.write(len(blob).to_bytes(4, 'big') + blob)
            process.stdin.flush()
        process.stdin.close()
        check(not process.wait(), 'Ошибка SSH')
        return result


def verify(data, count):
    host = HTTPSConnection('panel.lan.example.com', timeout=60)

    def get(path, mime='application/json', limit=MANIFEST):
        host.request('GET', '/api/translation' + path, headers={'Cache-Control': 'no-cache'})
        with host.getresponse() as res:
            check(res.status == 200 and res.headers.get_content_type() == mime,
                  f'{path} HTTP {res.status}')
            body = res.read(limit+1)
            check(len(body) <= limit, 'Слишком большой ответ')
            return json.loads(body) if mime == 'application/json' else body

    try:
        book = data['id']
        check(get(f'/{book}/layout') == layout(data, count), 'Разметка в API не совпала')
        translations = {n: item['revision'] for n, item in data['pages'].items() if 'revision' in item}
        if translations:
            state = get('?ids=' + book)[book]
            for n, rev in translations.items():
                check(int(n) in state['ready'] and state['revisions'][n] == rev,
                      f'Не совпала версия страницы {n}')
                blob = get(f'/{book}/{n}.jpg?revision={rev}', 'image/jpeg', JPEG)
                check(digest(blob) == rev, f'Не совпал JPEG страницы {n}')
    finally:
        host.close()


@contextmanager
def package(path, images=None):
    if path.is_dir():
        check(images is None, 'Укажите файл JSON вместе с --images')
        documents = list(path.glob('*.json'))
        archives = list(path.glob('*.cbz'))
        if (path / 'jpg').is_dir():
            archives.append(path / 'jpg')
        check(len(documents) == 1 and len(archives) <= 1, 'Уточните путь к JSON и изображениям')
        images = archives[0] if archives else None
        path = documents[0]
    with pictures(images) as readers:
        data, files = prepare(json.loads(read(path, ORIGINAL)), readers)
        data['sizes'] = {rev: list(size) for rev, (_, size) in files.items()}
        yield data, files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    for action in ('plan', 'publish', 'rollback', 'verify'):
        cli = commands.add_parser(action)
        if action in ('plan', 'publish'):
            cli.add_argument('source', type=Path, help='Каталог комплекта или JSON')
            cli.add_argument('--images', type=Path, help='CBZ или каталог JPEG')
        else:
            cli.add_argument('id')
        if action == 'rollback':
            cli.add_argument('target', help='SHA-256 из истории либо none')
        if action != 'plan':
            cli.add_argument('--expect', required=action != 'verify', help='Текущий SHA-256 либо none')
    args = parser.parse_args()
    if args.action in ('plan', 'publish'):
        with package(args.source, args.images) as (request, files):
            request.update(action=args.action, expect=getattr(args, 'expect', None))
            result = transfer(request, files)
    else:
        book_id(args.id)
        result = transfer(vars(args), {})
    if args.action == 'verify':
        verify(result.pop('data'), result['count'])
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, ImportError, zipfile.BadZipFile) as exc:
        raise SystemExit(f'Проверка прервана: {exc}') from None
