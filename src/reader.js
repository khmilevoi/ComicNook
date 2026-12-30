import { mountReaderSettings } from './reader-settings.tsx';
import { $, icon, make } from './dom.js';
import { issueOnlyIds } from './book-arcs.js';
import { validArc } from './arc-metadata.js';
import { layoutQueue } from './jev.js';
import { localBooks, localTab, notify, persist, progressSync, render, resetFilters, restoreLocal, selectLocal, setLocalBooks, setProgressSync, state } from './app.js';
import { bestCopy, chaptersByBook, connectEditions, showContents } from './editions.js';
import { rememberIssue, shelfRecord } from './shelf.js';
import { combineDialogues, requestDialogues, rememberDialogues, displayTitle } from './bubbles.js';
import { refinePage, refinedTranslation } from './refinement.js';
import { panelAt, readingSteps, correspondingStep } from './zoom.js';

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
  let pageLayout;
  const position = n => $('#folio span').textContent = n + ' / ' + active.pages;
  const zoomed = () => (window.visualViewport?.scale || 1) > 1.05;
  const offline = () => navigator.onLine === false || window.PanelDownloads?.offline === true;
  const saved = n => window.PanelOffline?.has(active.id,n);
  const translator = window.PanelTranslations;
  const translate = $('#translatePage');
  const translationStatus = $('#translationStatus');
  let translated, preferRussian = false, lookup, poll, notice, waiting = false, failed = false;
  let translationPaused = false;
  let dialogueRequest, pageDialogues, translationBoxes;
  function cancelDialogues() {
    dialogueRequest?.abort();
    dialogueRequest = undefined;
  }
  function updateDialogues(boxes,standalone = false) {
    if (pageLayout) return;
    const before = pageDialogues || translationBoxes;
    if (standalone) pageDialogues = boxes;
    else {
      translationBoxes = boxes;
      if (boxes?.some(box => box.bubble)) cancelDialogues();
    }
    if (before !== (pageDialogues || translationBoxes) && guided() && dialogues.checked && panels.length) {
      reflow({preserveZoom:true});
    }
  }
  async function loadDialogues() {
    if (!active || !guided() || !dialogues.checked || issueCover || pageLayout || dialogueRequest ||
        pageDialogues || translationBoxes?.some(box => box.bubble) || !window.fetch ||
        image?.hidden || paper.classList.contains('loading')) return;
    const controller = dialogueRequest = new AbortController();
    const {id} = active, page = current;
    try {
      if (offline() || navigator.serviceWorker?.controller) await window.PanelOffline?.ready;
      if (controller.signal.aborted) return;
      const stored = window.PanelOffline?.pageDialogues?.(id,page);
      if (stored) return updateDialogues(stored,true);
      if (offline()) return;
      const preparing = layoutQueue.prepare(active,page);
      if (preparing) await preparing;
      if (controller.signal.aborted || offline() || !layoutQueue.known(active) ||
          layoutQueue.reviewedPage(active,page)) return;
      const boxes = await requestDialogues(id,page,controller.signal);
      if (!controller.signal.aborted && boxes) updateDialogues(boxes,true);
    } catch { /* Local analysis remains available without the detector service. */ }
    finally { if (controller === dialogueRequest) dialogueRequest = undefined; }
  }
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
      translated ? 'Показать перевод' : translationPaused ? 'Возобновить перевод' :
      failed ? 'Повторить перевод' : 'Перевести на русский';
    translate.title = label;
    translate.setAttribute('aria-label',label);
    translate.setAttribute('aria-pressed',String(shown));
    translate.dataset.state = shown ? 'shown' : waiting ? 'pending' : translated ? 'ready' : '';
  }
  function clearTranslation() {
    cancelDialogues();
    pageDialogues = translationBoxes = undefined;
    if (!translator) return;
    clearTimeout(poll);
    lookup?.abort();
    translated?.remove();
    translated = lookup = null;
    waiting = failed = translationPaused = false;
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
    const timeout = setTimeout(() => controller.abort(),20000);
    let url, result;
    try {
      // On a cold deep link the worker can serve the original before this tab
      // has read the saved translation metadata. Never delay the original.
      if (offline() || navigator.serviceWorker?.controller) await window.PanelOffline?.ready;
      if (controller !== lookup) return;
      const cached = window.PanelOffline?.translated(id,page);
      // Перевод относится к изданию, даже если исходный JPEG общий с другой книгой.
      const editorial = pageLayout?.editorial===id;
      if (!cached && !repair && offline()) throw Error();
      if (explicit) {
        waiting = true;
        translationState();
      }
      // Пока книга на паузе, уже начатая страница может стать доступной.
      // Перед подтверждением проверяем её и читаем готовый перевод без возобновления.
      let state;
      if (!cached && !repair && (!explicit || translationPaused || editorial)) {
        state = await translator.check(id,page,controller.signal);
        if (controller !== lookup) return;
        translationPaused = state === 'paused';
      }
      // Наличие кадров не гарантирует готовый перевод. Отдельный запрос — только по кнопке.
      if (explicit && !cached && state !== 'ready' && !(editorial && state==='pending')) {
        if (translationPaused) {
          if (!translator.confirmResume(active.title)) {
            waiting = false;
            translationState();
            return;
          }
          await translator.setPaused(id,false);
          if (controller !== lookup) return;
          translationPaused = false;
        }
        result = await translator.queue(id,page,controller.signal,failed);
        if (controller !== lookup) return;
        if (result === 'pending') {
          translationMessage('Готовим перевод…');
          translator.refresh();
          poll = setTimeout(() => loadTranslation(),3500);
          return;
        }
        if (typeof result === 'string') {
          waiting = false;
          translationPaused = result === 'paused';
          failed = result === 'failed';
          translationState();
          translationMessage(translationPaused ? 'Перевод остановлен. Нажми, чтобы возобновить.' :
            result === 'busy' ? 'Очередь заполнена. Попробуй позже.' :
            result === 'disabled' ? 'Перевод на плате отключён.' : 'Не удалось перевести страницу.');
          return;
        }
      } else if (!cached && !repair) {
        if (state !== 'ready') {
          failed = state === 'failed';
          if (state === 'pending' && (!editorial || (waiting && !explicit))) {
            poll = setTimeout(() => loadTranslation(),5000);
          } else {
            if (waiting) translationMessage(translationPaused ? 'Перевод остановлен.' :
              'Не удалось перевести страницу. Нажми для повтора.');
            waiting = false;
          }
          translationState();
          return;
        }
        result = await translator.image(id,page,controller.signal);
        if (controller !== lookup) return;
      }
      const boxes = cached ? window.PanelOffline.translationDialogues(id,page) : result?.dialogues;
      const copy = new Image();
      copy.className = 'translatedPage';
      copy.draggable = false;
      copy.alt = image.alt+' · Перевод';
      if (repair || result) url = URL.createObjectURL(repair || result.blob);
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
      updateDialogues(boxes);
      translationMessage('');
      if (!cached && saved(page)) translator.refresh();
      return true;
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
  window.addEventListener('online',() => { loadTranslation(); loadDialogues(); });
  window.addEventListener('panel:reader-translation',() => {
    if (!waiting && !translated) loadTranslation();
  });
  window.addEventListener('panel:translation-saved',({detail}) => {
    if (active?.id===detail.id && current===detail.page) loadTranslation(false,detail.repair);
  });
  const contentsButton = $('#readerChapters');
  const settings = $('#readerSettings');
  mountReaderSettings(settings,{
    onClose:() => settings.close(),
    onModeChange, onMotionChange, onDialoguesChange, onDialogueMotionChange
  });
  const mode = $('#readingMode');
  const motion = $('#readingMotion');
  const dialogueMotion = $('#dialogueMotion');
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const frameStatus = $('#frameStatus');
  const frameCache = new Map();
  const serverFrames = new Map();
  let layoutRequest, requestedImage;
  function cancelLayout() {
    layoutRequest?.abort();
    layoutRequest = undefined;
  }
  async function loadLayout(key) {
    if (!active.local || requestedImage===image || serverFrames.has(key)) return;
    requestedImage = image;
    const controller = layoutRequest = new AbortController();
    try {
      const boxes = await layoutQueue.read(active.id,current,controller.signal);
      if (controller.signal.aborted || !boxes) return;
      remember(serverFrames,key,boxes);
      // Only replace the route on the opening overview. A reader who has
      // already zoomed or turned a frame gets the result on the next visit.
      if (analysis || enteredBackwards || frame || !atOverview() || manual ||
          pinch || drag || gesture || animation != null || pendingAction) return;
      panels = boxes;
      frames = pageSteps();
      showFrame();
    } catch { /* Offline, disabled or out of budget: keep local detection. */ }
    finally { if (layoutRequest === controller) layoutRequest = undefined; }
  }
  const dialogues = $('#smartDialogues');
  const dialogueCache = new Map();
  let analysis, pendingAction, enteredBackwards = false;
  function remember(cache,key,result) {
    if (cache.size >= 48 && !cache.has(key)) cache.delete(cache.keys().next().value);
    cache.set(key,result);
  }
  let panels = [], frames = [], frame = 0;
  const guided = () => mode.value === 'panels';
  const refine = $('#refinePage');
  const refining = new Set();
  let canRefine = false;
  function refineControl() {
    refine.hidden = !canRefine || !active?.local || !!issueCover || !!pageLayout?.editorial;
    const busy = !!active && refining.has(pagePath(current));
    refine.disabled = busy || translate.disabled || offline();
    refine.setAttribute('aria-busy',String(busy));
    refine.title = busy ? 'Уточняем разметку и перевод…' : 'Уточнить разметку и перевод';
    refine.setAttribute('aria-label',refine.title);
  }
  window.addEventListener('online',refineControl);
  window.addEventListener('offline',refineControl);
  window.addEventListener('panel:downloads',refineControl);
  refine.onclick = async () => {
    if (refine.hidden || refine.disabled || !active || offline()) return;
    if (!window.confirm('Заново проверить кадры, найти облачка и перевести эту страницу? Плата сохранит запрос и результаты анализа. Это может израсходовать лимиты Jev и DeepL.')) return;
    const {id} = active, page = current, key = pagePath(page);
    const store = window.PanelOffline;
    const target = store.panelTarget(id,page);
    const here = () => active?.id===id && current===page && !issueCover && !image?.hidden &&
      !paper.classList.contains('loading') && store.panelTarget(id,page)?.token===target?.token;
    const reader = {
      mode:mode.value,step:frame,russian:!!translated && preferRussian,reviewed:!!pageLayout,
      panels:panels.length ? panels : pageLayout?.panels || store.pagePanels(id,page) || null,
      dialogues:pageLayout?.dialogues || pageDialogues || translationBoxes || dialogueCache.get(key) || null
    };
    refining.add(key);
    refineControl();
    translationMessage('Проверяем кадры, облачка и перевод…');
    let message = 'Не удалось получить результат. Проверь связь с платой.';
    try {
      const result = await refinePage(id,page,target,reader);
      if (result.status==='busy') message = 'Плата занята. Попробуй позже.';
      else if (result.status==='reviewed') message = 'Страница уже вычитана. Повторный анализ не нужен.';
      else if (result.status==='changed') message = 'Оригинал на плате изменился. Обнови страницу.';
      else if (result.status==='unknown') message = 'Запрос принят. Результат пока недоступен.';
      else if (result.status==='interrupted') message = 'Анализ прерван при перезапуске платы.';
      else if (result.status==='failed') message = 'Запрос сохранён. Не удалось повторить анализ.';
      else if (store.panelTarget(id,page)?.token===target?.token) {
        const layout = result.version===store.panelVersion && store.validatePanels(result.panels);
        const boxes = result.dialogues?.length===0 ? [] : store.validateDialogues(result.dialogues);
        const revision = /^[a-f0-9]{64}$/.test(result.revision) && result.revision;
        const updated = [];
        if (layout) {
          if (here()) cancelLayout();
          remember(serverFrames,target ? key+'/'+target.token : key,layout);
          updated.push('кадры');
        }
        if (boxes) {
          if (here()) cancelDialogues();
          rememberDialogues(id,page,boxes);
          updated.push('облачка');
        }
        if (here() && (layout || boxes)) {
          if (pageLayout) {
            pageLayout = {...pageLayout,panels:layout || pageLayout.panels,dialogues:boxes || pageLayout.dialogues};
          } else if (boxes) pageDialogues = boxes;
          if (guided() && layout) {
            panels = layout;
            frames = pageSteps();
            frame = 0;
            showFrame();
          } else if (guided() && boxes) reflow({preserveZoom:true});
        }
        let storageError = false;
        if (target) {
          try {
            if (layout) await store.storePagePanels(target,result,true);
            if (boxes) await store.storePageDialogues(id,page,boxes,target.token);
          } catch { storageError = true; }
        }
        if (revision) {
          try {
            const blob = await refinedTranslation(store,id,page,revision,target);
            if (!here() || await loadTranslation(false,blob)) updated.push('перевод');
          } catch { translator.refresh(0,true); }
        }
        message = updated.length===3 ? 'Кадры, облачка и перевод обновлены.' :
          updated.length ? 'Обновлено частично — '+updated.join(', ')+'.' :
          'Запрос сохранён. Не удалось применить результат.';
        if (storageError) message += ' Не удалось сохранить разметку на устройстве.';
        if (result.error==='paused') message += ' Перевод на паузе.';
        if (result.error==='disabled') message += ' Перевод отключён.';
        if (result.error==='no_text') message += ' Текст не распознан.';
      }
    } catch { /* Leave existing results in place. Never resubmit automatically. */ }
    finally {
      refining.delete(key);
      refineControl();
      if (here()) translationMessage(message);
    }
  };
  function pagePixels(size) {
    const {naturalWidth:w,naturalHeight:h} = image;
    const ratio = Math.min(1,size/Math.max(w,h));
    const canvas = document.createElement('canvas');
    const width = canvas.width = Math.max(1,Math.round(w*ratio));
    const height = canvas.height = Math.max(1,Math.round(h*ratio));
    const context = canvas.getContext('2d');
    context.drawImage(image,0,0,width,height);
    const pixels = context.getImageData(0,0,width,height);
    canvas.width = 0;
    return pixels;
  }
  // Для букв и перемычек между облачками используем один растр оригинала.
  // При смене страницы кэш не удерживает прежнее изображение в памяти.
  const rasters = new WeakMap();
  function dialoguePixels() {
    if (!rasters.has(image)) {
      try { rasters.set(image,pagePixels(1500)); }
      catch { rasters.set(image,null); } // Браузер может запретить чтение холста.
    }
    return rasters.get(image);
  }
  const measurements = new WeakMap();
  function measureDialogues(boxes,pixels) {
    const detector = window.DialogueDetector;
    if (!detector?.letterHeight || !boxes.length) return boxes;
    let cache = measurements.get(image);
    if (!cache) measurements.set(image,cache = new Map());
    try {
      const measured = [];
      for (const box of boxes) {
        const {x,y,w,h} = box;
        const key = [x,y,w,h].join(',');
        if ('letterHeight' in box) cache.set(key,{letterHeight:box.letterHeight});
        if (!cache.has(key)) {
          pixels ||= dialoguePixels();
          if (!pixels) return boxes;
          // Local detection already checked the pixels. Check model and
          // translation boxes here too, including those saved offline.
          const label = !pageLayout && box.detected && detector.barcodeLabel?.(pixels,box);
          cache.set(key,label ? null : {letterHeight:detector.letterHeight(pixels,box)});
        }
        const measurement = cache.get(key);
        if (measurement) measured.push({...box,...measurement});
      }
      return measured;
    } catch {
      // Letter size is optional if canvas readback is blocked.
      return boxes;
    }
  }
  function detectFrames(cache, detector) {
    const key = pagePath(current);
    if (cache.has(key)) return cache.get(key);
    try {
      const pixels = cache === dialogueCache ? dialoguePixels() : pagePixels(800);
      if (!pixels) return [];
      const boxes = detector.detect(pixels);
      const result = cache === dialogueCache ? measureDialogues(boxes,pixels) : boxes;
      remember(cache,key,result);
      return result;
    } catch {
      // Canvas readback can be blocked by browser privacy settings.
      return [];
    }
  }
  const titleCache = new WeakMap();
  function coverNoise(text) {
    if (current!==1 || panels.length!==1 || !text.length ||
        text.some(b => b.bubble || b.detected || b.supplemental || b.w>=.15 || b.h>=.07)) return false;
    if (!titleCache.has(image)) {
      try {
        titleCache.set(image,displayTitle(pagePixels(480)));
      } catch {
        // A blocked canvas gives no evidence that this is a cover.
        titleCache.set(image,false);
      }
    }
    return titleCache.get(image);
  }
  function pageSteps() {
    if (!panels.length) return [];
    let text = [];
    if (dialogues.checked && pageLayout) {
      text = measureDialogues(pageLayout.dialogues);
    } else if (dialogues.checked) {
      const local = window.PanelAnalysis ? dialogueCache.get(pagePath(current)) :
        window.DialogueDetector && detectFrames(dialogueCache,window.DialogueDetector);
      const candidates = measureDialogues(combineDialogues(pageDialogues || translationBoxes,local || []));
      if (!coverNoise(candidates)) text = candidates;
    }
    return readingSteps({panels,dialogues:text,editorial:pageLayout?.editorial,pixels:dialoguePixels,
      width:paper.clientWidth,height:paper.clientHeight,
      pageWidth:image.naturalWidth,pageHeight:image.naturalHeight});
  }
  function reflow({preserveZoom = false} = {}) {
    if (!active) return;
    if (!panels.length) {
      if (manual && !preserveZoom) showFrame();
      return;
    }
    const old = frames[frame];
    frames = pageSteps();
    frame = correspondingStep(frames,old);
    // Update the navigation steps without interrupting a pinch or a pan.
    if (preserveZoom && (manual || pinch)) return updateFrameControls();
    if (preserveZoom && camera && old && frames[frame]) {
      const next = frames[frame];
      const sameRect = (a,b) => ['x','y','w','h'].every(key => a?.[key] === b?.[key]);
      // Late detections may only renumber the current stop. Keep its
      // animation clock, or ease towards a revised crop from the painted pose.
      if (sameRect(old,next) && sameRect(old.bounds,next.bounds)) return updateFrameControls();
      if (old.speech && next.index === old.index) return showFrame('direct');
    }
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
    function crop(dx,dy,halfW,halfH) {
      const insets = [height/2-dy-halfH,width/2+dx-halfW,height/2+dy-halfH,width/2-dx-halfW];
      return insets.map((v,i) => Math.max(0,v,bounds?.[i] || 0));
    }
    function paint(dx,dy,scale,halfW,halfH,clip = crop(dx,dy,halfW,halfH)) {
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
    const targetClip = direct && crop(dx,dy,halfW,halfH);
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
      const currentScale = start.scale+(scale-start.scale)*p;
      // Translation and clipping are applied before scale. Interpolate
      // their screen positions so the visible crop cannot overshoot.
      const weight = direct ? p*scale/currentScale : p;
      const mix = (a,b) => a+(b-a)*weight;
      if (cinematic) overlay.style.opacity = String(1-p);
      else paint(mix(start.dx,dx),mix(start.dy,dy),currentScale,
        mix(start.halfW,halfW),mix(start.halfH,halfH),
        direct ? start.clip.map((value,i) => mix(value,targetClip[i])) : undefined);
      animation = window.requestAnimationFrame(tick);
    }
    animation = window.requestAnimationFrame(tick);
  }
  if (window.ResizeObserver) new ResizeObserver(reflow).observe(paper);
  else window.addEventListener('resize',reflow);
  function updateFrameControls() {
    const step = frames[frame];
    const focused = guided() && !!step && !atOverview();
    paper.classList.toggle('focusedPanel',focused);
    paper.setAttribute('aria-label',focused ?
      'Смахни для перехода на один шаг, сведи пальцы для обзора страницы, нажми по центру для меню' :
      step?.overview ? 'Нажми на кадр для увеличения, смахни для перехода на один шаг, нажми на поле для меню' :
      guided() ? 'Смахни для перехода на один шаг, нажми по центру для меню' :
      'Смахни для смены страницы, нажми для показа или скрытия меню');
    const loading = paper.classList.contains('loading');
    refineControl();
    const showStatus = guided() && !image?.hidden;
    if (showStatus && (loading || (analysis && !frames.length))) {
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
  }
  function showFrame(transition = false) {
    updateFrameControls();
    if (frames.length > 1) focusFrame(transition);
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
    if (pageLayout) {
      panels = pageLayout.panels;
      return;
    }
    const key = pagePath(current);
    const speech = dialogues.checked;
    const stored = window.PanelOffline?.pagePanels?.(active.id,current);
    const target = window.PanelOffline?.panelTarget?.(active.id,current);
    const layoutKey = target ? key+'/'+target.token : key;
    if (stored) remember(serverFrames,layoutKey,stored);
    else loadLayout(layoutKey);
    if (speech) loadDialogues();
    // Saved geometry is immediately usable, even while the worker is
    // locating speech. Its later result can add dialogue stops only.
    if (!panels.length && serverFrames.has(layoutKey)) panels = serverFrames.get(layoutKey);
    const service = window.PanelAnalysis;
    if (!service || ((serverFrames.has(layoutKey) || frameCache.has(key)) && (!speech || dialogueCache.has(key)))) {
      panels = serverFrames.get(layoutKey) || (service ? frameCache.get(key) : detectFrames(frameCache,window.PanelDetector));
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
      if (panels.length) reflow({preserveZoom:true});
      else {
        panels = serverFrames.get(layoutKey) || frameCache.get(key) || [];
        frames = pageSteps();
        frame = enteredBackwards && frames.length ? frames.length-1 : 0;
        showFrame();
      }
      finishAnalysis();
    });
  }
  function applyMode() {
    if (!guided()) {
      cancelDialogues();
      cancelLayout();
    }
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
    frames = pageSteps();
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
  function onDialoguesChange() {
    if (!dialogues.checked) cancelDialogues();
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
  }
  function saveDialogueMotion() {
    try { localStorage.setItem('panel.dialogueMotion',String(dialogueMotion.checked)); } catch {}
  }
  function onDialogueMotionChange() {
    saveDialogueMotion();
    focusFrame();
  }
  function onMotionChange() {
    // Keep an explicit legacy instant choice separate from future frame changes.
    saveDialogueMotion();
    try { localStorage.setItem('panel.readingMotion',motion.value); } catch {}
    focusFrame();
  }
  function onModeChange() {
    localFront = false;
    try { localStorage.setItem('panel.readingMode',mode.value); } catch {}
    if (analysis) window.PanelAnalysis.cancel();
    enteredBackwards = false;
    pendingAction = null;
    applyMode();
  }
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
    const single = issueOnlyIds.has(active.id);
    const hasContents = !single && chaptersByBook.has(active.id);
    contentsButton.hidden = !hasContents;
    $('#readerTitle').hidden = hasContents;
    if (single) {
      const progress = arc ? ' · Арка '+arc.books.filter(window.smartIsRead).length+' из '+arc.books.length : '';
      $('#readerTitle').textContent = active.title + progress;
    }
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
    cancelLayout();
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
    // Physical covers are numbered pages, including on resume and reverse turns.
    pageLayout = layoutQueue.reviewedPage(active,current);
    const chapter = chapterAt(current);
    const localCover = opening && chapter?.source.page===current && !!chapter.issue.localIssue;
    localFront = localCover || !!pageLayout?.cover;
    if (opening && chapter?.source.page === current) {
      // Local chapter thumbnails are derived from the first physical page.
      // Keep that page full-size and don't insert a second, smaller copy.
      failedCover = null;
      issueCover = coverArt(chapter);
    }
    const preparing = !issueCover && layoutQueue.prepare(active,current);
    // JPEG загружается параллельно. Поздний ответ меняет только следующее открытие.
    let deadline;
    const prepared = preparing && mode.value!=='page' && Promise.race([preparing,new Promise(resolve => {
      deadline = window.setTimeout(resolve,650);
    })]).finally(()=>window.clearTimeout(deadline));
    const watchTranslation = !fromSync && !issueCover;
    if (!watchTranslation || !layoutQueue.known(active) || pageLayout?.editorial===active.id) translator?.watch();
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
    // Restoring progress must not start a paid analysis.
    requestedImage = fromSync ? next : undefined;
    if (!issueCover) warm = null;
    next.id = 'pageImage';
    next.draggable = false;
    next.alt = issueCover ? 'Обложка · ' + chapter.issue.title : active.title + ' · Страница ' + current;
    if (issueCover) next.referrerPolicy = 'no-referrer';
    next.fetchPriority = 'high';
    next.decoding = 'async';
    next.onload = async () => {
      if (next !== image || !active) return;
      next.onload = next.onerror = null;
      const updateLayout = () => {
        pageLayout = layoutQueue.reviewedPage(active,current);
        localFront = localCover || !!pageLayout?.cover;
      };
      if (prepared) {
        await prepared;
        if (next !== image || !active) return;
        updateLayout();
      } else if (preparing) {
        // Постраничный режим не зависит от карты. Пришедшая позже разметка
        // пригодится при переходе к кадрам, без перемещения активной камеры.
        updateLayout();
        preparing.then(()=>{
          if (next!==image || !active || mode.value!=='page') return;
          updateLayout();
          refineControl();
        });
      }
      paper.classList.remove('loading');
      if (!issueCover && !pageLayout) {
        pageDialogues = window.PanelOffline?.pageDialogues?.(active.id,current);
        translationBoxes = window.PanelOffline?.translationDialogues?.(active.id,current);
      }
      applyMode();
      if (issueCover) {
        window.clearTimeout(coverTimer);
        coverTimer = null;
        return;
      }
      translate.disabled = false;
      refineControl();
      if (watchTranslation && translator) {
        // Даже по истечении времени ожидания не запускаем платную очередь раньше разметки.
        const watch = () => {
          if (next!==image || !active) return;
          const book = active;
          const reviewed = n=>layoutQueue.reviewedPage(book,n)?.editorial===book.id;
          if (!layoutQueue.known(book) || reviewed(current)) translator.watch();
          else translator.watch(book.id,current,chapter?.source,true,reviewed,
            arc && chapter ? {key:arc.key,issueId:String(chapter.issue.id)} : undefined);
        };
        if (preparing) preparing.then(watch);
        else watch();
      }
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
      if (!analysis || frames.length) finishAnalysis();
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
    if (!sheet && !issueCover && guided() && ((analysis && !frames.length) || paper.classList.contains('loading'))) {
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
      cancelLayout();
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
    const index = panelAt(panels,x,y);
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
  function showSyncStatus(name,supportsAnalysis) {
    if (name==='ok') canRefine = !!supportsAnalysis;
    refineControl();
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
    setLocalBooks(records.map(({id,title,pages,arc},index) => {
      if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(id) || ids.has(id) ||
          typeof title !== 'string' || !Number.isInteger(pages) || pages < 1) throw Error();
      ids.add(id);
      return {id,title,pages,...(arc && validArc(arc) ? {arc} : {}),local:true,
        position:index+1,series:localTab,cover:window.PanelOffline.coverURL(id)};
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
    .finally(() => { render(); layoutQueue.start(localBooks); route(); window.PanelSmart?.libraryReady(); });
})();
