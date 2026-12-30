// Only the visible reader and new smart issues may submit translation jobs.
// Offline catch-up is strictly read-only, even for old download metadata.
(function(root) {
  'use strict';
  const endpoint = '/api/translation';
  const causes = new Map([
    ['auth','Ошибка авторизации DeepL'], ['quota','Лимит DeepL исчерпан'],
    ['unavailable','Сервис перевода недоступен'], ['invalid','Не удалось прочитать оригинал'],
    ['too_large','Превышен допустимый размер'], ['interrupted','Обработка прервана'],
    ['missing','Нет готового файла'], ['no_text','Не удалось распознать текст'],
    ['processing','Ошибка обработки страницы'], ['network','Сбой связи с сервисом перевода'],
    ['rate_limit','Слишком много запросов'], ['temporary','Временный отказ сервиса перевода'],
    ['bad_response','Некорректный ответ сервиса перевода']
  ]);
  const numbers = pages => pages.slice(0,3).join(', ')+(pages.length>3 ? ' и ещё '+(pages.length-3) : '');
  const prefetch = typeof module !== 'undefined' ? require('./offline.js').prefetch : root.PanelOffline.prefetch;
  const path = (id,n) => endpoint+'/'+id+'/'+n+'.jpg';
  const post = data => ({method:'POST',headers:{'X-Panel':'1','Content-Type':'application/json'},
    body:JSON.stringify(data)});
  function create(store,env) {
    const messages = new Map();
    // Оригиналы могут сохраниться после опроса. При показе учитываем текущий состав IndexedDB.
    function details(id) {
      const report = messages.get(id);
      if (!report) return {};
      const {bookId,ready,failed=[],failureReasons,skipped=[],pending,warning} = report;
      const missing = n => store.has(bookId,n) && !store.translated(bookId,n);
      const errors = failed.filter(missing);
      const files = skipped.filter(missing);
      const parts = pending ? ['Готовим перевод'] : [];
      if (errors.length) {
        parts.push('Ошибка перевода на стр. '+numbers(errors));
        for (const n of errors.slice(0,3)) {
          const reason = causes.get(failureReasons?.[n]);
          if (reason) parts.push('Стр. '+n+' — '+reason);
        }
      }
      if (files.length) parts.push('Не удалось скачать перевод стр. '+numbers(files));
      if (warning) parts.push(warning);
      const page = errors[0] ?? files[0];
      return {text:parts.join(' · '),...(page && {page,ready})};
    }
    function message(id,report) {
      const previous = details(id);
      messages.set(id,report);
      const next = details(id);
      if (previous.text!==next.text || previous.page!==next.page || previous.ready!==next.ready)
        env.dispatchEvent(new Event('panel:translation-status'));
    }
    const controls = new Map();
    let controlVersion = 0;
    const confirmResume = title => env.confirm('Возобновить перевод всей книги «'+title+'» на плате для всех устройств? Это может израсходовать символы DeepL.');
    const confirmRetry = () => env.confirm('Повторить перевод после ошибки? Это может повторно израсходовать лимит символов DeepL.');
    const unavailable = () => env.navigator.onLine === false || env.PanelDownloads?.offline;
    const request = (url,options) => env.fetch(url,{redirect:'error',cache:'no-store',
      signal:AbortSignal.timeout(20000),...options});
    function updateControl(id,paused) {
      if (controls.get(id) === paused) return;
      if (paused === undefined) controls.delete(id);
      else controls.set(id,paused);
      env.dispatchEvent(new Event('panel:translation-status'));
    }
    async function setPaused(id,paused) {
      const response = await request(endpoint,post({id,paused}));
      if (!response.ok) throw Error();
      const data = await response.json();
      if (!Array.isArray(data.ready) || !!data.paused!==paused) throw Error();
      controlVersion++;
      updateControl(id,paused);
      refresh(0,true);
    }
    async function check(id,page,signal) {
      const response = await request(endpoint+'/'+id,{signal});
      if (!response.ok) throw Error();
      const data = await response.json();
      if (data.paused && !data.ready.includes(page)) return 'paused';
      return ['ready','pending','failed'].find(key => data[key].includes(page));
    }
    async function readImage(response) {
      return {blob:await response.blob(),dialogues:store.readDialogues(response)};
    }
    async function image(id,page,signal) {
      const response = await request(path(id,page),{signal});
      if (!response.ok) throw Error();
      return readImage(response);
    }
    async function queue(id,page,signal,retry = false) {
      const response = await request(endpoint,{...post({id,page,...(retry && {retry:true})}),signal});
      if (response.status === 202) return 'pending';
      if (response.status === 409) return 'paused';
      if (response.status === 429) return 'busy';
      if (response.status === 503) return (await response.json()).status;
      if (response.status !== 200 || !/^image\/jpeg\b/i.test(response.headers.get('Content-Type'))) return 'failed';
      return readImage(response);
    }

    // The current rolling window can also catch up on reconnect. Never
    // submit from a stored smart flag alone or retry an ambiguous charge.
    const submitting = new Set();
    let smartLayout;
    function setSmartLayout(load) { smartLayout = load; }
    async function smart(item,signal,selected,knownStatus) {
      if (submitting.has(item.id)) return;
      submitting.add(item.id);
      try { await submitSmart(item,signal,selected,knownStatus); }
      finally { submitting.delete(item.id); }
    }
    async function submitSmart(item,signal,selected,knownStatus) {
      if (!item.smart || item.arc || signal?.aborted || unavailable() || env.document?.hidden ||
          (!knownStatus && !selected())) return;
      const {id,bookId,first,last} = item;
      const direct = !knownStatus;
      if (!knownStatus) {
        const response = await request(endpoint+'/'+bookId,{signal:AbortSignal.timeout(2500)});
        if (!response.ok) return;
        knownStatus = await response.json();
      }
      if (knownStatus.paused) return;
      const {ready,pending,failed} = knownStatus;
      if (![ready,pending,failed].every(Array.isArray)) return;
      const reviewed = smartLayout && await smartLayout(bookId);
      if (smartLayout && !reviewed) return;
      const known = new Set([...ready,...pending,...failed]);
      const pages = [];
      for (let n=first;n<=last;n++) {
        if (!known.has(n) && !store.translated(bookId,n) && !reviewed?.(n)) pages.push(n);
      }
      if (!pages.length || signal?.aborted || unavailable() || env.document?.hidden || !selected()) return;
      const live = store.snapshot().items.find(i => i.id===id);
      if (!live?.smart || live.arc || live.issueId!==item.issueId || live.bookId!==bookId ||
          live.first!==first || live.last!==last || !['downloading','ready'].includes(live.status)) return;
      if (pages.length) {
        const batch = await request(endpoint,post({id:bookId,pages,intent:'smart'}));
        if (!batch.ok) return;
        const update = await batch.json();
        for (const key of ['ready','pending','failed']) knownStatus[key].push(...update[key]);
        if (direct) refresh(0);
      }
    }

    // Keep the dwell deadline across page turns inside one issue. Loading a
    // prefetched image, a remote bookmark or a hidden page is not reading it.
    let reading, dwell;
    const visible = () => !env.document?.hidden && !env.document?.querySelector('dialog[open],#reader[hidden],#pageImage[hidden]');
    function watch(id,page,source,loaded,reviewed) {
      const first = source?.page ?? page, last = source?.last ?? page;
      if (!id || reading?.id!==id || reading.first!==first || reading.last!==last) {
        env.clearTimeout(dwell);
        reading = id ? {id,first,last} : null;
      }
      if (!reading) return;
      reading.page = page;
      reading.loaded = loaded;
      reading.reviewed = reviewed;
      resume();
    }
    function resume() {
      env.clearTimeout(dwell);
      if (!reading) return;
      if (unavailable() || !visible()) {
        reading.deadline = undefined;
        return;
      }
      if (!reading.loaded || reading.sending || reading.sent===reading.page) return;
      const now = env.performance.now();
      reading.deadline ??= now+3000;
      const issue = reading;
      dwell = env.setTimeout(() => submit(issue),issue.submitted ? 400 : Math.max(0,issue.deadline-now));
    }
    async function submit(issue) {
      if (reading!==issue || !issue.loaded || unavailable() || !visible()) return;
      issue.sending = true;
      const startedOn = issue.page;
      try {
        const {id,first,last} = issue;
        const response = await request(endpoint+'/'+id);
        if (!response.ok) return;
        const {ready,pending,failed,paused} = await response.json();
        if (paused) return;
        if (![ready,pending,failed].every(Array.isArray) || reading!==issue ||
            !issue.loaded || issue.deadline==null || unavailable() || !visible()) return;
        const current = issue.page;
        const skip = new Set([...ready,...failed]);
        const priority = !skip.has(current) && !store.translated(id,current) && !issue.reviewed?.(current);
        const pages = priority ? [current] : [];
        if (!issue.submitted) {
          for (const n of pending) skip.add(n);
          for (let n=first;n<=last;n++) {
            if (n!==current && !skip.has(n) && !store.translated(id,n) && !issue.reviewed?.(n)) pages.push(n);
          }
        }
        if (pages.length) {
          const batch = await request(endpoint,post({id,pages,intent:'reading',...(priority && {priority:current})}));
          if (!batch.ok) return;
          refresh(0);
        }
        issue.submitted = true;
        issue.sent = current;
        if (reading===issue && issue.page===current) env.dispatchEvent(new Event('panel:reader-translation'));
      } catch { /* Leave the original visible. Never auto-retry a failed charge. */ }
      finally {
        issue.sending = false;
        if (reading===issue && (issue.deadline==null || startedOn!==issue.page) && issue.sent!==issue.page) resume();
      }
    }

    // Ask only about local titles, never the entire server library.
    let checkRepairs = true;
    let fetching;
    // A live hidden tab may finish this confirmed batch of read-only requests.
    // Polling and automatic submissions still require a visible tab.
    const deferImages = () => unavailable() || store.snapshot().active;
    async function saveReady(id,owned,revision,needed,version,skipped) {
      if (!owned.size) return;
      if (deferImages() || version!==controlVersion) { checkRepairs = true; return; }
      const controller = fetching = new AbortController();
      const interrupted = () => controller.signal.aborted || version!==controlVersion || deferImages();
      // Only overlap read-only requests. Save in order so originals and the
      // remaining quota are checked against the previous committed page.
      const images = prefetch([...owned],async(n,signal)=>{
        if (interrupted() || !store.has(id,n) || !needed(n)) return;
        const hash = revision(n), previous = store.translationRevision?.(id,n);
        const image = await request(path(id,n)+(hash ? '?revision='+hash : ''),{
          signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])
        });
        if ([404,410].includes(image.status)) return {missing:true};
        if (!image.ok) throw Error();
        return {image,hash,previous};
      },controller.signal,2);
      try {
        for (const n of owned) {
          const result = await images.take(n);
          if (interrupted()) { checkRepairs = true; return; }
          if (!result || !store.has(id,n) || !needed(n)) continue;
          if (result.missing) { skipped.push(n); continue; }
          const {image,hash,previous} = result;
          if (previous!==store.translationRevision?.(id,n)) continue;
          try {
            const blob = await store.storeTranslation(id,n,image,hash,undefined,controller.signal);
            if (store.translated(id,n)) env.dispatchEvent(new CustomEvent('panel:translation-saved',{detail:{id,page:n,repair:hash && blob}}));
          } catch (error) {
            if (interrupted()) { checkRepairs = true; return; }
            if (error?.code==='PAGE') { skipped.push(n); continue; }
            return 'Не удалось сохранить перевод';
          }
        }
      } catch {
        checkRepairs = true;
        if (!interrupted()) return 'Перевод недоступен';
      } finally {
        images.stop();
        controller.abort();
        fetching = null;
      }
    }
    async function sync() {
      const version = controlVersion;
      const snapshot = store.snapshot();
      if (unavailable() || !snapshot.ready || env.document?.hidden) return;
      const books = new Map();
      for (const item of snapshot.items) {
        if (item.ru >= (item.done ?? item.total) && !checkRepairs && item.status!=='downloading') continue;
        if (!books.has(item.bookId)) books.set(item.bookId,[]);
        books.get(item.bookId).push(item);
      }
      if (!books.size) return;
      let delay = [...books.values()].some(items=>items.some(i=>i.ru<(i.done ?? i.total))) ? 60000 : undefined;
      const catalog = Object.create(null), ids = [...books.keys()];
      let disabled = false;
      for (let i=0;i<ids.length;i+=64) {
        if (unavailable() || env.document?.hidden) return;
        const response = await request(endpoint+'?ids='+ids.slice(i,i+64).join(','));
        if (!response.ok) return 60000;
        if (response.headers.get('X-Panel-Translation')==='disabled') disabled = true;
        Object.assign(catalog,await response.json());
      }
      if (version!==controlVersion) return;
      checkRepairs = false;
      const smartIds = !disabled && snapshot.items.some(i=>i.smart) && env.PanelSmart?.windowIds?.();
      for (const [id,items] of books) {
        if (unavailable() || env.document?.hidden) break;
        const owned = new Set();
        try {
          const {ready=[],pending=[],failed=[],failureReasons,revisions={},paused=false} = catalog[id] || {};
          if (version!==controlVersion) return;
          const active = pending.length || failed.length || items.some(item =>
            item.ru<item.total && (ready.length || item.ru || item.smart && !disabled && catalog[id]));
          updateControl(id,paused || (active ? false : undefined));
          const revision = n => /^[a-f0-9]{64}$/.test(revisions[n]) ? revisions[n] : undefined;
          const needed = n => !store.translated(id,n) ||
            (revision(n) && store.translationRevision(id,n)!==revision(n));
          for (const item of items) {
            if (item.ru<(item.done ?? item.total) && catalog[id] && item.smart && smartIds && smartIds.has(item.issueId) && ['downloading','ready'].includes(item.status)) {
              const selected = () => env.PanelSmart.windowIds().has(item.issueId);
              await smart(item,null,selected,catalog[id]).catch(() => {});
            }
            const inRange = n => Number.isSafeInteger(n) && n>=item.first && n<=item.last;
            const requested = n => inRange(n) && needed(n);
            const within = n => requested(n) && store.has(id,n);
            for (const n of ready) if (within(n)) owned.add(n);
            const preparing = !paused && pending.some(requested);
            if (preparing) delay = 8000;
            message(item.id,{bookId:id,pending:preparing,ready:new Set(ready.filter(inRange)).size,
              failed:[...new Set(failed.filter(inRange))].sort((a,b)=>a-b),failureReasons});
          }
          const skipped = [];
          const warning = await saveReady(id,owned,revision,needed,version,skipped);
          if (skipped.length || warning) for (const item of items) {
            const files = skipped.filter(n=>n>=item.first && n<=item.last).sort((a,b)=>a-b);
            message(item.id,{...messages.get(item.id),skipped:files,warning});
          }
        } catch {
          for (const item of items) message(item.id,{...messages.get(item.id),warning:'Перевод недоступен'});
        }
      }
      return delay;
    }
    let timer, running = false, dirty = false;
    function refresh(delay = 250,repairs = false) {
      if (fetching && deferImages()) fetching.abort();
      if (repairs) checkRepairs = true;
      clearTimeout(timer);
      if (running) { dirty = true; return; }
      timer = setTimeout(async () => {
        running = true;
        const next = await sync().catch(() => 60000);
        running = false;
        if (dirty || next) refresh(dirty ? 250 : next);
        dirty = false;
      },delay);
      timer.unref?.();
    }
    return {path,image,queue,check,confirmRetry,sync,watch,resume,smart,refresh,details,status:id => details(id).text,
      setSmartLayout,setPaused,confirmResume,paused:id => controls.get(id)};
  }
  if (typeof module !== 'undefined') { module.exports={create};return; }
  const api = root.PanelTranslations = create(root.PanelOffline,root);
  function wake(event) { api.refresh(250,event.type!=='panel:downloads' && event.type!=='panel:arcs');api.resume(); }
  for (const event of ['panel:downloads','panel:arcs','online','offline','pageshow','focus']) {
    root.addEventListener(event,wake);
  }
  root.document.addEventListener('visibilitychange',wake);
  root.document.addEventListener('close',() => api.resume(),true);
  root.PanelOffline.ready.then(() => api.refresh());
})(globalThis);
