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


def similar(panels, other):
    def points(panel):
        return (*decode(panel), *itertools.chain.from_iterable(panel.get("polygon", [])))

    return len(panels) == len(other) and all(
        len(points(p)) == len(points(q)) and all(abs(a-b) <= .022
                                                 for a, b in zip(points(p), points(q)))
        for p, q in zip(panels, other)
    )


def variants(layouts):
    # Координаты в тысячных для компактной передачи. Не округляем исходную
    # схему при дальнейшем применении выбранных локальных правок.
    candidates = []
    for panels in layouts + [[dict(x=0, y=0, w=1, h=1)]]:
        if not any(similar(panels, other) for other in candidates):
            candidates.append(panels)
    # Порядок зависит только от геометрии этой страницы, не от очереди запросов.
    shuffled = candidates.copy()
    random.Random(json.dumps(candidates)).shuffle(shuffled)
    options = dict(zip("ABCDE", shuffled))
    base = next(k for k, panels in options.items() if panels is candidates[0])
    return options, base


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


def ridges(image, rect, axis):
    """Центры узких просветов и линий с контрастом по обеим сторонам."""
    z = image.T if axis else image
    height, width = z.shape
    a, b, c, d = rot(rect, axis)
    start, stop = round(a*width), round(c*width)
    top, bottom = round(b*height), round(d*height)
    if stop-start < 12 or bottom-top < 12:
        return
    rows = np.linspace(top, bottom-1, min(96, bottom-top)).round().astype(int)
    strip = z[rows, start:stop].astype(np.int16)
    for intensity in (strip, 255-strip):
        # Голоса от светлых и тёмных полос считаем независимо.
        edges = np.diff(np.pad((intensity >= 198).astype(np.int8), ((0, 0), (1, 1))))
        row, left = np.nonzero(edges == 1)
        _, right = np.nonzero(edges == -1)
        valid = (left > 0) & (right < strip.shape[1]) & (right-left <= max(4, width*.045))
        row, left, right = row[valid], left[valid], right[valid]
        mid = intensity[row, (left+right-1)//2]
        before = np.minimum.reduce([intensity[row, np.maximum(0, left-i)] for i in (1, 2, 4)])
        after = np.minimum.reduce([intensity[row, np.minimum(strip.shape[1]-1, right+i)]
                                   for i in (0, 1, 3)])
        hits = (mid-np.maximum(before, after) >= 30)
        # На штриховке случайное совпадение с любой прямой весьма вероятно.
        # Сначала исключаем самые узкие штрихи, сохраняя широкие просветы.
        cap = len(rows)*min(20, max(2, (stop-start)/(8*max(1.5, width*.0018))))
        for minimum in (2, 3, 5, 8):
            if hits.sum() <= cap:
                break
            hits &= right-left >= minimum
        if hits.sum() > cap:
            continue
        if hits.sum() < len(rows)*.15:
            continue
        centers = start + (left[hits]+right[hits])/2
        yield width, rows, row[hits], centers


def clip_seam(polygon, axis, start, end, top, bottom):
    """Отсекаем прямую гранями выпуклого кадра, включая наклонную перекладину Т."""
    crossings = []
    def position(t):
        return start + (end-start)*(t-top)/(bottom-top)

    for p, q in zip(polygon, polygon[1:]+polygon[:1]):
        x, y, u, v = rot((*p, *q), axis)
        a, b = x-position(y), u-position(v)
        if a*b <= 0 and a != b:
            crossings.append(y+(v-y)*a/(a-b))
    if len(crossings) >= 2:
        first, last = min(crossings), max(crossings)
        if last-first >= .25*(bottom-top):
            return position(first), first, position(last), last


def splits(image, rect, axis, alternatives, polygon=None):
    a, b, c, d = rot(rect, axis)
    margin = max(.064 if not axis else .052, (c-a)*.10)
    if c-a <= 2*margin:
        return
    supports = [support(rect, axis, other) for other in alternatives]
    for width, rows, indices, centers in ridges(image, rect, axis):
        # Голосуем за прямую через середины полос. Затем уточняем её
        # по пикселям исходного фрагмента, независимо от других масштабов.
        n = len(rows)
        u = (rows[indices] - rows[0] + .5)/(rows[-1]-rows[0]+1) - .5
        tol = max(1.5, width*.0018)
        limit = min((c-a)*width*.65, (rows[-1]-rows[0])*.65)
        steps = max(1, round(limit/(2*tol)))
        slopes = np.linspace(-limit, limit, 2*steps+1)
        stride = int((width+2*limit)/(2*tol))+2
        bins = np.rint((centers+limit-slopes[:,None]*u)/(2*tol)).astype(int)
        bins += np.arange(len(slopes))[:,None]*stride
        counts = np.bincount(bins.ravel())
        peaks = np.flatnonzero(counts >= .18*n)
        if len(peaks) > 64:
            peaks = peaks[np.argpartition(counts[peaks], -64)[-64:]]
        found = []
        for index in peaks[np.argsort(-counts[peaks])]:
            slope, offset = divmod(index, stride)
            mid, rise = offset*2*tol-limit, slopes[slope]
            if any(abs(x-mid) < 3*tol and abs(y-rise) < 4*tol for x, y in found):
                continue
            near = abs(centers-mid-rise*u) <= 2*tol
            if np.ptp(u[near]) < (.25 if polygon else .6):
                continue
            t, v = u[near], centers[near]
            centered = t-t.mean()
            rise = (centered @ v)/(centered @ centered)
            mid = v.mean()-rise*t.mean()
            if abs(rise) < tol:
                rise = 0
            found.append((mid, rise))
            x, y = float((mid-rise*.5)/width), float((mid+rise*.5)/width)
            if min(x,y) < a+margin or max(x,y) > c-margin:
                continue
            hits = np.zeros(n, dtype=bool)
            hits[indices[abs(centers-mid-rise*u) <= tol]] = True
            if polygon:
                segment = clip_seam(polygon, axis, x, y, b, d)
                if not segment:
                    continue
                _, first, _, last = segment
                hits = hits[round(n*(first-b)/(d-b)):round(n*(last-b)/(d-b))]
            # Стойку Т нельзя продолжать в соседний кадр. После разреза
            # вдоль перекладины проверим стойку в уменьшенной области.
            edge = max(1, len(hits)//8)
            if min(hits[:edge].mean(), hits[-edge:].mean()) < .25:
                continue
            votes = sum(any(abs(t-(x+y)/2) < .02 for t in group) for group in supports)
            rank = hits.mean() + .20*votes - .51
            if rank >= 0 and hits.mean() >= .33:
                if polygon:
                    yield rank, segment, []
                elif rise:
                    yield rank, (x, y), []
                else:
                    yield rank, x, [rot((a,b,x,d),axis), rot((x,b,c,d),axis)]


def merge(image, pair, axis, alternatives):
    (a,b,c,d), (e,f,g,h) = sorted(rot(r,axis) for r in pair)
    if abs(c-e) > .023 or max(abs(b-f), abs(d-h)) > .022:
        return
    whole = rot((a, min(b,f), g, max(d,h)), axis)
    at = (c+e)*.5
    pad = 30/image.shape[0 if axis else 1]
    strip = rot((max(a, at-pad), min(b,f), min(g, at+pad), max(d,h)), axis)
    left, width, scores = evidence(image, axis, strip)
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


def polygon_merge(image, panels, i, j):
    """Только соседи, у которых совпадают оба конца общей стороны."""
    p, q = outline(panels[i]), outline(panels[j])
    for m, n in itertools.product(range(len(p)), range(len(q))):
        if p[m-1] != q[n] or p[m] != q[n-1]:
            continue
        path = p[m:]+p[:m]+(q[n:]+q[:n])[1:-1]
        xs, ys = zip(*path)
        bounds = min(xs), min(ys), max(xs), max(ys)
        axis = int(abs(p[m][0]-p[m-1][0]) > abs(p[m][1]-p[m-1][1]))
        start, end = sorted([p[m-1], p[m]], key=lambda pt: pt[1-axis])
        a, b, c, d = rot((*start, *end), axis)
        # Внешний край кадра не может быть внутренним швом.
        if d-b < .05 or min(a, c) < .02 or max(a, c) > .98:
            continue
        strip = rot((0,b,1,d), axis)
        signal = 0
        for width, rows, indices, centers in ridges(image, strip, axis):
            t = (rows[indices]-rows[0]+.5)/(rows[-1]-rows[0]+1)
            near = abs(centers-(a+t*(c-a))*width) < max(3, width*.006)
            signal = max(signal, len(np.unique(indices[near]))/len(rows))
        if signal < .45:
            yield dict(kind="merge", axis="xy"[axis], remove=[i,j],
                       seam=[round(1000*v) for v in (*start, *end)],
                       insert=[dict(**encode(bounds), polygon=path)], rank=round(.45-signal, 4))
        return


def same_boundary(one, other):
    return max(abs(a-b) for a, b in zip(one, other)) <= 15


def propose(image, panels, alternatives, *, allow_splits=True, focus=None, excluded=()):
    opts = []
    rects = [decode(p) for p in panels]
    active = set(range(len(panels)) if focus is None else focus)

    def add(kind, axis, indices, proposals):
        for rank, at, boxes in proposals:
            bounds = rects[indices[0]] if kind == "split" else boxes[0]
            _, top, _, bottom = rot(bounds, axis)
            if isinstance(at, tuple) and len(at) == 4:
                segment = at
            else:
                start, end = at if isinstance(at, tuple) else (at, at)
                segment = (start, top, end, bottom)
            seam = [round(1000*v) for v in rot(segment, axis)]
            horizontal = abs(seam[2]-seam[0]) > abs(seam[3]-seam[1])
            if seam[2 if horizontal else 3] < seam[0 if horizontal else 1]:
                seam = seam[2:]+seam[:2]
            opts.append(dict(kind=kind, axis="y" if horizontal else "x", remove=indices, seam=seam,
                             insert=[encode(r) for r in boxes], rank=round(float(rank), 4)))

    if allow_splits:
        for i, rect in enumerate(rects):
            if i in active:
                for axis in (0, 1):
                    shape = {"polygon": panels[i]["polygon"]} if "polygon" in panels[i] else {}
                    add("split", axis, [i], splits(image, rect, axis, alternatives, **shape))
    for i, j in itertools.combinations(range(len(panels)), 2):
        if not active.intersection((i, j)):
            continue
        if "polygon" in panels[i] or "polygon" in panels[j]:
            opts.extend(polygon_merge(image, panels, i, j))
            continue
        for axis in (0, 1):
            add("merge", axis, [i,j], merge(image, (rects[i], rects[j]), axis, alternatives))

    out = []
    seen = list(excluded)
    for p in sorted(opts, key=lambda x: -x["rank"]):
        if any(same_boundary(p["seam"], seam) for seam in seen):
            continue
        seen.append(p["seam"])
        p["name"] = "ABC"[len(out)]
        out.append(p)
        if len(out) == 3:
            break
    return out


def outline(panel):
    a, b, c, d = decode(panel)
    return panel.get("polygon") or [[a,b], [c,b], [c,d], [a,d]]


def overlay(page, panels):
    """Отдельная копия без заливки, чтобы оставались видны тонкие границы."""
    scale = min(1, 768/max(page.size))
    size = tuple(max(1, round(scale*x)) for x in page.size)
    image = page.resize(size, Image.Resampling.LANCZOS, reducing_gap=2).convert("RGB")
    draw = ImageDraw.Draw(image)
    w, h = image.size
    for number, p in enumerate(panels, 1):
        path = [(round(x*(w-1)), round(y*(h-1))) for x, y in outline(p)]
        draw.line(path + path[:1], fill="#09242c", width=3)
        draw.line(path + path[:1], fill="#00ffff", width=1)
        # Подпись сдвинута от вершины к центру внутрь многоугольника.
        x, y = min(path, key=lambda pt: pt[0]+pt[1])
        x = max(0, min(w-24, x+3))
        y = max(0, min(h-20, y+3))
        draw.rectangle((x, y, x+20, y+17), fill="#09242c")
        draw.text((x+10, y+9), str(number), anchor="mm", fill="white", font_size=14)
    return jpeg(image, 86, bounded=True)


def jpeg(image, quality, *, bounded=False, viewport=None, **kwargs):
    # У Jev обе стороны должны быть не меньше 280 пикселей. Сохраняем
    # пропорции, а для Box запоминаем положение оригинала на подложке.
    if min(image.size) < 280:
        scale = min(280/min(image.size), (768 if bounded else 1536)/max(image.size))
        if scale > 1:
            image = image.resize(tuple(round(scale*n) for n in image.size), Image.Resampling.LANCZOS)
        if min(image.size) < 280:
            w, h = image.size
            canvas = Image.new("RGB", (max(w, 280), max(h, 280)), "#111824")
            x, y = (canvas.width-w)//2, (canvas.height-h)//2
            canvas.paste(image, (x, y))
            if viewport is not None:
                viewport.update(x=x/canvas.width, y=y/canvas.height,
                                w=w/canvas.width, h=h/canvas.height)
            image = canvas
    output = io.BytesIO()
    image.info.clear()
    image.save(output, "JPEG", quality=quality, **kwargs)
    if bounded and output.tell() > 280000:
        image.thumbnail((512, 512), Image.Resampling.LANCZOS)
        return jpeg(image, 82)
    return base64.b64encode(output.getvalue()).decode("ascii")


def crop(page, proposal):
    axis = proposal["axis"] == "y"
    def orient(pair):
        return pair[::-1] if axis else pair
    w, h = orient(page.size)
    at, t, end, b = rot(proposal["seam"], axis)
    top, bottom = max(0, round(t*h/1000)), min(h, round(b*h/1000))
    span = bottom-top
    center = round((at+end)*w/2000)
    width = min(w, max(1, round(span*.91), round(abs(end-at)*w/1000)+32))
    left = max(0, min(w-width, center-width//2))
    scale = min(724/span, 734/width)
    nw, nh = max(1, round(width*scale)), max(1, round(span*scale))
    region = page.crop(rot((left,top,left+width,bottom),axis))
    image = region.resize(orient((nw,nh)), Image.Resampling.LANCZOS)
    xsize, ysize = max(300,nw), max(264,nh)
    out = Image.new("RGB", orient((xsize,ysize+44)), "#111824")
    dx, dy = (xsize-nw)//2, 22+(ysize-nh)//2
    out.paste(image, orient((dx,dy)))
    # Метки за краями фрагмента не закрывают проверяемую границу.
    draw = ImageDraw.Draw(out)
    for y, sign, x in ((dy,1,at), (dy+nh,-1,end)):
        u = dx + round((x*w/1000-left)*scale)
        pts = [(u,y-sign), (u-14,y-20*sign), (u+14,y-20*sign)]
        draw.polygon([orient(p) for p in pts], fill="#00f6ff")
    return jpeg(out, 92, bounded=True, subsampling=0)


def inset_edge(image, guess, span, start, end):
    """Ищем ближайший устойчивый перепад, ограниченный углами вставки."""
    height, width = image.shape
    target = round(guess*width)
    radius = max(3, round(min(span*.09, .024)*width))
    xs = np.arange(max(1, target-radius), min(width, target+radius+1))
    top, bottom = round(start*height), round(end*height)
    skip = max(1, round((bottom-top)*.09))
    if not len(xs) or bottom-top < 12:
        return
    rows = np.linspace(top+skip, bottom-skip, 64).round().astype(int)
    outer = np.r_[max(0, top-3*skip):top-skip, bottom+skip:min(height, bottom+3*skip)]
    samples = image[np.r_[rows, outer]].astype(np.int16)
    best = None
    for step in (1, 2, 4):
        before = samples[:, np.maximum(0, xs-step)]
        after = samples[:, np.minimum(width-1, xs+step-1)]
        for contrast in (before-after, after-before):
            hits = contrast >= 42
            coverage = hits[:64].mean(0)
            valid = (coverage >= .74) & hits[:16].any(0) & hits[48:64].any(0)
            if len(outer) >= skip:
                valid &= hits[64:].mean(0) <= .55
            for k in np.flatnonzero(valid):
                rank = coverage[k] - .12*abs(xs[k]-target)/radius - step*.01
                if best is None or rank > best[0]:
                    best = (rank, int(xs[k])/width)
    if best:
        return best[1]


def verify_inset(image, panels, box):
    if not isinstance(box, dict) or not all(type(box.get(k)) in (int, float)
                                           and 0 <= box[k] <= 1 for k in ("x", "y", "w", "h")):
        return
    a, b, c, d = decode(box)
    if min(c-a, d-b) < .05 or c > 1 or d > 1 or (c-a)*(d-b) > .55:
        return
    sides = [inset_edge(image, x, c-a, b, d) for x in (a,c)]
    sides += [inset_edge(image.T, y, d-b, a, c) for y in (b,d)]
    if None in sides:
        return
    a, c, b, d = sides
    if min(c-a, d-b) < .05:
        return
    area = (c-a)*(d-b)
    for panel in panels:
        x, y, r, t = decode(panel)
        overlap = max(0, min(c,r)-max(a,x))*max(0, min(d,t)-max(b,y))
        if overlap > .75*max(area, (r-x)*(t-y)):
            return
    return encode((a,b,c,d))


def refine(page, settings):
    raw = settings["raw"]
    gray = page.convert("L")
    gray.thumbnail((2048, 2048), Image.Resampling.BILINEAR)
    image = np.array(gray)
    proposals = propose(image, raw, [], focus=settings.get("focus"),
                        excluded=settings.get("excluded", []))
    for p in proposals:
        p["jpeg"] = crop(page, p)
    result = dict(raw=raw, proposals=proposals, overlay=overlay(page, raw))
    inset = verify_inset(image, raw, settings.get("box"))
    if inset:
        result["inset"] = inset
    return result


def prepare(page, detailed):
    results = detect(page, detailed)
    layouts = [result["panels"] for result in results]
    compatible = not detailed and len(results) == 3 and all(
        result.get("compatibleWithLayout1") is True for result in results
    )
    if detailed:
        # При равном числе совпадений оставляем более точный растр первым.
        layouts.sort(key=lambda group, others=layouts.copy(): sum(
            similar(group, other) for other in others), reverse=True)
    options, base = variants(layouts)
    choices = {name: coordinates(raw) for name, raw in options.items()}
    gray = page.convert("L")
    size = 1536 if detailed else 1152
    gray.thumbnail((size, size), Image.Resampling.BILINEAR)
    image = np.array(gray)
    # На узком кадре край подписи может пересечь большую часть его ширины.
    # Сохраняем границы ряда или сетки, подтверждённые на каждом масштабе.
    agreed = (len(results) == (4 if detailed else 3)
              and all(result.get("compatibleWithLayout1") is False for result in results)
              and all(similar(raw, options[base]) for raw in layouts))

    def option(choice):
        # Искусственная схема целой страницы не засчитывается как голос.
        raw = options[choice]
        alternatives = [[decode(p) for p in other] for name, other in options.items()
                        if name != choice and other in layouts]
        proposals = propose(image, raw, alternatives, allow_splits=not (agreed and choice == base))
        for p in proposals:
            p["jpeg"] = crop(page, p)
        return dict(raw=raw, proposals=proposals, overlay=overlay(page, raw))

    result = option(base)
    # У каждого варианта свои индексы кадров и спорные границы.
    result["alternates"] = {name: option(name) for name in choices if name != base}
    size = 1536 if detailed else 960
    page.thumbnail((size, size), Image.Resampling.LANCZOS)
    viewport = dict(x=0, y=0, w=1, h=1)
    return dict(**result, choices=choices, base=base, compatibleWithLayout1=compatible,
                jpeg=jpeg(page.convert("RGB"), 87, viewport=viewport), viewport=viewport)


if __name__ == "__main__":
    settings = None
    if "--refine" in sys.argv:
        size, = struct.unpack("<I", sys.stdin.buffer.read(4))
        if not 0 < size <= 1024*1024:
            raise ValueError("Invalid refinement settings")
        settings = json.loads(sys.stdin.buffer.read(size))
    with Image.open(io.BytesIO(sys.stdin.buffer.read())) as page:
        if page.width*page.height > 32_000_000 or min(page.size) < 48:
            raise ValueError("Invalid image dimensions")
        result = prepare(page, "--detailed" in sys.argv) if settings is None else refine(page, settings)
        print(json.dumps(result, allow_nan=False))
