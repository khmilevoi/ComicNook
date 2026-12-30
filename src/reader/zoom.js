import { panelAt, union, readingPlan, touchesBelow } from '../../translation/reading-order.js';

const readablePixels = 10;

function stackedBalloon(group,box) {
  if (!(group.letterHeight > 0 && box.letterHeight > 0)) return;
  return {
    ...union(group,box),bubble:union(group.bubble ?? group,box.bubble ?? box),
    letterHeight:Math.min(group.letterHeight,box.letterHeight),
    detected:group.detected || box.detected,members:[...(group.members ?? [group]),box]
  };
}

function dialogueViews(panel,entries,aspect,width,screenHeight,single) {
  if (!entries.length || !(aspect > 0) || !Number.isFinite(aspect)) return [];
  const extent = Math.max(panel.w/aspect,panel.h);
  const mismatch = panel.w/panel.h/aspect;
  const fits = mismatch < 1.65 && mismatch > 1/1.65;
  // Judge lettering at the panel scale, independently of balloon and tail size.
  const tiny = box => box.w <= panel.w*.35 && box.h <= panel.h*.2 &&
    box.w*width/(extent*aspect) < 120;
  // Внешние подписи занимают своё место в маршруте, но не влияют на читаемость внутри кадра.
  const text = entries.filter(entry => !entry.outside).map(entry => entry.box);
  const fallback = !fits || text.some(tiny) || (single &&
    text.filter(box => box.h <= panel.h*.14 && box.w <= panel.w*.5).length >= 2);
  // Match the reader's panel fit. A clipped line still needs its own view.
  const pagePixels = .97*screenHeight/extent;
  const needsZoom = box => {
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
  for (const {box,outside,linked} of entries) {
    const previous = speeches.at(-1);
    const last = previous?.outside === outside && previous?.box;
    const localPair = last && !last.detected && !box.detected && !last.bubble && !box.bubble &&
      !outside && needsZoom(last) !== needsZoom(box) && touchesBelow(last,box);
    const stack = last && (linked || localPair) && stackedBalloon(last,box);
    if (stack) {
      const {height} = viewSize(stack);
      if (height <= extent*.86 && stack.letterHeight*.97*screenHeight/height >= readablePixels) {
        previous.box = stack;
        continue;
      }
    }
    speeches.push({box,outside});
  }
  const groups = [];
  let adjacent = false;
  for (const {box,outside} of speeches) {
    if (!outside && !needsZoom(box)) {
      adjacent = false;
      continue;
    }
    const previous = adjacent && groups.at(-1);
    const last = previous && previous.outside === outside && previous.box;
    adjacent = true;
    // The local detector may split one caption into neighbouring fragments.
    // Keep this looser proximity rule local to unlabelled fragments.
    if (!box.chain && !box.detected && !box.bubble && last && !last.detected && !last.bubble) {
      const both = union(last,box);
      const gapX = both.w-last.w-box.w, gapY = both.h-last.h-box.h;
      if (gapX <= Math.min(last.w,box.w)*.55 && gapY <= Math.min(last.h,box.h)*.55 &&
          Math.max(both.w/aspect,both.h) <= extent*.43) {
        previous.box = both;
        continue;
      }
    }
    groups.push({box,outside});
  }
  return groups.flatMap(({box,outside}) => {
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

function readingSteps({panels,dialogues,width,height,pageWidth,pageHeight,editorial,pixels}) {
  if (!panels?.length) {
    if (editorial || !dialogues.length) return [];
    panels = [{x:0,y:0,w:1,h:1}];
  }
  const aspect = width*pageHeight/(height*pageWidth);
  const plan = readingPlan({panels,dialogues,pageWidth,pageHeight,editorial,pixels});
  const steps = panels.flatMap((box,index) => {
    const full = {...box,index};
    const visible = plan[index].filter(entry => !entry.hidden);
    const views = dialogueViews(box,visible,aspect,width,height,panels.length === 1);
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
