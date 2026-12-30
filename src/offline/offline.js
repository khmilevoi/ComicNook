// Pages belong to one or more requested ranges. A page and its size are
// committed in the same transaction, including when a download is interrupted.
(function (root) {
  'use strict';
  const database = 'panel-offline-v1';
  const limit = 1024 ** 3;
  const reserve = 32 * 1024 ** 2;
  const busy = 'Уже идёт загрузка. Дождись её окончания или отмени.';
  const noSpace = 'Недостаточно места. Удали ненужные загрузки и продолжи.';
  const unavailable = 'Для загрузок нужен HTTPS и браузер с поддержкой офлайн-режима.';
  const bookID = /^[a-z0-9][a-z0-9-]{0,80}$/;
  const coverPages = /* COVER_PAGES */{};
  const coverURL = (id,pages = coverPages) => 'library/'+id+
    (Number.isSafeInteger(pages[id]) ? '/'+pages[id]+'.jpg?cover' : '/cover.jpg');
  const pageKey = (bookId,n) => bookId + '/' + n;
  const ruKey = (bookId,n) => 'ru:' + pageKey(bookId,n);
  const panelVersion = 'jev-1.16.0:layout-3';
  const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  // Keep the original JPEG hash across optional WebP compression without
  // holding a second image or changing the blob interface used by the worker.
  const originalHashes = new WeakMap();
  const initial = () => ({items:[],sizes:new Map(),aliases:new Map()});
  const physical = (data,key) => data.sizes.has(key) ? key : data.aliases?.get(key);
  const present = (data,key) => data.sizes.has(physical(data,key));
  const message = (err,fallback) => err?.name === 'QuotaExceededError' ? noSpace :
    err instanceof DownloadError ? err.message : fallback;
  class DownloadError extends Error {}
  class NetworkError extends DownloadError {
    constructor() { super('Прервалось соединение с библиотекой.'); }
  }
  const nonce = () => root.crypto.randomUUID?.() ??
    Array.from(root.crypto.getRandomValues(new Uint32Array(4)),x => x.toString(16).padStart(8,'0')).join('');
  function waitForNetwork(item,attempt) {
    item.retry = {token:nonce(),at:Date.now(),attempt:attempt+1};
    delete item.error;
  }

  function requestInfo({id,bookId,title,first,last,issueId,reuse,smart,arc}) {
    if (typeof id !== 'string' || !id.trim() || id.length > 180 || /[\u0000-\u001f]/.test(id) ||
        typeof bookId !== 'string' || !bookID.test(bookId) ||
        typeof title !== 'string' || !title.trim() || title.length > 300 ||
        (reuse !== undefined && typeof reuse !== 'boolean') ||
        !Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last > 10000) {
      throw new DownloadError('Неверные данные книги или диапазон страниц.');
    }
    const item = {id,bookId,title,first,last};
    if (reuse !== undefined) item.reuse = reuse;
    if (issueId !== undefined) {
      if (typeof issueId !== 'string' || !/^(?:[1-9]\d{0,11}|local-[a-z0-9-]{1,81}-[1-9]\d{0,4})$/.test(issueId)) {
        throw new DownloadError('Неверный номер выпуска.');
      }
      item.issueId = issueId;
      if (arc === true) item.arc = true;
      else if (smart === true) item.smart = true;
    }
    return item;
  }

  function storage() {
    return new Promise((resolve,reject) => {
      const open = indexedDB.open(database,1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('pages');
        open.result.createObjectStore('metadata');
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        db.onversionchange = () => db.close();
        // An IndexedDB read/write transaction serializes changes across tabs.
        resolve(change => new Promise((done,fail) => {
          const tx = db.transaction(['metadata','pages'],change ? 'readwrite' : 'readonly');
          const metadata = tx.objectStore('metadata');
          const read = metadata.get('library');
          let state, failure;
          tx.oncomplete = () => done(state);
          tx.onabort = () => fail(failure || tx.error);
          read.onsuccess = () => {
            state = read.result || initial();
            if (!change) return;
            try {
              change(state,tx.objectStore('pages'));
              metadata.put(state,'library');
            } catch (error) {
              failure = error;
              tx.abort();
            }
          };
        }));
      };
    });
  }

  async function compress(blob) {
    if (!root.document) {
      // Service workers have no DOM. Decode even if a WebP encoder is not
      // available so a corrupt transfer never counts as a completed page.
      const image = await root.createImageBitmap(blob);
      let surface;
      try {
        if (!root.OffscreenCanvas) return blob;
        const scale = Math.min(1,1440/image.width);
        surface = new root.OffscreenCanvas(Math.max(1,Math.round(image.width*scale)),
          Math.max(1,Math.round(image.height*scale)));
        const ctx = surface.getContext('2d',{alpha:false});
        if (!ctx || !surface.convertToBlob) return blob;
        ctx.drawImage(image,0,0,surface.width,surface.height);
        const smaller = await surface.convertToBlob({type:'image/webp',quality:0.84});
        return smaller?.type === 'image/webp' && smaller.size && smaller.size < blob.size ? smaller : blob;
      } finally {
        image.close();
        if (surface) surface.width = surface.height = 0;
      }
    }
    const url = URL.createObjectURL(blob);
    const img = new Image();
    const canvas = document.createElement('canvas');
    try {
      img.src = url;
      await img.decode();
      const scale = Math.min(1,1440/img.naturalWidth);
      canvas.width = Math.max(1,Math.round(img.naturalWidth*scale));
      canvas.height = Math.max(1,Math.round(img.naturalHeight*scale));
      const ctx = canvas.getContext('2d',{alpha:false});
      if (!ctx || !canvas.toBlob) return blob;
      ctx.drawImage(img,0,0,canvas.width,canvas.height);
      const smaller = await new Promise(resolve => canvas.toBlob(resolve,'image/webp',0.84));
      return smaller?.type === 'image/webp' && smaller.size && smaller.size < blob.size ? smaller : blob;
    } finally {
      canvas.width = canvas.height = 0;
      URL.revokeObjectURL(url);
    }
  }

  // Metadata is optional, including on translations saved before bubble detection.
  function validateDialogues(boxes) {
    function valid(box) {
      if (!box) return false;
      const {x,y,w,h} = box;
      return [x,y,w,h].every(Number.isFinite) && x>=0 && y>=0 && w>0 && h>0 &&
        x+w<=1 && y+h<=1;
    }
    if (!Array.isArray(boxes) || !boxes.length || boxes.length>512 ||
        !boxes.every(box => valid(box) && (box.bubble===undefined || valid(box.bubble)))) return;
    const rect = ({x,y,w,h}) => ({x,y,w,h});
    return boxes.map(box => box.bubble ? {...rect(box),bubble:rect(box.bubble)} : rect(box));
  }
  function readDialogues(response) {
    const raw = response.headers?.get('X-Panel-Dialogues');
    if (!raw || raw.length > 3072) return;
    try {
      return validateDialogues(JSON.parse(raw));
    } catch { /* Invalid metadata must not prevent reading the image. */ }
  }

  function validatePanels(boxes) {
    const unit = v => Number.isFinite(v) && v>=0 && v<=1;
    if (!Array.isArray(boxes) || !boxes.length || boxes.length>128) return;
    const result = [];
    for (const box of boxes) {
      if (!box) return;
      const {x,y,w,h,polygon} = box;
      if (![x,y,w,h].every(unit) || !w || !h || x+w>1.000001 || y+h>1.000001) return;
      const frame = {x,y,w,h};
      if (polygon!==undefined) {
        if (!Array.isArray(polygon) || polygon.length<3 || polygon.length>64) return;
        frame.polygon = [];
        for (const point of polygon) {
          if (!Array.isArray(point) || point.length!==2 || !unit(point[0]) || !unit(point[1])) return;
          frame.polygon.push([point[0],point[1]]);
        }
      }
      result.push(frame);
    }
    return result;
  }

  // Декодер работает и в окне, и в service worker. Разрешаем второй холст
  // только для небольших обычных JPEG с известным размером до декодирования.
  function canPair(buffer) {
    if (!(root.navigator?.hardwareConcurrency>=6 && root.navigator?.deviceMemory>=8) ||
        !buffer || buffer.byteLength>4*1024**2) return false;
    const bytes = new Uint8Array(buffer,0,Math.min(buffer.byteLength,65536));
    if (bytes[0]!==255 || bytes[1]!==216) return false;
    for (let i=2;i+4<=bytes.length;) {
      if (bytes[i]!==255) return false;
      const marker = bytes[i+1], length = bytes[i+2]*256+bytes[i+3];
      if (length<2 || i+2+length>bytes.length) return false;
      if (marker===192 || marker===194) {
        if (length<11 || bytes[i+4]!==8) return false;
        const height = bytes[i+5]*256+bytes[i+6], width = bytes[i+7]*256+bytes[i+8];
        return width>0 && height>0 && width*height<=4000000;
      }
      if (marker!==219 && marker!==196 && marker!==254 && (marker<224 || marker>239)) return false;
      i += length+2;
    }
    return false;
  }
  const encoders = [];
  let slots = 2;
  function pump() {
    while (encoders.length && encoders[0].cost<=slots) {
      const {cost,resolve} = encoders.shift();
      slots -= cost;
      resolve();
    }
  }
  async function encode(blob,pair,signal) {
    const cost = pair ? 1 : 2;
    await new Promise(resolve => { encoders.push({cost,resolve}); pump(); });
    try {
      signal?.throwIfAborted();
      return await compress(blob);
    } finally { slots += cost; pump(); }
  }
  async function decodePage(response,n,revision,signal) {
    if (!response.redirected && [500,502,503,504].includes(response.status)) throw new NetworkError();
    if (response.status !== 200 || response.redirected ||
        !/^image\/jpeg\b/i.test(response.headers.get('Content-Type'))) {
      throw new DownloadError('Не удалось получить страницу '+n+'. Проверь доступ к библиотеке.');
    }
    if (Number(response.headers.get('Content-Length'))>25*1024**2) {
      throw new DownloadError('Неверный размер страницы '+n+'.');
    }
    const blob = await response.blob();
    if (!blob.size || blob.size > 25*1024**2) throw new DownloadError('Неверный размер страницы '+n+'.');
    let hex, pair = false;
    if (revision || root.crypto?.subtle) {
      const bytes = await blob.arrayBuffer();
      pair = canPair(bytes);
      const digest = await root.crypto.subtle.digest('SHA-256',bytes);
      hex = Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
      if (revision && hex!==revision) throw new DownloadError('Не совпала контрольная сумма перевода.');
    }
    // A codec exception (including TypeError) is not a broken connection.
    try {
      const saved = await encode(blob,pair,signal);
      if (!revision && hex) originalHashes.set(saved,hex);
      return saved;
    }
    catch { throw new DownloadError('Повреждена страница '+n+'.'); }
  }

  async function loadPage(bookId,n,signal) {
    const request = new AbortController();
    const abort = () => request.abort();
    signal.addEventListener('abort',abort,{once:true});
    const timeout = setTimeout(abort,45000);
    try {
      const response = await fetch('library/'+pageKey(bookId,n)+'.jpg',{
        cache:'no-store',redirect:'manual',signal:request.signal
      });
      return await decodePage(response,n,undefined,signal);
    } catch (error) {
      if (request.signal.aborted && !signal.aborted) throw new NetworkError();
      throw error;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort',abort);
    }
  }

  // take вызывают в порядке исходного списка. Окно сдвигается только после
  // обработки предыдущей страницы. Поздние ошибки не становятся unhandled.
  function prefetch(numbers,load,signal,depth=3) {
    const jobs = new Map();
    let cursor = 0, end = 0, limit = numbers.length;
    function stop(from=0) {
      limit = Math.min(limit,from);
      for (const [i,job] of jobs) if (i>=limit) {
        job.controller.abort();
        jobs.delete(i);
      }
    }
    async function take(n) {
      signal?.throwIfAborted();
      const position = numbers.indexOf(n,cursor);
      // При удалении источника из другой вкладки запланированная ссылка
      // может снова потребовать загрузки оригинала.
      if (position<0) return load(n,signal);
      while (cursor<position) {
        jobs.get(cursor)?.controller.abort();
        jobs.delete(cursor++);
      }
      // Пропущенная страница могла получить ссылку уже после ошибки её GET.
      // Следующий нужный хвост в таком случае был отменён, откроем его заново.
      if (position>=limit) {
        limit = numbers.length;
        end = position;
      }
      end = Math.max(end,position);
      while (end<limit && end<position+depth) {
        const i = end++, controller = new AbortController();
        const request = signal ? AbortSignal.any([signal,controller.signal]) : controller.signal;
        const result = Promise.resolve().then(()=>{
          request.throwIfAborted();
          return load(numbers[i],request);
        })
          .then(value=>({value}),error=>{
            if (!request.aborted) stop(i+1);
            return {error};
          });
        jobs.set(i,{controller,result});
      }
      const outcome = await jobs.get(position).result;
      jobs.delete(cursor++);
      if ('error' in outcome) throw outcome.error;
      return outcome.value;
    }
    return {take,stop:()=>stop()};
  }

  function create({start,load = loadPage,decode = decodePage,estimate,cover,exclusive,announce,supported = true,maxBytes = limit,
    coverIndex = coverPages,peers = (key,visual) => root.PanelMatches?.peers(key,visual),canReuse}) {
    const listeners = new Set();
    const failures = new Map();
    let state = initial(), transaction, active, error = '', free = Infinity;
    const used = data => [...data.sizes.values()].reduce((sum,n) => sum+n,0);
    const has = (bookId,n) => present(state,pageKey(bookId,n));
    const translated = (bookId,n) => state.sizes.has(ruKey(bookId,n));
    let enabled = false, check = 0;
    async function checkSupport() {
      const current = ++check;
      let ok = false;
      try { ok = !canReuse || await canReuse(); } catch { /* Older worker or client. */ }
      if (current === check) enabled = ok;
    }

    // Never chain visual matches: if B points at A, C can only use A when
    // the map explicitly permits the pair C/A. Prefer exact matches first.
    function match(data,key,visual) {
      if (!enabled) return;
      try {
        const candidates = peers(key,visual);
        if (Array.isArray(candidates)) return candidates.find(other =>
          typeof other === 'string' && other !== key && data.sizes.has(other));
      } catch { /* An absent or invalid map must not break normal downloads. */ }
    }
    function scan(data,{bookId,first,last,reuse = true},onMatch,onMissing) {
      const total = last-first+1;
      // Simulate the same forward pass as save(). An earlier original in
      // this range can cover a later page. Aliases never become sources.
      const forecast = {sizes:new Map(data.sizes)};
      let saved = 0, exact = 0, visual = 0;
      for (let n=first;n<=last;n++) {
        const key = pageKey(bookId,n);
        if (present(data,key)) { saved++; continue; }
        const same = match(forecast,key,false);
        const source = same || (reuse && match(forecast,key,true));
        if (source) {
          if (same) exact++;
          else visual++;
          onMatch?.(key,source);
        } else {
          forecast.sizes.set(key,0);
          onMissing?.(n);
        }
      }
      const reused = exact+visual;
      return {total,saved,exact,visual,reused,missing:total-saved-reused};
    }
    function plan({bookId,first,last,reuse = true}) {
      requestInfo({id:'plan',title:'plan',bookId,first,last,reuse});
      return scan(state,{bookId,first,last,reuse});
    }
    function background() {
      const task = state.background;
      if (!task) return null;
      const {pending,...info} = task;
      return {...info,numbers:info.numbers.slice()};
    }
    function describe(item) {
      let done = 0, bytes = 0, reused = 0, reusedBytes = 0, ru = 0, panels = 0;
      for (let n=item.first;n<=item.last;n++) {
        const key = pageKey(item.bookId,n);
        const source = physical(state,key);
        const size = state.sizes.get(source);
        if (!size) continue;
        done++;
        if (savedPanels(state,source)) panels++;
        bytes += size;
        if (translated(item.bookId,n)) {
          ru++;
          bytes += state.sizes.get(ruKey(item.bookId,n));
        }
        if (source !== key) { reused++; reusedBytes += size; }
      }
      const total = item.last-item.first+1;
      const running = item.id === active?.id || item.id === state.background?.id;
      const {revision,retry,...info} = item;
      const error = done === total || running || retry ? '' : item.error || failures.get(item.id) || '';
      const status = done === total ? 'ready' : running ? 'downloading' : retry ? 'waiting' : error ? 'error' : 'paused';
      if (status === 'waiting') info.retry = {...retry};
      return {...info,status,done,total,bytes,reused,reusedBytes,error,ru,panels};
    }
    function snapshot() {
      const bytes = used(state);
      return {supported,ready:!!transaction,error,used:bytes,limit:maxBytes,
        available:Math.max(0,Math.min(free,maxBytes-bytes)),
        active:active?.id ?? state.background?.id ?? null,background:background(),items:state.items.map(describe)};
    }
    function notify() {
      const value = snapshot();
      for (const fn of listeners) {
        try { fn(value); } catch (err) { console.error(err); }
      }
    }
    function subscribe(fn) {
      listeners.add(fn);
      fn(snapshot());
      return () => listeners.delete(fn);
    }
    async function space(keepReserve = false) {
      try {
        const report = await estimate?.();
        if (Number.isFinite(report?.quota) && Number.isFinite(report.usage)) {
          const bytes = Math.max(0,report.quota-report.usage-reserve);
          free = keepReserve ? Math.min(free,bytes) : bytes;
        }
      } catch { /* The byte limit still applies without a storage estimate. */ }
    }
    async function refresh() {
      if (!transaction || active) return checkSupport();
      const [current] = await Promise.all([transaction(),checkSupport()]);
      if (!active) {
        state = current;
        await space();
        notify();
      }
    }
    const ready = (async () => {
      try {
        if (!supported) throw new DownloadError(unavailable);
        const db = await start();
        [state] = await Promise.all([db(),space(),checkSupport()]);
        transaction = db;
        return true;
      } catch (err) {
        error = message(err,'Не удалось подготовить загрузки. Проверь доступ к хранилищу и обнови страницу.');
        return false;
      } finally { notify(); }
    })();
    async function commit(change,after) {
      state = await transaction(change);
      after?.();
      notify();
    }
    // Both download paths reserve the exact same item in a read/write
    // transaction. Another tab can have changed the library since the preview.
    function reserveItem(data,item,existing,retryToken,revision) {
      const previous = data.items.find(x => x.id === item.id);
      // Check and consume in one IDB transaction. An old timer must never
      // re-create an item removed by the user or take a newer reservation.
      if (retryToken !== undefined && (!retryToken || previous?.retry?.token !== retryToken)) return;
      if (data.background) throw new DownloadError(busy);
      const attempt = retryToken ? previous.retry.attempt : 0;
      if (!previous) {
        if (existing?.(data.items) || (item.issueId && data.items.some(x => x.issueId === item.issueId))) return;
        item.reuse ??= true;
        data.items.push({...item,revision});
      } else {
        if (previous.bookId !== item.bookId || previous.first !== item.first || previous.last !== item.last) {
          throw new DownloadError('Для этого издания уже выбраны другие страницы.');
        }
        // An old partial download has not opted into visual substitutions.
        if (retryToken === undefined && item.reuse !== undefined) previous.reuse = item.reuse;
        item.reuse = previous.reuse ?? false;
        previous.revision = revision;
        delete previous.retry;
        delete previous.error;
        delete previous.cancelled;
      }
      return {attempt,created:!previous};
    }

    async function pauseRetry(id,retryToken,reason = '') {
      if (!retryToken || !await ready) return false;
      let changed = false;
      await commit(data => {
        const entry = data.items.find(x => x.id === id);
        if (entry?.retry?.token !== retryToken) return;
        delete entry.retry;
        if (reason) entry.error = String(reason).slice(0,250);
        failures.delete(id);
        changed = true;
      });
      if (changed) announce?.();
      return changed;
    }

    function storePage(data,pages,key,blob) {
      if (used(data)+blob.size > maxBytes || blob.size > free) throw new DownloadError(noSpace);
      pages.put(blob,key);
      data.aliases?.delete(key);
      data.sizes.set(key,blob.size);
      (data.panelPages ??= new Map()).set(key,{token:nonce(),sha256:originalHashes.get(blob)});
    }

    // A layout belongs to the bytes displayed by the reader. A visual
    // alias uses the source page, even after its original range is removed.
    function savedPanels(data,key) {
      const record = data.panelPages?.get(key);
      if (record?.version===panelVersion && sha256(record.hash) &&
          (!record.sha256 || record.sha256===record.hash)) return record.panels;
    }
    function targetFor(data,key) {
      if (!key || !data.sizes.has(key) || key.startsWith('ru:')) return;
      const [bookId,n] = key.split('/');
      const record = data.panelPages?.get(key);
      // Older downloads have no original hash. Their first re-download
      // always replaces this sentinel, including identical-length images.
      return {bookId,page:+n,token:record?.token ?? 'legacy:'+key,sha256:record?.sha256};
    }
    function panelTarget(bookId,n) {
      return targetFor(state,physical(state,pageKey(bookId,n)));
    }
    function pagePanels(bookId,n) {
      const key = physical(state,pageKey(bookId,n));
      if (key && state.sizes.has(key)) return validatePanels(savedPanels(state,key));
    }
    function missingPanels() {
      const missing = [];
      for (const key of state.sizes.keys()) {
        if (key.startsWith('ru:') || savedPanels(state,key)) continue;
        missing.push(targetFor(state,key));
      }
      return missing;
    }
    async function storePagePanels(target,response,replace = false) {
      const panels = validatePanels(response?.panels);
      if (!target || !panels || response.version!==panelVersion || !sha256(response.sha256)) return false;
      const {bookId,page,token} = target;
      const key = pageKey(bookId,page);
      const hash = response.sha256;
      if (!await ready) return false;
      let saved = false;
      await commit(data => {
        const current = targetFor(data,key);
        if (!current || current.token!==token || (current.sha256 && current.sha256!==hash) ||
            (!replace && savedPanels(data,key))) return;
        (data.panelPages ??= new Map()).set(key,{token,sha256:current.sha256,hash,version:panelVersion,panels});
        saved = true;
      });
      if (saved) announce?.();
      return saved;
    }

    // Translations belong to the requested edition, never to a visual alias.
    // Re-check ownership atomically: a late response must not undo removal.
    const translationRevision = (bookId,n) => state.revisions?.get(ruKey(bookId,n));
    const translationDialogues = (bookId,n) => state.dialogues?.get(ruKey(bookId,n));
    const pageDialogues = (bookId,n) => state.dialogues?.get(pageKey(bookId,n));
    async function storePageDialogues(bookId,n,boxes,token) {
      const key = pageKey(bookId,n);
      if (!await ready || !has(bookId,n)) return;
      await commit(data => {
        if (token && targetFor(data,physical(data,key))?.token!==token) return;
        if (present(data,key) && data.items.some(item =>
          item.bookId===bookId && item.first<=n && n<=item.last)) {
          (data.dialogues ??= new Map()).set(key,boxes);
        }
      });
    }
    async function storeTranslation(bookId,n,response,revision,token,signal) {
      if (!await ready || !has(bookId,n) || signal?.aborted) return;
      const previous = translationRevision(bookId,n);
      if (translated(bookId,n) && (!revision || previous===revision)) return;
      let blob;
      try { blob = await decode(response,n,revision,signal); }
      catch (error) {
        // Ошибка содержимого одного JPEG не должна прерывать запись остальных переводов.
        if (error instanceof DownloadError && !(error instanceof NetworkError)) error.code = 'PAGE';
        throw error;
      }
      if (signal?.aborted) return;
      const boxes = readDialogues(response);
      await space();
      let added = 0, saved = false;
      await commit((data,pages) => {
        if (signal?.aborted) return;
        const key = ruKey(bookId,n);
        if (token && targetFor(data,physical(data,pageKey(bookId,n)))?.token!==token) return;
        if ((data.sizes.has(key) && !revision) || data.revisions?.get(key)!==previous ||
            !present(data,pageKey(bookId,n)) ||
            !data.items.some(x => x.bookId === bookId && n >= x.first && n <= x.last)) return;
        added = blob.size-(data.sizes.get(key) || 0);
        if (used(data)+added>maxBytes || added>free) throw new DownloadError(noSpace);
        pages.put(blob,key);
        data.sizes.set(key,blob.size);
        if (revision) (data.revisions ??= new Map()).set(key,revision);
        if (boxes) (data.dialogues ??= new Map()).set(key,boxes);
        else data.dialogues?.delete(key);
        saved = true;
      },() => { free -= added; });
      if (saved) {
        announce?.();
        return blob;
      }
    }

    async function beginBackground(input,existing,token,retryToken,onReserved,shouldStart) {
      const item = requestInfo(input);
      if (!await ready) throw new Error(error);
      if (active) throw new DownloadError(busy);
      if (typeof token !== 'string' || !/^panel-books-[a-zA-Z0-9-]{1,100}$/.test(token)) {
        throw new DownloadError('Неверный идентификатор загрузки.');
      }
      const run = async () => {
        await Promise.all([checkSupport(),space()]);
        failures.delete(item.id);
        let reservation;
        await commit(data => {
          if (shouldStart?.()===false) return;
          reservation = reserveItem(data,item,existing,retryToken,token);
          if (!reservation) return;
          // Create references to existing sources immediately. Within a batch
          // defer links until the source blob itself is durably written.
          const pending = new Map(), numbers = [];
          scan(data,item,(key,source) => {
            if (data.sizes.has(source)) (data.aliases ??= new Map()).set(key,source);
            else {
              if (!pending.has(source)) pending.set(source,[]);
              pending.get(source).push(key);
            }
          },n => numbers.push(n));
          if (!numbers.length) return;
          if (used(data) >= maxBytes || free <= 0) throw Object.assign(new DownloadError(noSpace),{code:'STORAGE'});
          const startedAt = Date.now();
          data.background = {...item,token,numbers,pending,startedAt,updatedAt:startedAt,
            attempt:reservation.attempt,...(shouldStart && {managed:true})};
        });
        if (reservation?.created && onReserved) Promise.resolve().then(()=>onReserved(item)).catch(()=>{});
        if (state.background?.token === token) cover?.(item.bookId);
        announce?.();
        return state.background?.token === token ? background() : null;
      };
      try { return await (exclusive ? exclusive(run) : run()); }
      catch (err) {
        if (err?.name === 'QuotaExceededError') throw Object.assign(new DownloadError(noSpace),{code:'STORAGE'});
        throw err;
      }
    }

    async function prepareBackground(token,n,response,signal) {
      if (!token || !await ready) return false;
      if (state.background?.token !== token) await refresh();
      const task = state.background;
      if (task?.token !== token || !task.numbers.includes(n) || has(task.bookId,n)) return false;
      const key = pageKey(task.bookId,n);
      let blob;
      try { blob = await decode(response,n,undefined,signal); }
      catch (err) {
        const invalid = new DownloadError(message(err,'Повреждена страница '+n+'.'));
        invalid.code = 'PAGE';
        throw invalid;
      }
      return () => commitBackground(token,n,key,blob);
    }

    async function storeBackground(token,n,response) {
      const write = await prepareBackground(token,n,response);
      return write && write();
    }

    async function commitBackground(token,n,key,blob) {
      let added = 0;
      try {
        await space();
        await commit((data,pages) => {
          const current = data.background;
          if (current?.token !== token || !current.numbers.includes(n) ||
              !data.items.some(x => x.id === current.id) || present(data,key)) return;
          storePage(data,pages,key,blob);
          for (const target of current.pending.get(key) || []) {
            if (!present(data,target)) (data.aliases ??= new Map()).set(target,key);
          }
          current.pending.delete(key);
          current.updatedAt = Date.now();
          added = blob.size;
        },() => { free -= added; });
      } catch (err) {
        const failure = new DownloadError(message(err,'Не удалось сохранить загрузку.'));
        failure.code = 'STORAGE';
        throw failure;
      }
      return !!added;
    }

    // The browser may report failure just before or after a user presses
    // Pause. Serialize both decisions without discarding received pages.
    async function requestPause(token) {
      if (!token || !await ready) return false;
      let changed = false;
      await commit(data => {
        if (data.background?.token === token) {
          data.background.pauseRequested = true;
        } else {
          const entry = data.items.find(x => x.revision === token && x.retry);
          if (!entry) return;
          delete entry.retry;
          failures.delete(entry.id);
        }
        changed = true;
      });
      if (changed) announce?.();
      return changed;
    }

    async function finishBackground(token,reason = '',retry = false,cancelled = false) {
      if (!token || !await ready) return false;
      let changed = false;
      await commit(data => {
        if (data.background?.token !== token) return;
        const entry = data.items.find(x => x.id === data.background.id);
        if (entry && !data.background.pauseRequested &&
            data.background.numbers.some(n => !present(data,pageKey(entry.bookId,n)))) {
          if (retry) waitForNetwork(entry,data.background.attempt || 0);
          else if (reason) {
            entry.error = String(reason).slice(0,250);
            if (cancelled && data.background.managed) entry.cancelled = true;
          }
        }
        delete data.background;
        changed = true;
      });
      if (changed) announce?.();
      return changed;
    }

    async function save(item,signal,existing,retryToken,revision,onReserved,shouldStart) {
      let reservation;
      await checkSupport();
      if (signal.aborted) return;
      await commit(data => {
        if (!signal.aborted && shouldStart?.()!==false)
          reservation = reserveItem(data,item,existing,retryToken,revision);
      });
      if (!reservation) return false;
      // Only the tab which created the range may start its optional work.
      // A slow or unavailable translation server must never delay the JPEGs.
      if (reservation.created && onReserved && !signal.aborted) {
        Promise.resolve().then(() => onReserved(item,signal)).catch(() => {});
      }
      await space();
      if (!signal.aborted) cover?.(item.bookId,signal);
      function ensureActive(data) {
        if (data.background) throw new DownloadError(busy);
        if (!data.items.some(x => x.id === item.id && x.revision === revision && x.bookId === item.bookId &&
          x.first === item.first && x.last === item.last)) throw new DownloadError('Загрузка удалена.');
      }
      function link(data,key) {
        const peer = match(data,key,false) || (item.reuse && match(data,key,true));
        if (!peer) return false;
        (data.aliases ??= new Map()).set(key,peer);
        return true;
      }
      const numbers = [];
      scan(state,item,null,n=>numbers.push(n));
      const queue = prefetch(numbers,(n,request)=>load(item.bookId,n,request),signal);
      let written = 0;
      try {
        for (let n=item.first;n<=item.last;n++) {
          if (signal.aborted) return;
          const key = pageKey(item.bookId,n);
          if (present(state,key)) continue;
          if (match(state,key,false) || (item.reuse && match(state,key,true))) {
            await commit(data => {
              if (signal.aborted || present(data,key)) return;
              ensureActive(data);
              link(data,key);
            });
            if (signal.aborted) return;
            if (present(state,key)) continue;
          }
          if (free <= 0 || used(state) >= maxBytes) throw new DownloadError(noSpace);
          let blob;
          try { blob = await queue.take(n); }
          catch (err) {
            if (signal.aborted) return;
            // Only a failed network read can opt an item into automatic retries.
            // Quota, compression, metadata and user errors remain manual.
            if (!(err instanceof NetworkError || err instanceof TypeError ||
                err?.name === 'NetworkError' || err?.name === 'TimeoutError')) throw err;
            await commit(data => {
              const entry = data.items.find(x => x.id === item.id);
              if (!signal.aborted && entry?.revision === revision) waitForNetwork(entry,reservation.attempt);
            });
            throw new NetworkError();
          }
          if (signal.aborted) return;
          let added = 0;
          await commit((data,pages) => {
            if (signal.aborted || present(data,key)) return;
            ensureActive(data);
            if (link(data,key)) return;
            storePage(data,pages,key,blob);
            added = blob.size;
          },() => { free -= added; });
          if (++written % 10 === 0) await space(true);
        }
      } finally { queue.stop(); }
      return true;
    }
    async function download(input,existing,retryToken,onReserved,shouldStart) {
      const item = requestInfo(input);
      if (!await ready) throw new Error(error);
      if (active) throw new Error(busy);
      const controller = new AbortController();
      const revision = nonce();
      let finish;
      const finished = new Promise(resolve => { finish = resolve; });
      active = {id:item.id,controller,finished};
      failures.delete(item.id);
      notify();
      try {
        const run = () => save(item,controller.signal,existing,retryToken,revision,onReserved,shouldStart);
        return await (exclusive ? exclusive(run) : run());
      } catch (err) {
        const entry = state.items.find(x => x.id === item.id && x.revision === revision);
        if (controller.signal.aborted) {
          // A pause may race the final network-error transaction.
          if (entry?.retry) await pauseRetry(item.id,entry.retry.token);
          return;
        }
        const reason = message(err,'Загрузка прервалась. Проверь соединение и продолжи.');
        if (entry && !(err instanceof NetworkError)) {
          // Do not turn a permanent error into a resumable partial arc on
          // the next launch. If metadata itself is full, keep the local error.
          try {
            await commit(data => {
              const current = data.items.find(x => x.id === item.id);
              if (!controller.signal.aborted && current?.revision === revision) current.error = reason;
            });
          } catch { failures.set(item.id,reason); }
        }
        throw new Error(reason);
      } finally {
        active = null;
        finish();
        notify();
        announce?.();
      }
    }
    function cancel(id) {
      if (active && id === active.id) active.controller.abort();
    }
    // Saving a full arc pins even a previously automatic issue. A later
    // smart cleanup in this or another tab must leave this range alone.
    async function pinArc(ids) {
      if (!await ready) throw new Error(error);
      await commit(data => {
        for (const item of data.items) {
          if (!item.smart || !ids.has(item.issueId)) continue;
          delete item.smart;
          item.arc = true;
        }
      });
      announce?.();
    }
    async function remove(id,smartIssueId) {
      if (!await ready) throw new Error(error);
      if (smartIssueId && active) return;
      if (active && active.id === id) {
        cancel(id);
        await active.finished;
      }
      try {
        let released = 0;
        await commit((data,pages) => {
          const item = data.items.find(x => x.id === id);
          if (!item) return;
          // A manual download can replace this range in a different tab.
          if (smartIssueId && (!item.smart || item.issueId !== smartIssueId || data.background)) return;
          if (data.background?.id === id) delete data.background;
          data.items = data.items.filter(x => x.id !== id);
          const retained = data.items.filter(x => x.bookId === item.bookId);
          const candidates = new Set();
          for (let n=item.first;n<=item.last;n++) {
            if (retained.some(x => n >= x.first && n <= x.last)) continue;
            const key = pageKey(item.bookId,n);
            const translation = ruKey(item.bookId,n);
            data.dialogues?.delete(key);
            if (data.sizes.has(translation)) {
              released += data.sizes.get(translation);
              data.sizes.delete(translation);
              data.revisions?.delete(translation);
              data.dialogues?.delete(translation);
              pages.delete(translation);
            }
            const source = physical(data,key);
            if (source) candidates.add(source);
            data.aliases?.delete(key);
          }
          // Keep the source at its original physical key until both direct
          // ranges and the last alias have gone. Never sweep unrelated blobs.
          const referenced = new Set(data.aliases?.values());
          for (const key of candidates) {
            if (referenced.has(key) || !data.sizes.has(key)) continue;
            const [bookId,n] = key.split('/');
            if (data.items.some(x => x.bookId === bookId && +n >= x.first && +n <= x.last)) continue;
            released += data.sizes.get(key);
            data.sizes.delete(key);
            data.panelPages?.delete(key);
            pages.delete(key);
          }
        },() => { free += released; });
        failures.delete(id);
        await space();
        notify();
        announce?.();
      } catch (err) {
        throw new Error(message(err,'Не удалось удалить загрузку.'));
      }
    }
    return {ready,snapshot,subscribe,download,cancel,pauseRetry,remove,has,refresh,plan,pinArc,coverURL:id => coverURL(id,coverIndex),prefetch,
      translated,translationRevision,translationDialogues,readDialogues,storeTranslation,
      validateDialogues,pageDialogues,storePageDialogues,
      panelVersion,validatePanels,panelTarget,pagePanels,missingPanels,storePagePanels,
      background,beginBackground,prepareBackground,storeBackground,requestPause,finishBackground};
  }

  if (typeof module !== 'undefined') {
    module.exports = {create,compress,loadPage,decodePage,prefetch};
    return;
  }
  const nav = root.navigator;
  const exclusive = run => nav.locks ? nav.locks.request(database,{ifAvailable:true},lock => {
    if (!lock) throw new DownloadError(busy);
    return run();
  }) : run();
  if (!root.document) {
    // Loading the worker to serve an ordinary request must not open IndexedDB.
    let panel;
    Object.defineProperty(root,'PanelOffline',{get() {
      return panel ??= create({start:storage,estimate:() => nav.storage?.estimate?.(),exclusive});
    }});
    return;
  }
  const supported = !!(root.isSecureContext && nav.serviceWorker && root.indexedDB && root.caches);
  let updates;
  // An old UI can delete a blob without checking references in another
  // volume. Only create links once all Panel tabs understand this protocol.
  if (supported) nav.serviceWorker.addEventListener('message',event => {
    if (event.data === 'panel:aliases:client-v1') event.ports[0]?.postMessage(true);
  });
  function canReuse() {
    const worker = nav.serviceWorker.controller;
    if (!worker) return false;
    return new Promise(resolve => {
      const {port1,port2} = new MessageChannel();
      const timeout = setTimeout(() => finish(false),1000);
      function finish(ok) {
        clearTimeout(timeout);
        port1.close();
        resolve(ok && worker === nav.serviceWorker.controller);
      }
      port1.onmessage = event => finish(event.data === true);
      try { worker.postMessage('panel:aliases:check-v1',[port2]); }
      catch { finish(false); }
    });
  }
  async function start() {
    const sw = nav.serviceWorker;
    const registration = sw.register('sw.js',{updateViaCache:'none'});
    if (sw.controller) {
      // Updates may fail while offline. The installed worker is still usable.
      registration.catch(() => {});
    } else {
      let timer;
      try {
        await Promise.race([
          registration.then(() => sw.ready),
          new Promise((_,reject) => {timer = setTimeout(reject,20000);})
        ]);
      } finally { clearTimeout(timer); }
    }
    return storage();
  }
  const panel = root.PanelOffline = create({
    supported,start,canReuse,estimate:() => nav.storage?.estimate?.(),
    exclusive,
    // The worker caches this small thumbnail separately from numbered pages.
    cover:(id,signal) => fetch(coverURL(id),{signal,redirect:'error'}).catch(() => {}),
    announce:() => updates?.postMessage('changed')
  });
  const refresh = () => panel.refresh().catch(() => {});
  if (supported) {
    nav.serviceWorker.addEventListener('controllerchange',refresh);
    root.addEventListener('pageshow',refresh);
    root.addEventListener('focus',refresh);
    if (root.BroadcastChannel) {
      updates = new BroadcastChannel(database);
      updates.onmessage = refresh;
    }
  }
})(globalThis);
