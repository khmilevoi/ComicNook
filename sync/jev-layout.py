"""Подготовка локальной геометрии и изображений Jev без доступа к сети и ключам."""
import base64
import io
import itertools
import json
import random
import struct
import subprocess
import sys

import numpy as np
from PIL import Image, ImageDraw


def detect(page, detailed):
    # Базовое разрешение браузера и две независимые проверки масштаба.
    stream = io.BytesIO()
    for limit in ((1536, 1088, 800, 576) if detailed else (800, 1088, 576)):
        scale = min(1.0, limit / max(page.size))
        size = tuple(max(1, int(n * scale + .5)) for n in page.size)
        image = page.resize(size, Image.Resampling.BILINEAR)
        stream.write(struct.pack("<II", *size))
        stream.write(image.convert("RGBA").tobytes())
    result = subprocess.run(
        sys.argv[1:], input=stream.getvalue(), stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, check=True, timeout=40,
    )
    return json.loads(result.stdout)


def decode(box):
    return box["x"], box["y"], box["x"] + box["w"], box["y"] + box["h"]


def encode(rect):
    left, top, right, bottom = rect
    return dict(x=left, y=top, w=right-left, h=bottom-top)


def coordinates(panels):
    return [[round(1000 * n) for n in decode(box)] for box in panels]


def similar(boxes, other):
    return len(boxes) == len(other) and all(
        abs(a-b) <= 22 for p, q in zip(boxes, other) for a, b in zip(p, q)
    )


def variants(layouts):
    # Координаты в тысячных для компактной передачи. Не округляем исходную
    # схему при дальнейшем применении выбранных локальных правок.
    candidates = []
    for panels in layouts + [[dict(x=0, y=0, w=1, h=1)]]:
        boxes = coordinates(panels)
        if not any(similar(boxes, other) for other in candidates):
            candidates.append(boxes)
    # Порядок зависит только от геометрии этой страницы, не от очереди запросов.
    shuffled = candidates.copy()
    random.Random(json.dumps(candidates)).shuffle(shuffled)
    choices = dict(zip("ABCDE", shuffled))
    base = next(k for k, boxes in choices.items() if boxes is candidates[0])
    return choices, base


def rot(rect, axis):
    a, b, c, d = rect
    return (b, a, d, c) if axis else rect


def evidence(image, axis, rect):
    """Ищем светлый промежуток с тёмными краями или тёмную разделительную линию."""
    z = image.T if axis else image
    height, width = z.shape
    a, b, c, d = rot(rect, axis)
    left, right = round(a*width), round(c*width)
    rows = np.linspace(round(b*height), round(d*height)-1, 128).astype(int)
    lines = z[rows, left:right].astype(np.int16)
    n = lines.shape[1]
    scores = np.zeros(n)
    for step in (2, 4, 7, 10, 14, 18):
        if step*2+2 >= n:
            break
        mid = lines[:, step+1:n-step-1]
        l = lines[:, 1:n-2*step-1]
        r = lines[:, 2*step+1:-1]
        # При сглаживании тонкий край может сдвинуться на пиксель.
        lo = np.minimum(l, np.minimum(lines[:, :n-2*step-2], lines[:, 2:n-2*step]))
        ro = np.minimum(r, np.minimum(lines[:, 2*step:-2], lines[:, 2*step+2:]))
        white = np.minimum(*[((mid >= 210) & (mid-v >= 27)).mean(0) for v in (lo, ro)])
        dark = np.minimum(*[((mid <= 65) & (v-mid >= 32)).mean(0) for v in (l, r)])
        band = scores[step+1:n-step-1]
        np.maximum(band, np.maximum(white, dark), out=band)
    return left, width, scores


def support(rect, axis, alternate):
    # На другом масштабе нужна пара соседей хотя бы на половине отрезка.
    a, b, c, d = rot(rect, axis)
    result = []
    for first, second in itertools.permutations(alternate, 2):
        x, y, r, t = rot(first, axis)
        u, v, j, k = rot(second, axis)
        if abs(r-u) <= .022 and min(t, k, d)-max(y, v, b) >= .5*(d-b) and x < c and j > a:
            result.append((r+u)/2)
    return result


def splits(image, rect, axis, alternatives):
    a, b, c, d = rot(rect, axis)
    margin = max(.087 if not axis else .073, (c-a)*.16)
    if c-a <= 2*margin:
        return
    left, width, scores = evidence(image, axis, rect)
    start, end = round((a+margin)*width)-left, round((c-margin)*width)-left
    if end <= start:
        return
    peak = start + np.argmax(scores[start:end])
    loc = (left+peak)/width if scores[peak] > .12 else (a+c)/2
    supports = [support(rect, axis, other) for other in alternatives]
    candidates = [loc] + [v for group in supports for v in group if a+margin <= v <= c-margin]
    for at in candidates:
        votes = sum(any(abs(t-at) < .02 for t in group) for group in supports)
        idx = round(at*width)-left
        signal = scores[max(0, idx-5):idx+6].max()
        rank = signal + .20*votes - .51
        if rank >= 0:
            yield rank, at, [rot((a,b,at,d),axis), rot((at,b,c,d),axis)]


def merge(image, pair, axis, alternatives):
    (a,b,c,d), (e,f,g,h) = sorted(rot(r,axis) for r in pair)
    if abs(c-e) > .023 or max(abs(b-f), abs(d-h)) > .022:
        return
    whole = rot((a, min(b,f), g, max(d,h)), axis)
    at = (c+e)*.5
    left, width, scores = evidence(image, axis, whole)
    idx = round(at*width)-left
    signal = scores[max(0, idx-7):idx+8].max()
    # Голос за объединение требует кадра, заходящего по обе стороны стыка.
    votes = 0
    for other in alternatives:
        for q in other:
            x, y, r, t = rot(q, axis)
            if x < a+.4*(c-a) and r > g-.4*(g-e) and min(d,t)-max(y,b) > .63*(d-b):
                votes += 1
                break
    rank = .36 + .20*votes - signal
    if rank >= 0 and (votes or signal <= .31):
        yield rank, at, [whole]


def propose(image, panels, alternatives, *, allow_splits=True):
    opts = []
    rects = {i: decode(p) for i, p in enumerate(panels) if "polygon" not in p}

    def add(kind, axis, indices, proposals):
        for rank, at, boxes in proposals:
            bounds = rects[indices[0]] if kind == "split" else boxes[0]
            _, top, _, bottom = rot(bounds, axis)
            seam = [round(1000*v) for v in rot((at,top,at,bottom),axis)]
            opts.append(dict(kind=kind, axis="xy"[axis], remove=indices, seam=seam,
                             insert=[encode(r) for r in boxes], rank=round(float(rank), 4)))

    if allow_splits:
        for i, rect in rects.items():
            for axis in (0, 1):
                add("split", axis, [i], splits(image, rect, axis, alternatives))
    for i, j in itertools.combinations(rects, 2):
        for axis in (0, 1):
            add("merge", axis, [i,j], merge(image, (rects[i], rects[j]), axis, alternatives))

    out, used = [], set()
    for p in sorted(opts, key=lambda x: -x["rank"]):
        if not used.intersection(p["remove"]):
            used.update(p["remove"])
            p["name"] = "ABC"[len(out)]
            out.append(p)
            if len(out) == 3:
                break
    return out


def jpeg(image, quality, **kwargs):
    output = io.BytesIO()
    image.info.clear()
    image.save(output, "JPEG", quality=quality, **kwargs)
    return base64.b64encode(output.getvalue()).decode("ascii")


def crop(page, proposal):
    axis = proposal["axis"] == "y"
    def orient(pair):
        return pair[::-1] if axis else pair
    w, h = orient(page.size)
    at, t, _, b = rot(proposal["seam"], axis)
    top, bottom = max(0, round(t*h/1000)), min(h, round(b*h/1000))
    span = bottom-top
    center = round(at*w/1000)
    width = min(w, round(span*.91))
    left = max(0, min(w-width, center-width//2))
    scale = min(724/span, 734/width)
    nw, nh = round(width*scale), round(span*scale)
    region = page.crop(rot((left,top,left+width,bottom),axis))
    image = region.resize(orient((nw,nh)), Image.Resampling.LANCZOS)
    xsize, ysize = max(300,nw), max(264,nh)
    out = Image.new("RGB", orient((xsize,ysize+44)), "#111824")
    dx, dy = (xsize-nw)//2, 22+(ysize-nh)//2
    out.paste(image, orient((dx,dy)))
    # Метки за краями фрагмента не закрывают проверяемую границу.
    u = dx + round((center-left)*scale)
    draw = ImageDraw.Draw(out)
    for y, sign in ((dy,1), (dy+nh,-1)):
        pts = [(u,y-sign), (u-14,y-20*sign), (u+14,y-20*sign)]
        draw.polygon([orient(p) for p in pts], fill="#00f6ff")
    return jpeg(out, 92, subsampling=0)


def prepare(page, detailed):
    results = detect(page, detailed)
    layouts = [result["panels"] for result in results]
    compatible = not detailed and len(results) == 3 and all(
        result.get("compatibleWithLayout1") is True for result in results
    )
    if detailed:
        # При равном числе совпадений оставляем более точный растр первым.
        measured = [coordinates(group) for group in layouts]
        layouts.sort(key=lambda group: sum(similar(coordinates(group), other)
                                           for other in measured), reverse=True)
    choices, base = variants(layouts)
    gray = page.convert("L")
    size = 1536 if detailed else 1152
    gray.thumbnail((size, size), Image.Resampling.BILINEAR)
    image = np.array(gray)
    measured = [coordinates(group) for group in layouts]
    # На узком кадре край подписи может пересечь большую часть его ширины.
    # Сохраняем границы ряда или сетки, подтверждённые на каждом масштабе.
    agreed = (len(results) == (4 if detailed else 3)
              and all(result.get("compatibleWithLayout1") is False for result in results)
              and all(similar(boxes, choices[base]) for boxes in measured))

    def option(choice):
        # Искусственная схема целой страницы не засчитывается как голос.
        boxes = choices[choice]
        raw = layouts[measured.index(boxes)] if boxes in measured else [dict(x=0, y=0, w=1, h=1)]
        alternatives = [[tuple(n/1000 for n in box) for box in other]
                        for name, other in choices.items() if name != choice and other in measured]
        proposals = propose(image, raw, alternatives, allow_splits=not (agreed and choice == base))
        for p in proposals:
            p["jpeg"] = crop(page, p)
        return dict(raw=raw, proposals=proposals)

    result = option(base)
    if detailed:
        # У каждого варианта свои индексы кадров и спорные границы.
        result["alternates"] = {name: option(name) for name in choices if name != base}
    size = 1536 if detailed else 960
    page.thumbnail((size, size), Image.Resampling.LANCZOS)
    return dict(**result, choices=choices, base=base, compatibleWithLayout1=compatible,
                jpeg=jpeg(page.convert("RGB"), 87))


if __name__ == "__main__":
    with Image.open(io.BytesIO(sys.stdin.buffer.read())) as page:
        if page.width*page.height > 32_000_000 or min(page.size) < 48:
            raise ValueError("Invalid image dimensions")
        print(json.dumps(prepare(page, "--detailed" in sys.argv), allow_nan=False))
