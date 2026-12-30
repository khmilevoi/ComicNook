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

function touchesBelow(upper,lower) {
  const overlap = Math.min(upper.x+upper.w,lower.x+lower.w)-Math.max(upper.x,lower.x);
  return overlap >= Math.min(upper.w,lower.w)*.5 &&
    lower.y > upper.y+upper.h*.5 && lower.y <= upper.y+upper.h+1e-8;
}

// A detached stack on the right can begin halfway through the exchange
// on the left. Keep it together unless the two columns start on one row.
function readingOrder(text,width) {
  if (text.every(box => Number.isInteger(box.readingIndex)))
    return text.sort((a,b) => a.readingIndex-b.readingIndex);
  const bounds = box => box.bubble ?? box;
  const across = [...text].sort((a,b) => bounds(a).x-bounds(b).x);
  let edge = -Infinity;
  for (let i=1;i<across.length;i++) {
    const prev = bounds(across[i-1]);
    edge = Math.max(edge,prev.x+prev.w);
    if (i<2 || bounds(across[i]).x-edge < width*.25) continue;
    const left = across.slice(0,i);
    const right = across.slice(i).sort((a,b) => bounds(a).y-bounds(b).y);
    // Finish a connected speech before a lone caption beside it, even
    // when the speech needs more than one close-up on a small screen.
    if (right.length===1) {
      left.sort((a,b) => bounds(a).y-bounds(b).y);
      const parts = left.map(bounds);
      const caption = bounds(right[0]);
      if (caption.y+caption.h > parts[0].y &&
          parts.every((part,j) => !j || touchesBelow(parts[j-1],part))) return [...left,...right];
      continue;
    }
    const stack = right.map(bounds);
    if (!stack.every((box,j) => {
      if (!j) return true;
      const above = stack[j-1];
      const gap = right[j].bubble || right[j-1].bubble ? 0 : .35*Math.min(above.h,box.h);
      return box.y <= above.y+above.h+gap+1e-8 &&
        Math.min(box.x+box.w,above.x+above.w)-Math.max(box.x,above.x) >= Math.min(box.w,above.w)*.5;
    })) continue;
    const start = stack[0].y, end = stack.at(-1).y+stack.at(-1).h;
    const boxes = left.map(bounds);
    // A short final lobe can extend below the other column while still
    // touching a balloon in the left column.
    const sameExchange = box => box.y < end || boxes.some(other =>
      other.y < end && other.y+other.h >= box.y &&
      other.x <= box.x+box.w && box.x <= other.x+other.w);
    if (boxes.some(box => box.y+box.h < start) && boxes.some(box => box.y >= start) &&
        boxes.every(sameExchange)) return [...rowOrder(left),...right];
  }
  return rowOrder(text);
}

// A slight offset in the baseline should not reverse two adjacent balloons.
// Anchor each row to its first line so staggered text cannot join two rows.
function rowOrder(text) {
  const rows = [];
  for (const box of text.sort((a,b) => a.y-b.y || a.x-b.x)) {
    const row = rows.at(-1), first = row?.[0];
    if (first && box.y + Math.min(first.h,box.h)/2 <= first.y + first.h) row.push(box);
    else rows.push([box]);
  }
  for (const row of rows) row.sort((a,b) => a.x-b.x || a.y-b.y);

  // A lone lower balloon can continue a cluster before the eye moves
  // right. Keep complete rows intact and require overlap with both levels.
  for (let i=1;i<rows.length;i++) {
    const above = rows[i-1], [next] = rows[i];
    if (rows[i].length !== 1 || above.length < 2) continue;
    const lower = next.bubble ?? next;
    const middle = lower.x + lower.w/2;
    const pos = above.findIndex(box => box.x + box.w/2 > middle);
    if (pos < 1) continue;
    const left = above[pos-1].bubble ?? above[pos-1];
    const right = above[pos].bubble ?? above[pos];
    if (lower.x < left.x+left.w && lower.x+lower.w > left.x &&
        lower.y < left.y+left.h && lower.y < right.y+right.h &&
        right.y > left.y) {
      above.splice(pos,0,next);
      rows[i].pop();
    }
  }
  const ordered = rows.flat();
  // A wide opening balloon can leave less than a quarter-panel gap to
  // the reply. Follow its contour down before moving right. Require two
  // actual joins, since aligned text boxes alone can be independent rows.
  for (let i=0;i+3<ordered.length;i++) {
    const first = ordered[i].bubble, reply = ordered[i+1].bubble;
    if (!first || !reply || reply.y+reply.h<=first.y || reply.y>=first.y+first.h) continue;
    const separate = part => reply.x-part.x-part.w >= Math.min(part.w,reply.w)*.5;
    if (!separate(first)) continue;
    let previous = first;
    const chain = [];
    for (let j=i+2;j<ordered.length;j++) {
      const next = ordered[j].bubble;
      if (!next || !separate(next) || !touchesBelow(previous,next)) continue;
      previous = next;
      chain.push(j);
    }
    if (chain.length<2) continue;
    // Keep a second column of balloons in row order.
    if (ordered.some(({bubble:b}) => b && b!==reply && b.y>reply.y && b.y<previous.y+previous.h &&
        b.x<reply.x+reply.w && b.x+b.w>reply.x)) continue;
    for (const [offset,index] of chain.entries()) {
      const [part] = ordered.splice(index,1);
      ordered.splice(i+1+offset,0,part);
    }
    i += chain.length;
  }
  return ordered;
}

function union(a,b) {
  const x = Math.min(a.x,b.x), y = Math.min(a.y,b.y);
  return {x,y,w:Math.max(a.x+a.w,b.x+b.w)-x,h:Math.max(a.y+a.h,b.y+b.h)-y};
}

// A single balloon may contain multiple OCR blocks, even across a gutter.
// Combine them before assigning the balloon to a panel.
function balloons(dialogues) {
  const grouped = [], seen = new Map();
  for (const box of dialogues) {
    if (!box.bubble) {
      grouped.push(box);
      continue;
    }
    const {x,y,w,h} = box.bubble;
    const key = [x,y,w,h].join(',');
    const previous = seen.get(key);
    if (previous) {
      Object.assign(previous,union(previous,box));
      if (box.letterHeight > 0) {
        previous.letterHeight = Math.min(previous.letterHeight || Infinity,box.letterHeight);
      }
    }
    else {
      const copy = {...box};
      grouped.push(copy);
      seen.set(key,copy);
    }
  }
  return grouped;
}

const readablePixels = 10;

function stackedBalloon(group,box,localPair) {
  const previous = group.members?.at(-1) ?? group;
  const linked = previous.chain && previous.chain === box.chain;
  const upper = previous.bubble ?? ((linked || localPair) && previous);
  const lower = box.bubble ?? ((linked || localPair) && box);
  if (!upper || !lower || !(group.letterHeight > 0 && box.letterHeight > 0)) return;
  if (!linked && !touchesBelow(upper,lower)) return;
  return {
    ...union(group,box),bubble:union(group.bubble ?? group,lower),
    letterHeight:Math.min(group.letterHeight,box.letterHeight),
    detected:group.detected || box.detected,members:[...(group.members ?? [group]),box]
  };
}

function dialogueViews(panel,text,aspect,width,screenHeight,single,outside = false) {
  if (!text.length || !(aspect > 0) || !Number.isFinite(aspect)) return [];
  const extent = Math.max(panel.w/aspect,panel.h);
  const mismatch = panel.w/panel.h/aspect;
  const fits = mismatch < 1.65 && mismatch > 1/1.65;
  // Judge lettering at the panel scale, independently of balloon and tail size.
  const tiny = box => box.w <= panel.w*.35 && box.h <= panel.h*.2 &&
    box.w*width/(extent*aspect) < 120;
  const fallback = !fits || text.some(tiny) || (single &&
    text.filter(box => box.h <= panel.h*.14 && box.w <= panel.w*.5).length >= 2);
  // Match the reader's panel fit. A clipped line still needs its own view.
  const pagePixels = .97*screenHeight/extent;
  const needsZoom = box => {
    if (outside) return true;
    if (!(box.letterHeight > 0)) return fallback;
    return box.letterHeight*pagePixels < readablePixels || box.x < panel.x || box.y < panel.y ||
      box.x+box.w > panel.x+panel.w || box.y+box.h > panel.y+panel.h;
  };

  function viewSize(box) {
    const target = box.bubble ? union(box,box.bubble) : box;
    const padded = Math.max(target.w/aspect,target.h)*(box.bubble ? 1.04 : 1.18);
    return {target,height:Math.max(extent/(box.detected ? 6 : 3),padded)};
  }
  // Decide readability for a connected speech as a whole. A larger line
  // should stay in view when the adjoining smaller line needs a close-up.
  const speeches = [];
  for (const box of readingOrder(text,panel.w)) {
    const last = speeches.at(-1);
    const localPair = last && !last.detected && !box.detected && !last.bubble && !box.bubble &&
      needsZoom(last) !== needsZoom(box);
    const stack = last && stackedBalloon(last,box,localPair);
    if (stack) {
      const {height} = viewSize(stack);
      if (height <= extent*.86 && stack.letterHeight*.97*screenHeight/height >= readablePixels) {
        speeches[speeches.length-1] = stack;
        continue;
      }
    }
    speeches.push(box);
  }
  const groups = [];
  let adjacent = false;
  for (const box of speeches) {
    if (!needsZoom(box)) {
      adjacent = false;
      continue;
    }
    const last = adjacent && groups.at(-1);
    adjacent = true;
    // The local detector may split one caption into neighbouring fragments.
    // Keep this looser proximity rule local to unlabelled fragments.
    if (!box.chain && !box.detected && !box.bubble && last && !last.detected && !last.bubble) {
      const both = union(last,box);
      const gapX = both.w-last.w-box.w, gapY = both.h-last.h-box.h;
      if (gapX <= Math.min(last.w,box.w)*.55 && gapY <= Math.min(last.h,box.h)*.55 &&
          Math.max(both.w/aspect,both.h) <= extent*.43) {
        groups[groups.length-1] = both;
        continue;
      }
    }
    groups.push(box);
  }
  return groups.flatMap(box => {
    const {target,height} = viewSize(box);
    if (!outside && height > extent*.86) return [];
    // The speech crop may cross panel edges, but the overview must not.
    const bounds = union(panel,target);
    // At a corner, clamping a fixed-size window can give two different
    // balloons exactly the same view. Trim half the excess on the far side,
    // keeping the whole balloon and some surrounding artwork visible.
    function axis(pos,size,desired) {
      // On a tall screen a width-fitted balloon can leave enough space for
      // multiple complete rows of dialogue. Keep context around the current
      // balloon, and crop before the next row instead of fitting the page.
      const context = box.detected && groups.length>1 ?
        target[size]*1.65 + .02 : Infinity;
      const length = Math.min(bounds[size],desired,context);
      const middle = target[pos]+target[size]/2;
      const start = Math.max(bounds[pos],Math.min(bounds[pos]+bounds[size]-length,middle-length/2));
      const offset = box.detected ? middle-(start+length/2) : 0;
      return [start+Math.max(0,offset),length-Math.abs(offset)];
    }
    const [x,w] = axis('x','w',height*aspect);
    const [y,h] = axis('y','h',height);
    return [{x,y,w,h,bounds,text:box}];
  });
}

// A stack of balloons can run down the seam between two panels. Follow
// the first balloon while consecutive parts still straddle the same seam.
function continuesAcrossSeam(a,b,first,next) {
  const left = first.x < next.x ? first : next;
  const right = left === first ? next : first;
  const seam = right.x;
  if (Math.abs(left.x+left.w-seam) > .001) return false;
  const upper = a.bubble ?? a, lower = b.bubble ?? b;
  const gap = lower.y-(upper.y+upper.h);
  const overlap = Math.min(upper.x+upper.w,lower.x+lower.w)-Math.max(upper.x,lower.x);
  return lower.y > upper.y+upper.h*.5 && gap <= Math.min(upper.h,lower.h)*.35 &&
    overlap >= Math.min(upper.w,lower.w)*.5 &&
    [upper,lower].every(box => box.x < seam && box.x+box.w > seam &&
      box.y >= Math.max(left.y,right.y) &&
      box.y+box.h <= Math.min(left.y+left.h,right.y+right.h));
}

// A balloon straddling a horizontal gutter can continue into a lobe
// entirely inside the next scene. Trace back from that lobe, including
// sideways connections, but never move a detached or fully upper balloon.
function followLowerBalloons(assigned,panels) {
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
      const vertical = dx >= .5*Math.min(a.w,b.w) && b.y >= seam;
      const sideways = dy >= .5*Math.min(a.h,b.h) && next.box.chain;
      if (!vertical && !sideways) continue;
      const chain = next.box.chain ?? j+1;
      next.box = {...next.box,chain};
      entry.box = {...entry.box,chain};
      entry.owner = next.owner;
      break;
    }
  }
}

function readingSteps({panels,dialogues,width,height,pageWidth,pageHeight,editorial}) {
  const aspect = width*pageHeight/(height*pageWidth);
  const grouped = panels.map(() => []);
  const captions = panels.map(() => []);
  const assigned = [];
  const ordered = editorial ? [...dialogues].sort((a,b) => a.readingIndex-b.readingIndex) :
    balloons(dialogues).sort((a,b) => a.y-b.y);
  let current = 0;
  for (const [index,box] of ordered.entries()) {
    const {x,y,w,h} = box;
    // On a whole page, avoid separate stops for oversized unframed titles.
    const large = panels.length === 1 && !box.bubble && (w > .5 || h > .18);
    if (large && !editorial) continue;
    let owner = panelAt(panels,x+w/2,y+h/2,y+h);
    if (owner < 0) {
      // Подпись на фоне между рамками не видна в обзоре ни одного кадра.
      if (!editorial && (panels.length<2 || panels.some(p=>p.polygon) || w>.5 || h>.18 ||
          !(box.detected || box.bubble || box.supplemental))) continue;
      // Не уводим вводную подпись дальше кадра со следующей репликой.
      let limit = panels.length-1;
      if (editorial) {
        for (let i=index+1;i<ordered.length;i++) {
          const b = ordered[i];
          const next = panelAt(panels,b.x+b.w/2,b.y+b.h/2,b.y+b.h);
          if (next>=0) { limit=next; break; }
        }
      }
      const cx=x+w/2, cy=y+h/2;
      let distance=Infinity;
      panels.forEach((p,i)=>{
        if (i>limit) return;
        const dx=Math.max(p.x-cx,0,cx-p.x-p.w)*pageWidth;
        const dy=Math.max(p.y-cy,0,cy-p.y-p.h)*pageHeight;
        const d=Math.hypot(dx,dy);
        if (d<distance) { owner=i; distance=d; }
      });
      if (owner<0) continue;
      current = editorial ? Math.max(current,owner) : owner;
      captions[current].push(box);
      continue;
    }
    if (editorial) {
      // Строгий порядок вычитанных реплик, включая текст на стыках кадров.
      current = Math.max(current,owner);
      const p = panels[current], edge = box.bubble ? union(box,box.bubble) : box;
      const clipped = owner!==current || edge.x<p.x || edge.y<p.y ||
        edge.x+edge.w>p.x+p.w || edge.y+edge.h>p.y+p.h;
      (large || clipped ? captions : grouped)[current].push(box);
      continue;
    }
    const above = assigned.findLast(entry => entry.owner !== owner &&
      continuesAcrossSeam(entry.box,box,panels[entry.owner],panels[owner]));
    if (above) owner = above.owner;
    assigned.push({box,owner});
  }
  followLowerBalloons(assigned,panels);
  for (const {box,owner} of assigned) grouped[owner].push(box);
  const steps = panels.flatMap((box,index) => {
    const full = {...box,index};
    const views = dialogueViews(box,grouped[index],aspect,width,height,panels.length === 1);
    // Отдельно от реплик, чтобы внешняя подпись не меняла оценку размера букв внутри.
    for (const caption of dialogueViews(box,captions[index],aspect,width,height,false,true)) {
      const next = views.findIndex(view => editorial ?
        (view.text.members?.[0] ?? view.text).readingIndex >
          (caption.text.members?.[0] ?? caption.text).readingIndex :
        view.text.y > caption.text.y);
      views.splice(next<0 ? views.length : next,0,caption);
    }
    if (!views.length) return [full];
    return [full,...views.map((view,i) => ({...view,index,speech:i+1,count:views.length})),{...full,end:true}];
  });
  // Distinct indices keep the opening and closing views apart on resize.
  const first = panels[0], last = panels.at(-1);
  if (panels.length > 1 && (first.w < 1 || first.h < 1)) {
    steps.unshift({x:0,y:0,w:1,h:1,index:-2,overview:true});
  }
  if (panels.length > 1 && (last.w < 1 || last.h < 1)) {
    steps.push({x:0,y:0,w:1,h:1,index:-1,overview:true});
  }
  return steps;
}

function correspondingStep(steps,old) {
  const start = steps.findIndex(step => step.index === old.index);
  if (!old.text) {
    const exact = steps.findIndex(step => step.index === old.index && step.end === old.end && !step.text);
    return exact < 0 ? start : exact;
  }
  // Late detections may insert earlier lines, shifting every speech number.
  let closest = start, distance = Infinity;
  steps.forEach(({index,text},i) => {
    if (index !== old.index || !text) return;
    const anchor = old.text.members?.[0] ?? old.text;
    for (const part of text.members ?? [text]) {
      const dx = part.x+part.w/2-(anchor.x+anchor.w/2);
      const dy = part.y+part.h/2-(anchor.y+anchor.h/2);
      const d = dx*dx+dy*dy;
      if (d < distance) { closest = i; distance = d; }
    }
  });
  return closest;
}

export { panelAt, readingSteps, correspondingStep };
