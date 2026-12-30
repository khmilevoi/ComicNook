function containsPoint(polygon,x,y) {
  let inside = false;
  for (let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
    const [a,b] = polygon[j], [c,d] = polygon[i];
    if ((b>y) !== (d>y) && x < a+(c-a)*(y-b)/(d-b)) inside = !inside;
  }
  return inside;
}
function crossesTop(polygon,x,y,bottom) {
  // A balloon straddling a tilted gutter belongs with the scene below it.
  // Ignore nearly vertical edges shared by side-by-side panels.
  for (let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
    const [a,b] = polygon[j], [c,d] = polygon[i];
    if ((a>x) === (c>x) || Math.abs(d-b) >= Math.abs(c-a)) continue;
    const edge = b+(d-b)*(x-a)/(c-a);
    if (edge >= y && edge < bottom && containsPoint(polygon,x,bottom)) return true;
  }
  return false;
}
// Slanted crops can overlap substantially. Use the actual boundary for
// ownership, retaining the padded rectangle for readable close-ups.
function panelAt(panels,x,y,bottom = y) {
  let owner = -1, area = Infinity;
  let lower = -1;
  panels.forEach((box,index) => {
    if (x < box.x || x > box.x+box.w || bottom < box.y || y > box.y+box.h) return;
    if (box.polygon && !containsPoint(box.polygon,x,y)) {
      if (bottom > y && crossesTop(box.polygon,x,y,bottom)) lower = index;
      return;
    }
    if (y < box.y) return;
    if (box.w*box.h < area) {
      owner = index;
      area = box.w*box.h;
    }
  });
  return lower >= 0 && (owner < 0 || panels[owner].polygon) ? lower : owner;
}

// Вычитание координат в долях страницы может дать чуть меньше половины
// при точном совпадении в пикселях. Сравниваем с относительным допуском.
function coversHalf(overlap,size) {
  return overlap >= size*(.5-1e-8);
}

function touchesBelow(upper,lower,maxGap=0) {
  const overlap = Math.min(upper.x+upper.w,lower.x+lower.w)-Math.max(upper.x,lower.x);
  return coversHalf(overlap,Math.min(upper.w,lower.w)) &&
    lower.y > upper.y+upper.h*.5+1e-8 && lower.y <= upper.y+upper.h+maxGap+1e-8;
}

function union(a,b) {
  const x = Math.min(a.x,b.x), y = Math.min(a.y,b.y);
  return {x,y,w:Math.max(a.x+a.w,b.x+b.w)-x,h:Math.max(a.y+a.h,b.y+b.h)-y};
}

function comparePosition(a,b) {
  return a.y-b.y || a.x-b.x || a.h-b.h || a.w-b.w;
}

// Проверяем узкую полосу в месте предполагаемой перемычки. Сплошная
// тёмная граница разделяет реплики. Светлый проход между двумя участками
// контура подтверждает связь. Однотонный фон сам по себе ничего не доказывает.
function bridge(a,b,pixels) {
  if (!pixels?.data) return;
  const {width,height,data} = pixels;
  const left = Math.max(a.x,b.x)*width, right = Math.min(a.x+a.w,b.x+b.w)*width;
  const middle = (a.y+a.h+b.y)*height/2;
  const reach = (Math.min(a.h,b.h)*.14+Math.max(0,b.y-a.y-a.h)/2)*height;
  if (right-left<10 || reach<2 || middle-reach<0 || middle+reach>=height) return;
  const gray = data.length===width*height;
  const dark = x=>{
    for (let y=Math.floor(middle-reach);y<=middle+reach;y++) {
      const i = y*width+x;
      if ((gray ? data[i] : Math.round((data[4*i]+2*data[4*i+1]+data[4*i+2])/4))<145) return true;
    }
    return false;
  };
  let run=0, passage=0, ink=0;
  const samples = Math.min(80,Math.floor(right-left));
  for (let i=0;i<samples;i++) {
    if (dark(Math.floor(left+(right-left)*(i+.5)/samples))) {
      if (ink) passage = Math.max(passage,run);
      ink++;
      run=0;
    } else run++;
  }
  if (ink>=samples*.9) return false;
  if (passage>=samples*.18) return true;
}

function connections(pixels) {
  let raster;
  const cache = new Map();
  return (upper,lower)=>{
    if (upper.chain && upper.chain===lower.chain) return 'chain';
    const a=upper.bubble, b=lower.bubble;
    if (!a || !b) return;
    const gap = b.y-a.y-a.h;
    if (!touchesBelow(a,b,.15*Math.min(a.h,b.h))) return;
    if (pixels && raster===undefined)
      raster = (typeof pixels==='function' ? pixels() : pixels) ?? null;
    if (!cache.has(upper)) cache.set(upper,new Map());
    const results = cache.get(upper);
    if (!results.has(lower)) {
      // У старых данных ищем отдельные контуры с полями вокруг текста.
      // Допускаем небольшую погрешность OCR на концах строк.
      const inset = gap<=1e-8 && a.h>upper.h && b.h>lower.h && a.w>upper.w && b.w>lower.w &&
        upper.y+upper.h-lower.y <= .05*Math.min(upper.h,lower.h)+1e-8;
      const passage = bridge(a,b,raster);
      results.set(lower,passage ? 'bridge' : passage===undefined && inset ? 'outline' : undefined);
    }
    return results.get(lower);
  };
}

// Строку привязываем к первому блоку, чтобы цепочка смещённых реплик
// не объединила соседние уровни.
function rowOrder(text) {
  const rows = [];
  for (const box of [...text].sort(comparePosition)) {
    const row = rows.at(-1), first = row?.[0];
    if (first && box.y+Math.min(first.h,box.h)/2 <= first.y+first.h+1e-8) row.push(box);
    else rows.push([box]);
  }
  for (const row of rows) row.sort((a,b) => a.x-b.x || comparePosition(a,b));

  // Прогиб в середине группы: продолжение смещено вправо и пересекает
  // обе соседние реплики по высоте. Полные ряды остаются целыми.
  for (let i=1;i<rows.length;i++) {
    const above = rows[i-1], [next] = rows[i];
    if (rows[i].length !== 1 || above.length < 2) continue;
    const lower = next.bubble ?? next;
    const middle = lower.x + lower.w/2;
    const pos = above.findIndex(box => box.x + box.w/2 > middle);
    if (pos < 1) continue;
    const left = above[pos-1].bubble ?? above[pos-1];
    const right = above[pos].bubble ?? above[pos];
    if (lower.x < left.x+left.w && lower.x > left.x+left.w/2 &&
        lower.y < left.y+left.h && lower.y < right.y+right.h &&
        right.y > left.y) {
      above.splice(pos,0,next);
      rows[i].pop();
    }
  }
  return rows.flat();
}

// Физически связанные части идут подряд, даже если на их высоте есть
// другие строки. Для предположений по одним рамкам учитываем соседние ряды.
function readingOrder(text,connected) {
  const heads = [], continuations = new Map();
  for (const box of [...text].sort(comparePosition)) {
    const head = heads.findLast(first=>{
      const previous = continuations.get(first)?.at(-1) ?? first;
      return connected(previous,box)==='bridge';
    });
    if (!head) heads.push(box);
    else {
      if (!continuations.has(head)) continuations.set(head,[]);
      continuations.get(head).push(box);
    }
  }
  return columnOrder(heads,connected).flatMap(box=>[box,...(continuations.get(box) ?? [])]);
}

function columnOrder(text,connected) {
  const bounds = box=>box.bubble ?? box;
  const across = [...text].sort((a,b)=>bounds(a).x-bounds(b).x || comparePosition(a,b));
  // Ищем просветы между колонками. Решение зависит от их внутренней
  // структуры и общих рядов, а не от доли свободного места в кадре.
  let edge = -Infinity;
  for (let i=1;i<across.length;i++) {
    const prev = bounds(across[i-1]);
    edge = Math.max(edge,prev.x+prev.w);
    if (i<2 || bounds(across[i]).x<=edge+1e-8) continue;
    const left = across.slice(0,i).sort(comparePosition);
    const right = across.slice(i).sort(comparePosition);
    const boxes = left.map(bounds), stack = right.map(bounds);
    const start = stack[0].y, end = stack.at(-1).y+stack.at(-1).h;
    if (right.length===1) {
      if (end<=boxes[0].y) continue;
      const linked = left.every((part,j)=>!j || connected(left[j-1],part));
      // Старый локальный детектор возвращает только текст. Повторение
      // вертикального рисунка отличает колонку от пары независимых строк.
      const local = left.every(part=>!part.bubble) &&
        ((left.length>=3 && start>=boxes[0].y+boxes[0].h) || left.every(part=>!part.detected)) &&
        boxes.every((part,j)=>!j || touchesBelow(boxes[j-1],part));
      if (linked || local) return [...left,...right];
      continue;
    }
    if (!stack.every((box,j) => {
      if (!j) return true;
      const above = stack[j-1];
      const gap = right[j].bubble || right[j-1].bubble ? 0 : .35*Math.min(above.h,box.h);
      const overlap = Math.min(box.x+box.w,above.x+above.w)-Math.max(box.x,above.x);
      return box.y <= above.y+above.h+gap+1e-8 && coversHalf(overlap,Math.min(box.w,above.w));
    })) continue;
    const sameExchange = box => box.y < end || boxes.some(other =>
      other.y < end && other.y+other.h >= box.y &&
      other.x <= box.x+box.w && box.x <= other.x+other.w);
    if (boxes.some(box => box.y+box.h < start) && boxes.some(box => box.y >= start) &&
        boxes.every(sameExchange)) return [...rowOrder(left),...right];
  }
  const ordered = rowOrder(text);
  // Несколько ответов справа от длинной связанной реплики. Если
  // под ответом тоже есть продолжение, сохраняем общие строки.
  for (let i=0;i+3<ordered.length;i++) {
    const first = ordered[i].bubble, reply = ordered[i+1].bubble;
    if (!first || !reply || reply.y+reply.h<=first.y || reply.y>=first.y+first.h) continue;
    if (reply.x<=first.x+first.w+1e-8) continue;
    let previous = ordered[i];
    const chain = [];
    for (let j=i+2;j<ordered.length;j++) {
      const next = ordered[j].bubble;
      if (!next || reply.x<=next.x+next.w+1e-8 || !connected(previous,ordered[j])) continue;
      previous = ordered[j];
      chain.push(j);
    }
    if (chain.length<2) continue;
    if (ordered.some(({bubble:b}) => b && b!==reply && b.y>reply.y && b.y<previous.bubble.y+previous.bubble.h &&
        b.x<reply.x+reply.w && b.x+b.w>reply.x)) continue;
    for (const [offset,index] of chain.entries()) {
      const [part] = ordered.splice(index,1);
      ordered.splice(i+1+offset,0,part);
    }
    i += chain.length;
  }
  return ordered;
}

// A stack of balloons can run down the seam between two panels. Follow
// the first balloon while consecutive parts still straddle the same seam.
function continuesAcrossSeam(a,b,first,next) {
  const left = first.x < next.x ? first : next;
  const right = left === first ? next : first;
  const seam = right.x;
  if (Math.abs(left.x+left.w-seam) > .001) return false;
  const upper = a.bubble ?? a, lower = b.bubble ?? b;
  return touchesBelow(upper,lower,Math.min(upper.h,lower.h)*.35) &&
    [upper,lower].every(box => box.x < seam && box.x+box.w > seam &&
      box.y >= Math.max(left.y,right.y) &&
      box.y+box.h <= Math.min(left.y+left.h,right.y+right.h));
}

// A balloon straddling a horizontal gutter can continue into a lobe
// entirely inside the next scene. Trace back from that lobe, including
// sideways connections, but never move a detached or fully upper balloon.
function followLowerBalloons(assigned,panels,connected) {
  for (let i=assigned.length-1;i>=0;i--) {
    const entry = assigned[i], top = panels[entry.owner];
    const a = entry.box.bubble ?? entry.box;
    const seam = top.y+top.h;
    if (top.polygon || a.y >= seam || a.y+a.h <= seam) continue;
    for (let j=i+1;j<assigned.length;j++) {
      const next = assigned[j], bottom = panels[next.owner];
      if (bottom.polygon || Math.abs(bottom.y-seam) > .001 ||
          a.x < bottom.x || a.x+a.w > bottom.x+bottom.w) continue;
      const b = next.box.bubble ?? next.box;
      const dx = Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x);
      const dy = Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y);
      if (dx < -1e-8 || dy < -1e-8) continue;
      const vertical = coversHalf(dx,Math.min(a.w,b.w)) && b.y >= seam &&
        ((!entry.box.bubble && !next.box.bubble && !entry.box.detected && !next.box.detected) ||
          connected(entry.box,next.box));
      const sideways = coversHalf(dy,Math.min(a.h,b.h)) && next.box.chain;
      if (!vertical && !sideways) continue;
      const chain = next.box.chain ?? j+1;
      next.box = {...next.box,chain};
      entry.box = {...entry.box,chain};
      entry.owner = next.owner;
      break;
    }
  }
}

// Индекс ссылается на исходный блок, даже если на экране несколько
// фрагментов одного облачка займут всего один шаг.
function balloonGroups(dialogues,ordered) {
  const groups = [], seen = new Map();
  for (const [index,box] of dialogues.entries()) {
    const {x,y,w,h} = box.bubble ?? box;
    const key = [x,y,w,h].join(',');
    let group = box.bubble && seen.get(key);
    if (!group) {
      group = {box:{...box},indices:[index]};
      groups.push(group);
      if (box.bubble && !ordered) seen.set(key,group);
    } else {
      const first = group.box;
      group.box = {...first,...union(first,box)};
      if (box.letterHeight>0)
        group.box.letterHeight = Math.min(first.letterHeight || Infinity,box.letterHeight);
      group.indices.push(index);
    }
  }
  for (const group of groups) {
    if (group.indices.length<2) continue;
    const parts = group.indices.map(index=>({...dialogues[index],index}));
    group.indices = rowOrder(parts).map(part=>part.index);
  }
  return groups.sort(({box:a},{box:b})=>ordered ?
    a.readingIndex-b.readingIndex : comparePosition(a,b));
}

function nearestPanel(panels,box,pageWidth,pageHeight,limit) {
  const cx=box.x+box.w/2, cy=box.y+box.h/2;
  let distance=Infinity, owner=0;
  panels.forEach((p,i)=>{
    if (i>limit) return;
    const dx=Math.max(p.x-cx,0,cx-p.x-p.w)*pageWidth;
    const dy=Math.max(p.y-cy,0,cy-p.y-p.h)*pageHeight;
    const d=Math.hypot(dx,dy);
    if (d<distance) { owner=i; distance=d; }
  });
  return owner;
}

function clippedByPanel(box,panel) {
  const edge = box.bubble ? union(box,box.bubble) : box;
  return edge.x<panel.x || edge.y<panel.y ||
    edge.x+edge.w>panel.x+panel.w || edge.y+edge.h>panel.y+panel.h;
}

function readingPlan({panels,dialogues,pageWidth=1,pageHeight=1,editorial,pixels}) {
  if (!panels?.length) panels = [{x:0,y:0,w:1,h:1}];
  const frames = panels.map(()=>[]);
  const assigned = [];
  const ordered = dialogues.every(box=>Number.isInteger(box.readingIndex));
  const groups = balloonGroups(dialogues,ordered);
  const connected = connections(pixels);
  const ownerOf = ({x,y,w,h})=>panelAt(panels,x+w/2,y+h/2,y+h);
  let current = 0;
  for (const [index,entry] of groups.entries()) {
    const {box} = entry;
    const {w,h} = box;
    const large = panels.length===1 && !box.bubble && (w>.5 || h>.18);
    let owner = ownerOf(box);
    if (owner<0) {
      // Не уводим вводную подпись дальше кадра со следующей репликой.
      let limit = panels.length-1;
      if (ordered) {
        for (let i=index+1;i<groups.length;i++) {
          const next = ownerOf(groups[i].box);
          if (next>=0) { limit=next; break; }
        }
      }
      owner = nearestPanel(panels,box,pageWidth,pageHeight,limit);
      entry.outside = true;
      entry.hidden = !ordered && (panels.length<2 || panels.some(p=>p.polygon) ||
        w>.5 || h>.18 || !(box.detected || box.bubble || box.supplemental));
    } else if (large && !ordered) entry.hidden = true;
    if (ordered) {
      current = Math.max(current,owner);
      if (large || owner!==current || clippedByPanel(box,panels[current])) entry.outside = true;
      frames[current].push(entry);
    } else if (entry.outside || entry.hidden) {
      frames[owner].push(entry);
    } else {
      const above = assigned.findLast(prev=>prev.owner!==owner &&
        continuesAcrossSeam(prev.box,box,panels[prev.owner],panels[owner]) &&
        (connected(prev.box,box) || (!prev.box.bubble && !box.bubble &&
          !prev.box.detected && !box.detected)));
      entry.owner = above?.owner ?? owner;
      assigned.push(entry);
    }
  }
  followLowerBalloons(assigned,panels,connected);
  for (const entry of assigned) frames[entry.owner].push(entry);

  return frames.map((frame,index)=>{
    if (ordered) return frame;
    const entries = new Map(frame.map(entry=>[entry.box,entry]));
    const visible = frame.filter(entry=>!entry.hidden).map(entry=>entry.box);
    const sorted = readingOrder(visible,connected).map((box,i,boxes)=>{
      const entry = entries.get(box);
      entry.linked = i>0 && !!connected(boxes[i-1],box);
      return entry;
    });
    // Крупные заголовки остаются в переводе, но не влияют на порядок зума.
    for (const entry of frame.filter(item=>item.hidden)) {
      const next = sorted.findIndex(other=>comparePosition(entry.box,other.box)<0);
      sorted.splice(next<0 ? sorted.length : next,0,entry);
    }
    // У проверенной страницы без заданной последовательности используем
    // тот же порядок, что у перевода. Показываем также заголовки и поля.
    if (editorial) {
      for (const entry of sorted) {
        if (entry.hidden || clippedByPanel(entry.box,panels[index])) entry.outside = true;
        entry.hidden = false;
      }
    }
    return sorted;
  });
}

// В ручной разметке может быть одно поле для нескольких строк OCR.
// Выбираем самое точное перекрытие, сохраняя порядок строк внутри поля.
function reviewedRank(box,reviewed) {
  let best=0, rank;
  reviewed.forEach((area,i)=>{
    const w=Math.min(box.x+box.w,area.x+area.w)-Math.max(box.x,area.x);
    const h=Math.min(box.y+box.h,area.y+area.h)-Math.max(box.y,area.y);
    const a=box.w*box.h, b=area.w*area.h;
    if (w<=0 || h<=0 || !coversHalf(w*h,Math.min(a,b))) return;
    const score=w*h/(a+b-w*h);
    if (score>best) { best=score; rank=i; }
  });
  return rank;
}

function blockOrder(input) {
  const indices = readingPlan(input).flat().flatMap(entry=>entry.indices);
  if (!input.reviewed?.length) return indices;
  // Неопознанные строки остаются на своих местах в автоматическом порядке.
  const ranks = input.dialogues.map(box=>reviewedRank(box,input.reviewed));
  const known = indices.filter(i=>ranks[i]!==undefined).sort((a,b)=>ranks[a]-ranks[b]);
  let cursor=0;
  return indices.map(i=>ranks[i]===undefined ? i : known[cursor++]);
}

export { panelAt, union, touchesBelow, readingPlan, blockOrder };
