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

// A slight offset in the baseline should not reverse two adjacent balloons.
// Anchor each row to its first line so staggered text cannot join two rows.
function readingOrder(text) {
  const rows = [];
  for (const box of text.sort((a,b) => a.y-b.y || a.x-b.x)) {
    const row = rows.at(-1), first = row?.[0];
    if (first && box.y + Math.min(first.h,box.h)/2 <= first.y + first.h) row.push(box);
    else rows.push([box]);
  }
  return rows.flatMap(row => row.sort((a,b) => a.x-b.x || a.y-b.y));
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
    if (previous) Object.assign(previous,union(previous,box));
    else {
      const copy = {...box};
      grouped.push(copy);
      seen.set(key,copy);
    }
  }
  return grouped;
}

function dialogueViews(panel,text,aspect,width,single) {
  if (!text.length || !(aspect > 0) || !Number.isFinite(aspect)) return [];
  const extent = Math.max(panel.w/aspect,panel.h);
  const mismatch = panel.w/panel.h/aspect;
  const fits = mismatch < 1.65 && mismatch > 1/1.65;
  // Judge lettering at the panel scale, independently of balloon and tail size.
  const tiny = box => box.w <= panel.w*.35 && box.h <= panel.h*.2 &&
    box.w*width/(extent*aspect) < 120;
  if (fits && !text.some(tiny) && !(single &&
    text.filter(box => box.h <= panel.h*.14 && box.w <= panel.w*.5).length >= 2)) return [];

  const groups = [];
  for (const box of readingOrder(text)) {
    const last = groups.at(-1);
    // The local detector may split one caption into neighbouring fragments.
    // Never combine distinct model detections into a single camera stop.
    if (!box.detected && !box.bubble && last && !last.detected && !last.bubble) {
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
    const target = box.bubble ? union(box,box.bubble) : box;
    const padded = Math.max(target.w/aspect,target.h)*(box.bubble ? 1.04 : 1.18);
    const height = Math.max(extent/(box.detected ? 6 : 3),padded);
    if (height > extent*.86) return [];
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

function readingSteps({panels,dialogues,width,height,pageWidth,pageHeight}) {
  const aspect = width*pageHeight/(height*pageWidth);
  const grouped = panels.map(() => []);
  for (const box of balloons(dialogues)) {
    const {x,y,w,h} = box;
    // On a whole page, avoid separate stops for oversized unframed titles.
    if (panels.length === 1 && !box.bubble && (w > .5 || h > .18)) continue;
    grouped[panelAt(panels,x+w/2,y+h/2,y+h)]?.push(box);
  }
  const steps = panels.flatMap((box,index) => {
    const full = {...box,index};
    const views = dialogueViews(box,grouped[index],aspect,width,panels.length === 1);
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
    const dx = text.x+text.w/2-(old.text.x+old.text.w/2);
    const dy = text.y+text.h/2-(old.text.y+old.text.h/2);
    const d = dx*dx+dy*dy;
    if (d < distance) { closest = i; distance = d; }
  });
  return closest;
}

export { panelAt, readingSteps, correspondingStep };
