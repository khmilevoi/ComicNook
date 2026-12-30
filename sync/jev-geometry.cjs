'use strict';

const eps = 1e-9;
const unit = (n) => Number.isFinite(n) && n >= 0 && n <= 1;
const cross = ([x, y], [r, b], [u, v]) => (r - x) * (v - y) - (b - y) * (u - x);
const next = (points, i) => points[(i + 1) % points.length];
const area = (points) =>
  points.reduce((sum, p, i) => sum + cross([0, 0], p, next(points, i)), 0) / 2;

function vertices({ x, y, w, h, polygon }) {
  if (polygon) return area(polygon) < 0 ? polygon.toReversed() : polygon;
  const r = Math.min(1, x + w),
    b = Math.min(1, y + h);
  return [
    [x, y],
    [r, y],
    [r, b],
    [x, b],
  ];
}

function frame(box) {
  if (!box) return false;
  const { x, y, w, h, polygon } = box;
  if (![x, y, w, h].every(unit) || x + w > 1 + eps || y + h > 1 + eps || w < 0.035 || h < 0.035)
    return false;
  if (
    polygon !== undefined &&
    (!Array.isArray(polygon) ||
      polygon.length < 3 ||
      polygon.length > 64 ||
      !polygon.every(
        (p) =>
          Array.isArray(p) &&
          p.length === 2 &&
          p.every(unit) &&
          p[0] >= x - eps &&
          p[0] <= x + w + eps &&
          p[1] >= y - eps &&
          p[1] <= y + h + eps,
      ))
  )
    return false;
  const points = vertices(box);
  // Детектор даёт выпуклые контуры. Порядок обхода не важен.
  return (
    area(points) >= Math.max(0.003, w * h * 0.25) &&
    points.every((p, i) =>
      points.every(
        (q, j) =>
          (i === j || p[0] !== q[0] || p[1] !== q[1]) && cross(p, next(points, i), q) >= -eps,
      ),
    )
  );
}

// Отсечение полуплоскостью сохраняет наклонные стороны исходного кадра.
function clip(points, a, b) {
  const result = [];
  for (const [i, p] of points.entries()) {
    const q = next(points, i);
    const u = cross(a, b, p),
      v = cross(a, b, q);
    if (u >= -eps) result.push(p);
    if ((u < -eps && v > eps) || (u > eps && v < -eps)) {
      result.push(p.map((n, k) => n + (q[k] - n) * (u / (u - v))));
    }
  }
  return result;
}

function overlap(points, other) {
  for (const [i, p] of other.entries()) points = clip(points, p, next(other, i));
  return area(points);
}

function valid(panels) {
  if (!Array.isArray(panels) || !panels.length || panels.length > 20 || !panels.every(frame))
    return false;
  const shapes = panels
    .map((box) => {
      const points = vertices(box);
      return { box, points, size: area(points) };
    })
    .sort((a, b) => a.size - b.size);
  return shapes.every(({ box, points, size }, i) => {
    let covered = 0,
      parents = 0;
    for (const other of shapes.slice(i + 1)) {
      const { x, y, w, h } = other.box;
      const dx = Math.min(box.x + box.w, x + w) - Math.max(box.x, x);
      const dy = Math.min(box.y + box.h, y + h) - Math.max(box.y, y);
      if (dx <= eps || dy <= eps) continue;
      const common = overlap(points, other.points);
      if (common <= eps) continue;
      // Растровый детектор оставляет обе вершины наклонной границы
      // в прямоугольниках смежных кадров. Это допустимо только вдоль
      // всей стороны меньшего соседа и без явных полигонов.
      if (!box.polygon && !other.box.polygon) {
        const mw = Math.min(w, box.w),
          mh = Math.min(h, box.h);
        if (
          (dx >= mw - eps && dy <= Math.min(0.07, 0.14 * mh)) ||
          (dy >= mh - eps && dx <= Math.min(0.07, 0.14 * mw))
        )
          continue;
      }
      if (size > 0.55 * other.size) return false;
      if (common >= size - eps && (dx >= w - eps || dy >= h - eps)) return false;
      covered += common;
      parents++;
    }
    // Вставка лежит внутри одного кадра или закрывает стык соседних.
    return !parents || (parents <= 2 && Math.abs(covered - size) <= eps);
  });
}

function insertInset(raw, box) {
  if (!frame(box) || !valid(raw)) return null;
  const points = vertices(box),
    size = area(points);
  let first = -1,
    covered = 0;
  for (const [i, p] of raw.entries()) {
    const parent = vertices(p);
    const common = overlap(points, parent);
    if (common <= eps) continue;
    if (size > 0.55 * area(parent)) return null;
    covered += common;
    if (first < 0) first = i;
  }
  if (first < 0 || Math.abs(covered - size) > eps) return null;
  const result = raw.toSpliced(first + 1, 0, box);
  return valid(result) ? result : null;
}

function bounds(points) {
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

// Внешняя рамка может включать выступающие над контуром облачка.
function framing(part, points, polygon) {
  const box = bounds(polygon);
  if (!part.polygon) return box;
  const outer = bounds(points);
  const x = box.x <= outer.x + eps ? part.x : box.x;
  const y = box.y <= outer.y + eps ? part.y : box.y;
  const r = box.x + box.w >= outer.x + outer.w - eps ? part.x + part.w : box.x + box.w;
  const b = box.y + box.h >= outer.y + outer.h - eps ? part.y + part.h : box.y + box.h;
  return { x, y, w: r - x, h: b - y };
}

function axisOf([x, y, r, b]) {
  return Math.abs(b - y) > Math.abs(r - x) ? 'x' : 'y';
}

function crosses(first, second) {
  if (axisOf(first) !== axisOf(second)) return false;
  const a = first.slice(0, 2),
    b = first.slice(2),
    c = second.slice(0, 2),
    d = second.slice(2);
  return cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;
}

function split(parts, { axis, seam, insert }, cuts) {
  if (seam === undefined) {
    // Старые предложения описывали две части без явной линии.
    if (parts.length !== 1 || !Array.isArray(insert) || insert.length !== 2 || !valid(insert))
      return;
    const [a, b] = insert.map(vertices),
      parent = vertices(parts[0]);
    if (
      overlap(a, b) > eps ||
      Math.abs(area(a) + area(b) - area(parent)) > eps ||
      overlap(a, parent) + overlap(b, parent) < area(parent) - eps
    )
      return;
    return insert;
  }
  if (
    !Array.isArray(seam) ||
    seam.length !== 4 ||
    !seam.every((n) => Number.isFinite(n) && unit(n / 1000)) ||
    (axis && axis !== axisOf(seam)) ||
    cuts.some((other) => crosses(other, seam))
  )
    return;
  const [x, y, r, b] = seam.map((n) => n / 1000);
  const vertical = axisOf(seam) === 'x';
  const along = vertical ? 1 : 0;
  let a = [x, y],
    z = [r, b];
  if (a[along] > z[along]) [a, z] = [z, a];
  if (z[along] - a[along] < 0.035) return;
  const out = [],
    lower = [];
  for (const part of parts) {
    const points = vertices(part);
    const left = clip(points, a, z),
      right = clip(points, z, a);
    if (area(left) <= eps || area(right) <= eps) {
      out.push(...lower.splice(0), part);
      continue;
    }
    // Короткое плечо Т-стыка не продолжаем сквозь соседний кадр.
    const ends = left.filter((p) => Math.abs(cross(a, z, p)) <= eps).map((p) => p[along]);
    const lo = Math.min(...ends),
      hi = Math.max(...ends);
    if (hi <= a[along] + 0.001 || lo >= z[along] - 0.001) {
      out.push(...lower.splice(0), part);
      continue;
    }
    if (lo < a[along] - 0.015 || hi > z[along] + 0.015) return;
    for (const polygon of vertical ? [left, right] : [right, left]) {
      const box = framing(part, points, polygon);
      if (part.polygon || (x !== r && y !== b)) box.polygon = polygon;
      // Сквозная горизонталь поверх уже принятых вертикалей
      // даёт два ряда независимо от ранга исходных предложений.
      if (!vertical && polygon === left) lower.push(box);
      else out.push(box);
    }
  }
  out.push(...lower);
  if (out.length > parts.length) return out;
}

function merge(a, b, insert) {
  // Не заменяем наклонную границу описанным прямоугольником.
  if (a.polygon || b.polygon) {
    if (!Array.isArray(insert) || insert.length !== 1 || !frame(insert[0]) || !insert[0].polygon)
      return;
    const first = vertices(a),
      second = vertices(b),
      whole = vertices(insert[0]);
    if (
      Math.abs(area(first) + area(second) - area(whole)) > eps ||
      overlap(first, second) > eps ||
      overlap(first, whole) < area(first) - eps ||
      overlap(second, whole) < area(second) - eps
    )
      return;
    const box = bounds([
      ...vertices({ ...a, polygon: undefined }),
      ...vertices({ ...b, polygon: undefined }),
    ]);
    return [{ ...box, polygon: insert[0].polygon }];
  }
  const near = (x, y) => Math.abs(x - y) <= 0.023 + eps;
  function adjacent(u, v) {
    return (
      (near(u.x + u.w, v.x) && near(u.y, v.y) && near(u.y + u.h, v.y + v.h)) ||
      (near(u.y + u.h, v.y) && near(u.x, v.x) && near(u.x + u.w, v.x + v.w))
    );
  }
  if (!adjacent(a, b) && !adjacent(b, a)) return;
  const whole = bounds([...vertices(a), ...vertices(b)]);
  if (
    insert &&
    (insert.length !== 1 ||
      !frame(insert[0]) ||
      insert[0].polygon ||
      Object.keys(whole).some((k) => Math.abs(whole[k] - insert[0][k]) > eps))
  )
    return;
  return [whole];
}

function edit(raw, proposals) {
  const applied = [],
    conflicts = [];
  const parts = raw.map((box) => [box]);
  const cuts = raw.map(() => []);
  // Индексы всегда относятся к исходному варианту. После объединения
  // повторно резать можно только в следующем проходе с новым изображением.
  const merged = new Set();
  let pending = proposals;
  while (pending.length) {
    const deferred = [];
    for (const p of pending) {
      const { name, kind, remove } = p;
      if (
        !Array.isArray(remove) ||
        remove.length !== (kind === 'split' ? 1 : 2) ||
        remove.some((i) => !Number.isInteger(i) || !raw[i] || merged.has(i))
      ) {
        conflicts.push(name);
        continue;
      }
      const i = Math.min(...remove),
        j = Math.max(...remove);
      let replacement;
      if (kind === 'split') replacement = split(parts[i], p, cuts[i]);
      else if (kind === 'merge' && i !== j && parts[i].length === 1 && parts[j].length === 1)
        replacement = merge(raw[i], raw[j], p.insert);
      if (
        !replacement ||
        !valid(parts.flatMap((group, k) => (k === i ? replacement : k === j ? [] : group)))
      ) {
        deferred.push(p);
        continue;
      }
      parts[i] = replacement;
      if (kind === 'split' && p.seam) cuts[i].push(p.seam);
      if (i !== j) {
        parts[j] = [];
        merged.add(i).add(j);
      }
      applied.push(name);
    }
    // Сначала могла прийти короткая ветвь Т-стыка, затем сквозная.
    if (deferred.length === pending.length) {
      conflicts.push(...deferred.map((p) => p.name));
      break;
    }
    pending = deferred;
  }
  return { panels: parts.flat(), applied, conflicts };
}

function layoutKey(panels) {
  const round = (n) => Math.round(n * 1000);
  return JSON.stringify(
    panels
      .map((box) => {
        const { x, y, w, h } = box;
        const points = vertices(box);
        const contour = points
          .filter((p, i) => Math.abs(cross(points.at(i - 1), p, next(points, i))) > eps)
          .map((p) => p.map(round))
          .sort();
        return [[x, y, x + w, y + h].map(round), contour];
      })
      .sort(),
  );
}

module.exports = { valid, edit, insertInset, layoutKey };
