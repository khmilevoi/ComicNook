import { $, icon, make } from './dom.js';
import { localBooks, localTab, notify, persist, progressSync, render, resetFilters, restoreLocal, selectLocal, setLocalBooks, setProgressSync, state } from './app.js';
import { bestCopy, chaptersByBook, connectEditions, showContents } from './editions.js';
import { rememberIssue, shelfRecord } from './shelf.js';

// Local comics live on the same origin. Only the current page and its neighbour are loaded.
(() => {
  const panel = $('#reader');
  const paper = $('#paper');
  const seek = $('#seek');
  const jump = $('#jumpForm');
  const title = document.title;
  let active, current = 1, image, warm, gesture, slideAt = -Infinity;
  let issueCover, coverTimer, localFront, failedCover;
  let shelfOffset = 0;
  let viaShelf = false;
  let arc;
  const pagePath = n => 'library/' + active.id + '/' + n + '.jpg';
  const position = n => $('#folio span').textContent = n + ' / ' + active.pages;
  const zoomed = () => (window.visualViewport?.scale || 1) > 1.05;
  const offline = () => navigator.onLine === false || window.PanelDownloads?.offline === true;
  const saved = n => window.PanelOffline?.has(active.id,n);
  const translator = window.PanelTranslations;
  const translate = $('#translatePage');
  const translationStatus = $('#translationStatus');
  let translated, preferRussian = false, lookup, poll, notice, waiting = false, failed = false;
  function translationMessage(text) {
    clearTimeout(notice);
    translationStatus.textContent = text;
    if (text) notice = setTimeout(() => { translationStatus.textContent = ''; },3600);
  }
  function translationState() {
    const shown = !!translated && preferRussian;
    if (translated) translated.hidden = !shown;
    if (image && (image.style.visibility === 'hidden') !== shown) {
      image.style.visibility = shown ? 'hidden' : '';
      refreshDetail();
    }
    const label = shown ? 'Показать оригинал' : waiting ? 'Перевод готовится' :
      translated ? 'Показать перевод' : failed ? 'Повторить перевод' : 'Перевести на русский';
    translate.title = label;
    translate.setAttribute('aria-label',label);
    translate.setAttribute('aria-pressed',String(shown));
    translate.dataset.state = shown ? 'shown' : waiting ? 'pending' : translated ? 'ready' : '';
  }
  function clearTranslation() {
    if (!translator) return;
    clearTimeout(poll);
    lookup?.abort();
    translated?.remove();
    translated = lookup = null;
    waiting = failed = false;
    translationMessage('');
    translationState();
  }
  function matchCamera() {
    refreshDetail();
    if (!translated) return;
    translated.style.clipPath = image.style.clipPath;
    translated.style.transform = image.style.transform;
  }
  async function loadTranslation(explicit = false, repair) {
    if (!translator || !active || issueCover || (translated && !repair) || image?.hidden || paper.classList.contains('loading')) return;
    clearTimeout(poll);
    lookup?.abort();
    const controller = lookup = new AbortController();
    const {id} = active, page = current;
    const cached = window.PanelOffline?.translated(id,page);
    const timeout = setTimeout(() => controller.abort(),20000);
    let url;
    try {
      if (!cached && offline()) throw Error();
      if (explicit) {
        waiting = true;
        translationState();
      }
      if (explicit && !cached) {
        const result = await translator.queue(id,page,controller.signal,failed);
        if (controller !== lookup) return;
        if (result === 'pending') {
          translationMessage('Готовим перевод…');
          translator.refresh();
          poll = setTimeout(() => loadTranslation(),3500);
          return;
        }
        if (typeof result === 'string') {
          waiting = false;
          failed = result === 'failed';
          translationState();
          translationMessage(result === 'busy' ? 'Очередь заполнена. Попробуй позже.' :
            result === 'disabled' ? 'Перевод на плате отключён.' : 'Не удалось перевести страницу.');
          return;
        }
        url = URL.createObjectURL(result);
      } else if (!cached) {
        const state = await translator.check(id,page,controller.signal);
        if (controller !== lookup) return;
        if (state !== 'ready') {
          failed = state === 'failed';
          if (state === 'pending') {
            poll = setTimeout(() => loadTranslation(),5000);
          } else {
            if (waiting) translationMessage('Не удалось перевести страницу. Нажми для повтора.');
            waiting = false;
          }
          translationState();
          return;
        }
      }
      const copy = new Image();
      copy.className = 'translatedPage';
      copy.draggable = false;
      copy.alt = image.alt+' · Перевод';
      if (repair) url = URL.createObjectURL(repair);
      copy.src = url || translator.path(id,page);
      await copy.decode();
      if (controller !== lookup) return;
      translated?.remove();
      translated = copy;
      if (waiting) preferRussian = true;
      waiting = false;
      matchCamera();
      translationState();
      image.after(copy);
      translationMessage('');
      if (!cached && saved(page)) translator.refresh();
    } catch {
      if (controller !== lookup) return;
      const interrupted = waiting;
      waiting = false;
      translationState();
      if (explicit || interrupted) translationMessage(offline() ? 'Перевод не скачан. Подключись к плате.' : 'Перевод недоступен. Попробуй позже.');
    } finally {
      clearTimeout(timeout);
      if (url) URL.revokeObjectURL(url);
    }
  }
  translate.onclick = () => {
    if (translated) {
      preferRussian = !preferRussian;
      translationState();
    } else if (waiting) translationMessage('Готовим перевод…');
    else if (!failed || translator.confirmRetry()) loadTranslation(true);
  };
  window.addEventListener('online',() => loadTranslation());
  window.addEventListener('panel:reader-translation',() => {
    if (!waiting && !translated) loadTranslation();
  });
  window.addEventListener('panel:translation-saved',({detail}) => {
    if (active?.id===detail.id && current===detail.page) loadTranslation(false,detail.repair);
  });
  const contentsButton = $('#readerChapters');
  const mode = $('#readingMode');
  const motion = $('#readingMotion');
  const dialogueMotion = $('#dialogueMotion');
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const frameStatus = $('#frameStatus');
  const frameCache = new Map();
  const dialogues = $('#smartDialogues');
  const dialogueCache = new Map();
  let analysis, pendingAction, enteredBackwards = false;
  function remember(cache,key,result) {
    if (cache.size >= 48 && !cache.has(key)) cache.delete(cache.keys().next().value);
    cache.set(key,result);
  }
  let panels = [], frames = [], frame = 0;
  const guided = () => mode.value === 'panels';
  function detectFrames(cache, detector, size) {
    const key = pagePath(current);
    if (cache.has(key)) return cache.get(key);
    try {
      const {naturalWidth:w,naturalHeight:h} = image;
      const ratio = Math.min(1,size/Math.max(w,h));
      const canvas = document.createElement('canvas');
      const width = canvas.width = Math.max(1,Math.round(w*ratio));
      const height = canvas.height = Math.max(1,Math.round(h*ratio));
      const context = canvas.getContext('2d');
      context.drawImage(image,0,0,width,height);
      const result = detector.detect(context.getImageData(0,0,width,height));
      remember(cache,key,result);
      return result;
    } catch {
      // Canvas readback can be blocked by browser privacy settings.
      return [];
    }
  }
  // Slanted crops can overlap substantially. Use the actual boundary for
  // ownership, retaining the padded rectangle for readable close-ups.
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
  function panelAt(x,y,bottom = y) {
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
  function dialogueViews(box,getText) {
    if (!dialogues.checked || !(window.PanelAnalysis || window.DialogueDetector)) return [];
    // Viewport aspect in normalized page coordinates.
    const aspect = paper.clientWidth*image.naturalHeight/(paper.clientHeight*image.naturalWidth);
    const mismatch = box.w/box.h/aspect;
    if (!aspect || !Number.isFinite(aspect)) return [];
    const fits = mismatch < 1.65 && mismatch > 1/1.65;
    const extent = Math.max(box.w/aspect,box.h);
    const text = getText();
    // Even a well-fitted panel can have a tiny caption on a phone. Compare
    // its width in CSS pixels at the overview scale, including letterboxing.
    if (fits && panels.length > 1 && !text.some(a =>
      a.w <= box.w*.22 && a.h <= box.h*.2 && a.w*paper.clientWidth/(extent*aspect) < 96
    )) return [];
    // Soft gutters may leave an entire page as one panel. Read its small
    // captions from top to bottom even when the page itself fits the screen.
    if (fits && panels.length === 1 &&
        text.filter(a => a.h <= box.h*.14 && a.w <= box.w*.5).length < 2) return [];
    const wide = !fits && mismatch > 1;
    text.sort((a,b) => wide ? a.x-b.x || a.y-b.y : a.y-b.y || a.x-b.x);
    // Merge consecutive bubbles if they fit together at a useful magnification.
    const groups = [];
    for (const {x,y,w,h} of text) {
      const last = groups.at(-1);
      if (last) {
        const left = Math.min(last.x,x), top = Math.min(last.y,y);
        const right = Math.max(last.right,x+w), bottom = Math.max(last.bottom,y+h);
        if (Math.max((right-left)/aspect,bottom-top) <= extent*.43) {
          Object.assign(last,{x:left,y:top,right,bottom});
          continue;
        }
      }
      groups.push({x,y,right:x+w,bottom:y+h});
    }
    return groups.flatMap(({x,y,right,bottom}) => {
      const height = Math.max(extent/3,(right-x)*1.18/aspect,(bottom-y)*1.18);
      if (height > extent*.86) return [];
      // A balloon can cross the panel edge. Keep its full lettering in the
      // close-up without changing panel ownership or the overview crop.
      const left = Math.min(box.x,x), top = Math.min(box.y,y);
      const limitX = Math.max(box.x+box.w,right), limitY = Math.max(box.y+box.h,bottom);
      const bounds = {x:left,y:top,w:limitX-left,h:limitY-top};
      const w = Math.min(bounds.w,height*aspect), h = Math.min(bounds.h,height);
      return [{w,h,bounds,x:Math.max(left,Math.min(limitX-w,(x+right-w)/2)),
        y:Math.max(top,Math.min(limitY-h,(y+bottom-h)/2))}];
    });
  }
  function readingSteps() {
    let grouped;
    function textFor(index) {
      if (!grouped) {
        grouped = panels.map(() => []);
        const text = window.PanelAnalysis ? dialogueCache.get(pagePath(current)) || [] :
          detectFrames(dialogueCache,window.DialogueDetector,1500);
        for (const bubble of text) {
          const {x,y,w,h} = bubble;
          grouped[panelAt(x+w/2,y+h/2,y+h)]?.push(bubble);
        }
      }
      return grouped[index];
    }
    const steps = panels.flatMap((box,index) => {
      const full = {...box,index};
      const views = dialogueViews(box,() => textFor(index));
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
  function reflow() {
    if (!active) return;
    if (!panels.length) {
      if (manual) showFrame();
      return;
    }
    const old = frames[frame];
    frames = readingSteps();
    frame = frames.findIndex(step => step.index === old.index && step.speech === old.speech && step.end === old.end);
    if (frame < 0) frame = frames.findIndex(step => step.index === old.index);
    stopCamera();
    showFrame();
  }
  let camera, animation, overlay;
  let detail, detailTimer;
  function clearDetail() {
    if (detailTimer != null) window.clearTimeout(detailTimer);
    detailTimer = undefined;
    detail?.remove();
    detail = null;
  }
  // Sharpen the interpolated edge, not the already black/white source.
  // Bound the change by both local contrast and a small absolute limit.
  function sharpen(ctx,width,height,radius) {
    const pixels = ctx.getImageData(0,0,width,height);
    const rgb = pixels.data, light = new Uint8Array(width*height);
    for (let i=0,p=0;i<light.length;i++,p+=4) {
      light[i] = (rgb[p]+2*rgb[p+1]+rgb[p+2]) >> 2;
    }
    const row = radius*width;
    for (let y=radius;y<height-radius;y++) {
      const end = (y+1)*width-radius;
      for (let i=y*width+radius;i<end;i++) {
        const c = light[i], a = light[i-radius], b = light[i+radius];
        const u = light[i-row], d = light[i+row];
        const edge = (4*c-a-b-u-d)/6;
        if (Math.abs(edge)<2) continue;
        const delta = edge>0 ? Math.min(14,edge,Math.max(a,b,u,d)-c) :
          Math.max(-14,edge,Math.min(a,b,u,d)-c);
        if (delta*edge<=0) continue;
        const p = i*4;
        rgb[p] += delta;
        rgb[p+1] += delta;
        rgb[p+2] += delta;
      }
    }
    ctx.putImageData(pixels,0,0);
  }
  function renderDetail() {
    detailTimer = undefined;
    if (animation != null || pinch || drag || !image || image.hidden) return;
    const zoom = (camera?.scale || 1)*(manual?.factor || 1);
    const ratio = window.devicePixelRatio || 1;
    const rect = image.getBoundingClientRect(), view = paper.getBoundingClientRect();
    const scale = Math.min(rect.width/image.naturalWidth,rect.height/image.naturalHeight);
    if (!Number.isFinite(scale) || scale*ratio<=1) return;
    // Intersect the actual contained bitmap, transformed clip and viewport.
    // Pixel-align the result so the final display needs no second resampling.
    const w = image.naturalWidth*scale, h = image.naturalHeight*scale;
    const x = rect.left+(rect.width-w)/2, y = rect.top+(rect.height-h)/2;
    const [top,right,bottom,left] = camera?.clip || [0,0,0,0];
    const l = Math.ceil(Math.max(view.left,rect.left+left*zoom,x)*ratio);
    const t = Math.ceil(Math.max(view.top,rect.top+top*zoom,y)*ratio);
    const width = Math.floor(Math.min(view.right,rect.right-right*zoom,x+w)*ratio)-l;
    const height = Math.floor(Math.min(view.bottom,rect.bottom-bottom*zoom,y+h)*ratio)-t;
    if (width<1 || height<1 || width*height>3000000) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d',{willReadFrequently:true});
      if (!ctx) return;
      ctx.drawImage(image,(l/ratio-x)/scale,(t/ratio-y)/scale,
        width/(scale*ratio),height/(scale*ratio),0,0,width,height);
      // Sample roughly half a source pixel away, including at high DPR where
      // a short neighbourhood can cover only the linear part of an edge.
      sharpen(ctx,width,height,Math.min(12,Math.max(1,Math.round(scale*ratio*.6))));
      canvas.className = 'readerDetail';
      canvas.setAttribute('aria-hidden','true');
      Object.assign(canvas.style,{position:'absolute',pointerEvents:'none',
        left:l/ratio-view.left+'px',top:t/ratio-view.top+'px',
        width:width/ratio+'px',height:height/ratio+'px'});
      paper.append(canvas);
      detail = canvas;
    } catch { /* The original remains visible when canvas readback is blocked. */ }
  }
  function refreshDetail() {
    clearDetail();
    if (!guided() || !image || image.style.visibility === 'hidden' || !window.CanvasRenderingContext2D ||
        animation != null || pinch || drag || (!manual && !(camera?.scale>1))) return;
    detailTimer = window.setTimeout(renderDetail,120);
  }
  function removeOverlay() {
    overlay?.remove();
    overlay = undefined;
  }
  // Capture just the visible surface, including its opaque background. This
  // avoids a second image request and keeps both crops fixed during the fade.
  function snapshot(start,width,height,iw,ih) {
    try {
      const canvas = document.createElement('canvas');
      const ratio = Math.min(window.devicePixelRatio || 1,Math.sqrt(2000000/(width*height)));
      canvas.width = Math.ceil(width*ratio);
      canvas.height = Math.ceil(height*ratio);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = window.getComputedStyle(panel).backgroundColor;
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.scale(canvas.width/width,canvas.height/height);
      ctx.translate(width/2,height/2);
      ctx.scale(start.scale,start.scale);
      ctx.translate(start.dx,start.dy);
      const [top,right,bottom,left] = start.clip;
      ctx.rect(left-width/2,top-height/2,width-left-right,height-top-bottom);
      ctx.clip();
      const source = translated && !translated.hidden ? translated : image;
      ctx.drawImage(source,-iw/2,-ih/2,iw,ih);
      Object.assign(canvas.style,{position:'absolute',inset:'0',width:'100%',height:'100%',pointerEvents:'none'});
      canvas.setAttribute('aria-hidden','true');
      paper.append(canvas);
      overlay = canvas;
    } catch { /* Canvas unavailable: switch immediately. */ }
  }
  function stopCamera() {
    clearDetail();
    if (animation != null) window.cancelAnimationFrame(animation);
    removeOverlay();
    animation = camera = undefined;
  }
  function focusFrame(transition = false) {
    if (frames.length > 1 && manual) {
      resetZoom();
      transition = false;
    }
    // On rapid taps continue from the last painted pose, not the last target.
    const start = camera;
    stopCamera();
    if (!active || !image || frames.length < 2) return;
    const {x,y,w,h,index} = frames[frame];
    const direct = transition === 'direct';
    const width = paper.clientWidth, height = paper.clientHeight;
    if (!width || !height) return;
    // Measure the contained bitmap, excluding any letterboxing by object-fit.
    const fit = Math.min(width/image.naturalWidth,height/image.naturalHeight);
    const iw = image.naturalWidth*fit, ih = image.naturalHeight*fit;
    const scale = frames[frame].overview ? 1 : Math.min(width/(w*iw),height/(h*ih))*.97;
    const dx = (.5-x-w/2)*iw, dy = (.5-y-h/2)*ih;
    // Clip the letterboxed element in its untransformed coordinate system.
    const halfW = w*iw*.515, halfH = h*ih*.515;
    const box = frames[frame].bounds || panels[index];
    const bounds = box && [height/2+(box.y-.5)*ih,width/2+(.5-box.x-box.w)*iw,
      height/2+(.5-box.y-box.h)*ih,width/2+(box.x-.5)*iw];
    function paint(dx,dy,scale,halfW,halfH) {
      const insets = [height/2-dy-halfH,width/2+dx-halfW,height/2+dy-halfH,width/2-dx-halfW];
      const clip = insets.map((v,i) => Math.max(0,v,bounds?.[i] || 0));
      camera = {dx,dy,scale,halfW,halfH,clip};
      image.style.clipPath = 'inset('+clip.join('px ')+'px)';
      image.style.transform = 'scale('+scale+') translate('+dx+'px,'+dy+'px)';
      matchCamera();
    }
    const instant = direct ? !dialogueMotion.checked : motion.value === 'instant';
    if (!transition || !start || instant || reducedMotion?.matches || !window.requestAnimationFrame) {
      paint(dx,dy,scale,halfW,halfH);
      return;
    }
    const cinematic = motion.value === 'cinematic' && !direct;
    const largest = Math.max(start.scale,scale);
    const travel = largest*Math.hypot((dx-start.dx)/width,(dy-start.dy)/height);
    if (cinematic) {
      snapshot(start,width,height,iw,ih);
      paint(dx,dy,scale,halfW,halfH);
      if (!overlay) return;
    } else if (!direct && (travel > .12 || largest/Math.min(start.scale,scale) > 1.12)) {
      paint(dx,dy,scale,halfW,halfH);
      return;
    } else camera = start;
    const duration = direct ? 240 : 160;
    const began = performance.now();
    function tick(now) {
      const t = Math.max(0,Math.min(1,(now-began)/duration));
      if (t >= 1 || reducedMotion?.matches) {
        animation = undefined;
        removeOverlay();
        paint(dx,dy,scale,halfW,halfH);
        return;
      }
      const p = t*t*(3-2*t);
      const mix = (a,b) => a+(b-a)*p;
      if (cinematic) overlay.style.opacity = String(1-p);
      else paint(mix(start.dx,dx),mix(start.dy,dy),mix(start.scale,scale),
        mix(start.halfW,halfW),mix(start.halfH,halfH));
      animation = window.requestAnimationFrame(tick);
    }
    animation = window.requestAnimationFrame(tick);
  }
  if (window.ResizeObserver) new ResizeObserver(reflow).observe(paper);
  else window.addEventListener('resize',reflow);
  function showFrame(transition = false) {
    const multiple = frames.length > 1;
    const step = frames[frame];
    const focused = guided() && !!step && !atOverview();
    paper.classList.toggle('focusedPanel',focused);
    paper.setAttribute('aria-label',focused ?
      'Смахни для перехода на один шаг, сведи пальцы для обзора страницы, нажми по центру для меню' :
      step?.overview ? 'Нажми на кадр для увеличения, смахни для перехода на один шаг, нажми на поле для меню' :
      guided() ? 'Смахни для перехода на один шаг, нажми по центру для меню' :
      'Смахни для смены страницы, нажми для показа или скрытия меню');
    const loading = paper.classList.contains('loading');
    const showStatus = guided() && !image?.hidden;
    if (showStatus && (loading || analysis)) {
      const label = loading ? 'Загрузка страницы' : 'Распознавание кадров';
      frameStatus.setAttribute('aria-label',label);
      frameStatus.title = label;
      frameStatus.replaceChildren(loading ? icon('loadPage','loadingIcon') : icon('scanPage'));
    } else {
      frameStatus.removeAttribute('aria-label');
      frameStatus.removeAttribute('title');
      frameStatus.textContent = !showStatus || step?.overview ? '' :
        step?.speech ? (step.index+1)+'/'+panels.length+' · Речь '+step.speech+'/'+step.count :
        panels.length > 1 ? 'Кадр '+(step.index+1)+' из '+panels.length : '';
    }
    const previous = adjacent(-1), following = adjacent(1);
    $('#prevPage').setAttribute('aria-label',frames[frame-1]?.overview ? 'Показать всю страницу' :
      frame > 0 ? 'Предыдущий кадр' : 'Назад на страницу');
    $('#nextPage').setAttribute('aria-label',frames[frame+1]?.overview ? 'Показать всю страницу' :
      step?.overview && frame === 0 ? 'Первый кадр' :
      frame+1 < frames.length ? 'Следующий кадр' : 'Вперёд на страницу');
    const toCover = previousCover();
    const first = !toCover && (previous === null || (current === 1 && !previous));
    const last = following === null || (current === active.pages && !following);
    $('#prevSheet').disabled = first;
    $('#prevSheet').title = toCover ? 'Обложка выпуска' : 'Предыдущая страница';
    $('#prevSheet').setAttribute('aria-label',$('#prevSheet').title);
    if (toCover && !frame) $('#prevPage').setAttribute('aria-label','Обложка выпуска');
    $('#nextSheet').disabled = !issueCover && last;
    const waiting = guided() && !issueCover && (analysis || loading);
    if (waiting && !frames.length) {
      $(enteredBackwards ? '#prevPage' : '#nextPage').setAttribute('aria-label',
        enteredBackwards ? 'Последний кадр' : 'Первый кадр');
    }
    $('#prevPage').disabled = frame === 0 && first && !(waiting && enteredBackwards);
    $('#nextPage').disabled = !issueCover && frame+1 >= frames.length && last && !(waiting && !enteredBackwards);
    if (issueCover) $('#nextPage').setAttribute('aria-label','Первая страница выпуска');
    if (multiple) focusFrame(transition);
    else if (image) {
      resetZoom();
      image.style.transform = image.style.clipPath = '';
      matchCamera();
    }
  }
  function finishAnalysis() {
    const action = pendingAction;
    pendingAction = null;
    if (action) action();
  }
  function prepareFrames() {
    const key = pagePath(current);
    const speech = dialogues.checked;
    const service = window.PanelAnalysis;
    if (!service || (frameCache.has(key) && (!speech || dialogueCache.has(key)))) {
      panels = service ? frameCache.get(key) : detectFrames(frameCache,window.PanelDetector,800);
      return;
    }
    // Keep the decoded page visible. A late result must not affect a newer
    // page, even when the reader returned to the same URL or changed modes.
    const job = analysis = {image};
    service.detect(image,speech).catch(() => null).then(result => {
      if (analysis !== job || image !== job.image || !active) return;
      analysis = null;
      if (result) {
        remember(frameCache,key,result.panels);
        if (speech) remember(dialogueCache,key,result.dialogues || []);
      }
      if (panels.length) reflow();
      else {
        panels = frameCache.get(key) || [];
        frames = readingSteps();
        frame = enteredBackwards && frames.length ? frames.length-1 : 0;
        showFrame();
      }
      finishAnalysis();
    });
  }
  function applyMode() {
    analysis = null;
    gesture = null;
    resetZoom();
    paper.classList.toggle('wide',mode.value === 'width' && !issueCover && !localFront);
    paper.classList.toggle('guided',guided());
    paper.scrollTop = paper.scrollLeft = 0;
    if (!active) return;
    stopCamera();
    panels = [];
    if (guided() && !issueCover && !paper.classList.contains('loading') && !image.hidden) prepareFrames();
    frames = readingSteps();
    frame = enteredBackwards && frames.length ? frames.length-1 : 0;
    showFrame();
  }
  motion.value = 'instant';
  dialogues.checked = true;
  dialogueMotion.checked = true;
  try {
    dialogues.checked = localStorage.getItem('panel.smartDialogues') !== 'false';
    const stored = localStorage.getItem('panel.readingMode');
    if (['page','width','panels'].includes(stored)) mode.value = stored;
    const movement = localStorage.getItem('panel.readingMotion');
    if (['cinematic','smooth','instant'].includes(movement)) motion.value = movement;
    const zoom = localStorage.getItem('panel.dialogueMotion');
    dialogueMotion.checked = zoom == null ? movement !== 'instant' : zoom === 'true';
  } catch {}
  dialogues.onchange = () => {
    try { localStorage.setItem('panel.smartDialogues',String(dialogues.checked)); } catch {}
    if (guided() && window.PanelAnalysis && (analysis || panels.length)) {
      if (analysis) window.PanelAnalysis.cancel();
      analysis = null;
      if (!panels.length) {
        applyMode();
        if (!analysis) finishAnalysis();
        return;
      }
      if (dialogues.checked) prepareFrames();
    }
    reflow();
    if (!analysis) finishAnalysis();
  };
  function saveDialogueMotion() {
    try { localStorage.setItem('panel.dialogueMotion',String(dialogueMotion.checked)); } catch {}
  }
  dialogueMotion.onchange = () => {
    saveDialogueMotion();
    focusFrame();
  };
  motion.onchange = () => {
    // Keep an explicit legacy instant choice separate from future frame changes.
    saveDialogueMotion();
    try { localStorage.setItem('panel.readingMotion',motion.value); } catch {}
    focusFrame();
  };
  mode.onchange = () => {
    localFront = false;
    try { localStorage.setItem('panel.readingMode',mode.value); } catch {}
    if (analysis) window.PanelAnalysis.cancel();
    enteredBackwards = false;
    pendingAction = null;
    applyMode();
  };
  const chapterAt = n => chaptersByBook.get(active.id)?.find(({source}) =>
    n >= source.page && n <= source.last);
  // A chapter link follows the chosen reading order. Opening a whole volume
  // (#read/book) keeps its original pagination, including inserts.
  function adjacent(direction) {
    if (!active || !location.hash.startsWith('#read/'+active.id+'/')) return;
    const chapter = chapterAt(current);
    if (!chapter || current !== (direction > 0 ? chapter.source.last : chapter.source.page)) return;
    const order = arc?.books || window.smartReadingOrder?.() || [];
    const index = order.findIndex(i => String(i.id) === String(chapter.issue.id));
    if (index < 0) return;
    for (let i=index+direction; i>=0 && i<order.length; i+=direction) {
      const source = bestCopy(order[i].id);
      if (source) return source;
    }
    // null is the boundary of the story. undefined means ordinary pagination.
    return null;
  }
  function showChapter() {
    const hasContents = chaptersByBook.has(active.id);
    contentsButton.hidden = !hasContents;
    $('#readerTitle').hidden = hasContents;
    if (!hasContents) return;
    const chapter = chapterAt(current);
    const title = chapter?.issue.title || active.title;
    let label = chapter
      ? 'Стр. '+(current-chapter.source.page+1)+' из '+(chapter.source.last-chapter.source.page+1)
      : 'Оглавление';
    if (issueCover) label = 'Обложка';
    if (arc) label += ' · Арка '+arc.books.filter(window.smartIsRead).length+' из '+arc.books.length;
    contentsButton.querySelector('strong').textContent = title;
    contentsButton.querySelector('small').textContent = label;
    contentsButton.setAttribute('aria-label','Оглавление тома · '+title+' · '+label);
  }
  contentsButton.onclick = async () => {
    if (document.fullscreenElement === panel) await document.exitFullscreen().catch(() => {});
    if (active) showContents(active,chapterAt(current)?.issue.id);
  };

  function clearCover() {
    if (coverTimer != null) window.clearTimeout(coverTimer);
    coverTimer = issueCover = null;
    localFront = false;
  }
  function coverArt(chapter) {
    if (chapter?.source.page !== current || chapter.issue.localIssue) return;
    const art = chapter.issue.cover;
    if (art && (!offline() || !/^https:/i.test(art) ||
        Array.from(document.images || []).some(img => img.src === art && img.naturalWidth))) return art;
  }
  function previousCover() {
    if (!active || issueCover) return;
    const art = coverArt(chapterAt(current));
    if (art !== failedCover) return art;
  }
  function turn(n,{fromSync=false,crossing=false,backwards=false,opening=false,reverseCover} = {}) {
    if (!active) return;
    clearCover();
    enteredBackwards = backwards;
    pendingAction = null;
    analysis = null;
    clearTranslation();
    translate.disabled = true;
    // The volume's scrubber must not jump to a different storyline. Adjacent
    // issue links explicitly cross this boundary in the arc's reading order.
    if (arc && !crossing) {
      const source = chapterAt(current)?.source;
      if (source) n = Math.min(source.last,Math.max(source.page,n));
    }
    current = Math.max(1,Math.min(active.pages,Math.trunc(n)||1));
    const chapter = chapterAt(current);
    if (opening && chapter?.source.page === current) {
      // Local chapter thumbnails are derived from the first physical page.
      // Keep that page full-size and don't insert a second, smaller copy.
      localFront = !!chapter.issue.localIssue;
      failedCover = null;
      issueCover = coverArt(chapter);
    }
    if (fromSync || issueCover) translator?.watch();
    else translator?.watch(active.id,current,chapter?.source,false);
    panel.dataset.page = current;
    panel.dataset.bookId = active.id;
    const bounds = arc && chapter?.source;
    $('#jump').min = seek.min = bounds?.page || 1;
    $('#jump').max = seek.max = bounds?.last || active.pages;
    showChapter();
    jump.hidden = true;
    $('#pageFail').hidden = true;
    const following = adjacent(1);
    seek.value = current;
    position(current);
    if (issueCover) $('#folio span').textContent = 'Обложка';
    $('#jump').value = current;
    paper.classList.add('loading');
    paper.scrollTop = 0;
    const url = issueCover || pagePath(current);
    // Reuse the single prefetched image. Page responses are deliberately no-store.
    const preload = !issueCover && warm?.getAttribute('src') === url && (!warm.complete || warm.naturalWidth);
    if (image?.onload && !image.complete) {
      image.onload = image.onerror = null;
      image.removeAttribute('src');
    }
    if (!issueCover && warm && !preload && !warm.complete) warm.removeAttribute('src');
    const next = preload ? warm : new Image();
    if (!issueCover) warm = null;
    next.id = 'pageImage';
    next.draggable = false;
    next.alt = issueCover ? 'Обложка · ' + chapter.issue.title : active.title + ' · Страница ' + current;
    if (issueCover) next.referrerPolicy = 'no-referrer';
    next.fetchPriority = 'high';
    next.decoding = 'async';
    next.onload = () => {
      if (next !== image || !active) return;
      next.onload = next.onerror = null;
      paper.classList.remove('loading');
      applyMode();
      if (issueCover) {
        window.clearTimeout(coverTimer);
        coverTimer = null;
        return;
      }
      translate.disabled = false;
      if (!fromSync) translator?.watch(active.id,current,chapter?.source,true);
      loadTranslation();
      if (!fromSync) {
        active.page = current;
        active.opened = Date.now();
        if (current === active.pages) active.read = true;
        if (chapter) {
          const issue = shelfRecord(chapter.issue);
          issue.opened = active.opened;
          if (current === chapter.source.last) issue.read = true;
          rememberIssue(issue);
          if (arc) {
            const finished = current === chapter.source.last;
            window.PanelArcs.record(arc.key,issue,current-chapter.source.page+1,finished);
            if (finished) showChapter();
          }
        }
        persist();
      }
      if (location.hash.startsWith('#read/' + active.id + '/')) {
        history.replaceState(history.state,'','#read/' + active.id + '/' + current);
      }
      if (following === undefined && current < active.pages && (saved(current+1) || (!offline() && !navigator.connection?.saveData))) {
        warm = new Image();
        warm.fetchPriority = 'low';
        warm.src = pagePath(current + 1);
      }
      if (!analysis) finishAnalysis();
    };
    next.onerror = () => {
      if (next !== image || !active) return;
      if (issueCover) {
        failedCover = issueCover;
        // Continue in the requested direction while still on the cover.
        // At the start of an arc (or offline) the step may have no destination.
        if (reverseCover) step(-1,reverseCover === 'sheet');
        if (next === image) turn(current);
        return;
      }
      paper.classList.remove('loading');
      next.hidden = true;
      pendingAction = null;
      translator?.watch();
      showFrame();
      $('#pageFail p').textContent = offline() && !saved(current)
        ? 'Эта страница не скачана. Подключись к домашней сети или открой загрузки.'
        : 'Не удалось загрузить страницу';
      $('#savedPages').hidden = !window.PanelOffline?.snapshot().items.length;
      $('#pageFail').hidden = false;
      panel.classList.remove('quiet');
    };
    $('#pageImage').replaceWith(next);
    image = next;
    applyMode();
    if (issueCover) coverTimer = window.setTimeout(next.onerror,2500);
    if (!preload) image.src = url;
    else if (image.complete) image.onload();
  }
  function step(direction, sheet = false) {
    if (issueCover && direction > 0) return turn(current);
    if (!sheet && !issueCover && guided() && (analysis || paper.classList.contains('loading'))) {
      pendingAction = () => step(direction);
      return;
    }
    if (!sheet && frame+direction >= 0 && frame+direction < frames.length) {
      const direct = frames[frame].index === frames[frame+direction].index;
      frame += direction;
      showFrame(direct ? 'direct' : 'pan');
      return;
    }
    if (direction < 0 && previousCover()) {
      return turn(current,{opening:true,reverseCover:sheet ? 'sheet' : 'step'});
    }
    // Only retracing a single step enters the previous page at its end.
    const backwards = !sheet && direction < 0;
    const source = adjacent(direction);
    if (source === null) {
      panel.classList.remove('quiet');
      return;
    }
    if (source) {
      const n = direction > 0 ? source.page : source.last;
      if (offline() && !window.PanelOffline?.has(source.book.id,n)) {
        panel.classList.remove('quiet');
        notify('Этот выпуск не скачан. Подключись к библиотеке.');
        return;
      }
      history.replaceState(history.state,'','#read/'+source.book.id+'/'+n);
      const opening = direction > 0;
      if (source.book === active) turn(n,{crossing:true,backwards,opening});
      else route(backwards,opening);
      return;
    }
    if (!active || current + direction < 1 || current + direction > active.pages) {
      panel.classList.remove('quiet');
      return;
    }
    turn(current + direction,{backwards,opening:direction>0});
  }
  function route(backwards = false, opening) {
    const target = /^#read\/([a-z0-9-]+)(?:\/([1-9]\d*))?$/.exec(location.hash);
    const book = target && localBooks.find(b => b.id === target[1]);
    if (!book) {
      arc = null;
      if (!active) return;
      active = null;
      clearCover();
      analysis = pendingAction = null;
      window.PanelAnalysis?.cancel();
      translator?.watch();
      clearTranslation();
      preferRussian = false;
      stopCamera();
      image = warm = gesture = null;
      if (document.fullscreenElement === panel) document.exitFullscreen().catch(() => {});
      document.body.classList.remove('reading');
      panel.hidden = true;
      window.PanelSmart?.refresh();
      document.title = title;
      render();
      window.scrollTo(0,shelfOffset);
      viaShelf = false;
      return;
    }
    if (!active) shelfOffset = window.scrollY;
    active = book;
    document.title = book.title + ' — Panel';
    $('#readerTitle').textContent = book.title;
    panel.hidden = false;
    panel.classList.remove('quiet');
    document.body.classList.add('reading');
    paper.focus({preventScroll:true});
    const requested = Number(target[2]);
    const key = history.state?.panelArc;
    const chapter = key && chapterAt(requested);
    arc = chapter && window.PanelArcs.queues().find(item =>
      item.key === key && item.books.some(issue => issue.id === chapter.issue.id));
    const n = requested >= 1 && requested <= book.pages ? requested : book.page;
    const resume = book.opened && book.page === n;
    turn(n,{crossing:true,backwards,opening:opening ?? !resume});
  }
  function closeReader() {
    if (viaShelf) history.back();
    else {
      history.replaceState(null,'',location.pathname + location.search);
      route();
    }
  }
  window.addEventListener('hashchange', event => {
    if (!new URL(event.oldURL).hash && location.hash.startsWith('#read/')) viaShelf = true;
    route();
  });
  $('#returnBook').onclick = closeReader;
  // Selecting a download while reading replaces the current hash (sometimes
  // with the same URL after a failed turn), so hashchange alone is insufficient.
  window.addEventListener('panel:reopen',() => {
    if (history.state?.panelArc) history.replaceState(null,'',location.href);
    route();
  });
  function openIssue(href,routeState,opening) {
    if (active) history.replaceState(routeState,'',href);
    else {
      history.pushState(routeState,'',href);
      viaShelf = true;
    }
    route(false,opening);
  }
  window.addEventListener('panel:read-arc',({detail:{key,href}}) => openIssue(href,{panelArc:key}));
  window.addEventListener('panel:open-chapter',({detail:{href}}) => openIssue(href,null,true));
  $('#savedPages').onclick = async () => {
    if (document.fullscreenElement === panel) await document.exitFullscreen().catch(() => {});
    window.PanelDownloads?.open();
  };
  $('#retry').onclick = () => turn(current);
  $('#prevPage').onclick = () => step(-1);
  $('#nextPage').onclick = () => step(1);
  $('#prevSheet').onclick = () => step(-1,true);
  $('#nextSheet').onclick = () => step(1,true);
  // Mobile browsers can retarget a touch in the gap to a nearby button.
  // Suppress only the resulting synthetic click, leaving keyboard activation intact.
  for (const button of [$('#nextPage'),$('#nextSheet'),translate]) {
    button.addEventListener('touchstart',event => {
      const {clientX} = event.changedTouches[0];
      const {left,right} = button.getBoundingClientRect();
      if (clientX < left || clientX >= right) event.preventDefault();
    },{passive:false});
  }
  seek.oninput = () => position(seek.value);
  seek.onchange = () => turn(Number(seek.value));
  $('#folio').onclick = () => {
    jump.hidden = !jump.hidden;
    if (!jump.hidden) {
      $('#jump').value = current;
      $('#jump').focus();
      $('#jump').select();
    }
  };
  $('#cancelJump').onclick = () => {jump.hidden = true;};
  jump.onsubmit = event => {
    event.preventDefault();
    turn($('#jump').valueAsNumber);
    paper.focus({preventScroll:true});
  };
  $('#expand').hidden = !document.fullscreenEnabled;
  $('#expand').onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await panel.requestFullscreen();
    } catch { $('#expand').hidden = true; }
  };
  function toggleUI() {
    jump.hidden = true;
    panel.classList.toggle('quiet');
  }
  let pinch, drag, manual, pinched = false;
  function resetZoom() {
    manual = pinch = drag = null;
  }
  // Keep the guided camera and its clip fixed. Manual panning is measured
  // in screen pixels relative to that pose, for both original and translation.
  function magnify(factor,x,y) {
    const width = paper.clientWidth, height = paper.clientHeight;
    const fit = Math.min(width/image.naturalWidth,height/image.naturalHeight);
    const {dx=0,dy=0,scale=1,clip=[0,0,0,0]} = camera || {};
    const zoom = scale*factor;
    // Clip insets can be asymmetric. Exclude the object-fit letterbox too,
    // and lock an axis at centre while its entire crop is visible.
    function clamp(value,size,pixels,offset,before,after) {
      const start = Math.min(size/2-before,pixels/2)-offset;
      const end = Math.min(size/2-after,pixels/2)+offset;
      const min = Math.min(0,size/2-end*zoom);
      const max = Math.max(0,start*zoom-size/2);
      return Math.max(min,Math.min(max,value));
    }
    x = clamp(x,width,image.naturalWidth*fit,dx,clip[3],clip[1]);
    y = clamp(y,height,image.naturalHeight*fit,dy,clip[0],clip[2]);
    manual = factor > 1 ? {factor,x,y} : null;
    image.style.transform = manual || camera ?
      'scale('+zoom+') translate('+(dx+x/zoom)+'px,'+(dy+y/zoom)+'px)' : '';
    matchCamera();
  }
  const distance = ([a,b]) => Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
  function midpoint([a,b]) {
    const rect = paper.getBoundingClientRect();
    return {x:(a.clientX+b.clientX)/2-rect.left-rect.width/2,
      y:(a.clientY+b.clientY)/2-rect.top-rect.height/2};
  }
  const atOverview = () => guided() && (frames[frame]?.overview ||
    (panels.length <= 1 && !frames[frame]?.speech));
  paper.addEventListener('touchstart', event => {
    gesture = event.touches.length === 1 && !zoomed() ? event.touches[0] : null;
    if (gesture) slideAt = -Infinity;
    if (!guided() || zoomed() || image?.hidden || paper.classList.contains('loading')) return;
    drag = gesture && manual;
    if (gesture) return;
    slideAt = performance.now();
    pinch = null;
    if (event.touches.length === 2) {
      if (animation != null) focusFrame();
      pinch = {distance:distance(event.touches),center:midpoint(event.touches),
        start:manual || {factor:1,x:0,y:0},canExit:!manual && !pinched && !atOverview()};
    }
    // Replacing one finger does not start a fresh pinch-to-exit gesture.
    pinched = true;
  },{passive:true});
  paper.addEventListener('touchmove', event => {
    if (drag && gesture && event.touches.length === 1) {
      const finger = event.touches[0];
      magnify(drag.factor,drag.x+finger.clientX-gesture.clientX,drag.y+finger.clientY-gesture.clientY);
      return;
    }
    if (!pinch?.distance || event.touches.length !== 2) return;
    const span = distance(event.touches);
    if (pinch.canExit && pinch.distance-span >= Math.max(30,pinch.distance*.22)) {
      pinch = null;
      frame = 0;
      showFrame('pan');
      return;
    }
    const {start,center} = pinch;
    const factor = Math.min(4,Math.max(1,start.factor*span/pinch.distance));
    if (factor > 1) pinch.canExit = false;
    const point = midpoint(event.touches), ratio = factor/start.factor;
    magnify(factor,point.x+(start.x-center.x)*ratio,point.y+(start.y-center.y)*ratio);
  },{passive:true});
  paper.addEventListener('touchcancel', () => {
    gesture = pinch = drag = null;
    pinched = false;
    if (!detail) refreshDetail();
    slideAt = performance.now();
  });
  paper.addEventListener('touchend', event => {
    pinch = null;
    if (!event.touches?.length) pinched = false;
    if (pinched && manual && event.touches.length === 1) {
      gesture = event.touches[0];
      drag = manual;
      slideAt = performance.now();
      return;
    }
    if (!gesture || zoomed()) {
      if (!detail && !pinched) refreshDetail();
      slideAt = performance.now();
      return;
    }
    const dx = event.changedTouches[0].clientX - gesture.clientX;
    const dy = event.changedTouches[0].clientY - gesture.clientY;
    gesture = null;
    if (drag || manual) {
      drag = null;
      if (!detail) refreshDetail();
      if (Math.hypot(dx,dy) > 12) slideAt = performance.now();
    } else if (Math.abs(dx) > 46 && Math.abs(dx) > 1.7 * Math.abs(dy)) {
      slideAt = performance.now();
      step(dx < 0 ? 1 : -1);
    } else if (guided() && Math.hypot(dx,dy) > 12) {
      slideAt = performance.now();
    }
  },{passive:true});
  function selectPanel(event) {
    const area = paper.getBoundingClientRect();
    // Keep a narrow menu target even on full-bleed pages without gutters.
    if (event.clientY-area.top < 18 || area.bottom-event.clientY < 18) return toggleUI();
    const rect = image.getBoundingClientRect();
    const fit = Math.min(rect.width/image.naturalWidth,rect.height/image.naturalHeight);
    const x = .5+(event.clientX-rect.left-rect.width/2)/(fit*image.naturalWidth);
    const y = .5+(event.clientY-rect.top-rect.height/2)/(fit*image.naturalHeight);
    const index = panelAt(x,y);
    if (index < 0) return toggleUI();
    frame = frames.findIndex(view => view.index === index);
    showFrame('pan');
  }
  paper.onclick = event => {
    if (event.target.closest('#pageFail') || zoomed() || performance.now() - slideAt < 350) return;
    if (!guided() || manual) return toggleUI();
    if (analysis && !frames.length) {
      const {clientX,clientY} = event;
      pendingAction = () => frames[frame]?.overview ? selectPanel({clientX,clientY}) : toggleUI();
      return;
    }
    if (frames[frame]?.overview) return selectPanel(event);
    const x = event.clientX / paper.clientWidth;
    if (x < .29) step(-1);
    else if (x > .71) step(1);
    else toggleUI();
  };
  window.addEventListener('keydown', event => {
    if (!active || event.target.tagName === 'SELECT' || document.querySelector('dialog[open]') || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === 'Escape') {
      if (!jump.hidden) jump.hidden = true;
      else if (panel.classList.contains('quiet')) panel.classList.remove('quiet');
      else closeReader();
      return;
    }
    if (event.target.tagName === 'INPUT') return;
    if (event.key === 'ArrowRight' || event.key === 'PageDown') step(1);
    else if (event.key === 'ArrowLeft' || event.key === 'PageUp') step(-1);
    else if (event.key === 'Home') turn(1);
    else if (event.key === 'End') turn(active.pages);
    else return;
    event.preventDefault();
  });

  const syncButton = $('#syncNow');
  const labels = {
    ok: ['connected','Прогресс сохранён на плате'],
    offline: ['disconnected','Нет связи с синхронизацией. Изменения остались на устройстве'],
    waiting: ['reconcile','Сохраняем изменения'],
    busy: ['reconcile','Проверяем прогресс на плате']
  };
  function showSyncStatus(name) {
    if (syncButton.dataset.state === name) return;
    const [symbol, message] = labels[name];
    syncButton.dataset.state = name;
    syncButton.title = message;
    syncButton.setAttribute('aria-label',message + '. Синхронизировать сейчас');
    syncButton.replaceChildren(icon(symbol));
  }
  function onRemoteUpdate() {
    const moved = active && active.page !== (state.marks?.[active.id]?.page ?? 1);
    persist(false);
    if (active) {
      // Discard any still-loading image from the old position. A server restore is
      // never a new page turn and must not echo the previous page back on load.
      if (!arc && moved && current !== active.page) turn(active.page,{fromSync:true});
    } else {
      render();
    }
  }
  async function loadShelf() {
    if (!/^https?:$/.test(location.protocol)) return;
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 8000);
    let response;
    try {
      response = await fetch('library/index.json',{cache:'no-cache',signal:request.signal});
    } finally {
      clearTimeout(timeout);
    }
    if (response.status === 404) return;
    if (!response.ok) throw Error();
    const bytes = await response.arrayBuffer();
    const records = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(records) || !records.length) return;
    const ids = new Set();
    setLocalBooks(records.map(({id,title,pages},index) => {
      if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(id) || ids.has(id) ||
          typeof title !== 'string' || !Number.isInteger(pages) || pages < 1) throw Error();
      ids.add(id);
      return {id,title,pages,local:true,position:index+1,series:localTab,cover:'library/' + id + '/cover.jpg'};
    }));
    await window.PanelMatches.connect(bytes,records);
    restoreLocal();
    connectEditions();
    const btn = make('button');
    btn.dataset.series = localTab;
    btn.append(icon('pages'),'На плате');
    btn.onclick = () => {
      resetFilters(false);
      selectLocal();
      render();
      window.PanelSmart?.refresh();
    };
    $('.series').prepend(btn);
    selectLocal();
    try {
      setProgressSync(PanelSync.start(localBooks,onRemoteUpdate,state.marks || {},showSyncStatus));
      syncButton.onclick = async () => {
        const ok = await progressSync.flush(true);
        notify(labels[ok ? 'ok' : 'offline'][1]);
      };
      // Wait for the first pull before restoring a deep link. The local library
      // remains usable even on a static host or when the service is unreachable.
      await Promise.race([progressSync.ready,new Promise(resolve => setTimeout(resolve,1500))]);
    } catch { setProgressSync(null); }
  }
  loadShelf().catch(() => notify('Не удалось загрузить список комиксов с платы. Обнови страницу.'))
    .finally(() => { render(); route(); window.PanelSmart?.libraryReady(); });
})();
