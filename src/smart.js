import { $ } from './dom.js';
import { notify } from './app.js';
import { bestCopy } from './editions.js';
import { issueChoice } from './downloads.js';

// Arc membership and reading position come from the canonical tree, never the
// visible search results. A full-arc request always wins over a smart window.
(function (root) {
  'use strict';
  function plan(arcs,read,copy,items,choice,open,previous) {
    const pinned = new Set(), managed = new Set();
    for (const arc of arcs) {
      const ids = arc.mode === 'all' ? pinned : managed;
      for (const issue of arc.books) ids.add(String(issue.id));
    }
    const promote = new Set(items.filter(i => i.smart && pinned.has(i.issueId)).map(i => i.issueId));
    const remove = items.filter(i => i.smart && managed.has(i.issueId) && !pinned.has(i.issueId) &&
      !open(i) && read({id:i.issueId}));
    const start = arcs.findIndex(arc => arc.key === previous)+1;
    const pending = new Set(), windowIds = new Set(), windows = new Map();
    let cancelled;
    const groups = [...arcs.slice(start),...arcs.slice(0,start)].map(arc => {
      const smart = arc.mode === 'smart';
      const seen = new Set(), jobs = [], ranges = [];
      if (smart) windows.set(arc.key,ranges);
      for (const issue of arc.books.slice(smart ? Math.max(0,arc.cursor || 0) : 0)) {
        const id = String(issue.id);
        if (seen.has(id) || (smart && read(issue))) continue;
        const source = copy(id);
        if (!source) continue;
        seen.add(id);
        if (smart && !pinned.has(id)) {
          windowIds.add(id);
          ranges.push({issueId:id,bookId:source.book.id,first:source.page,last:source.last});
        }
        const existing = choice(id,items);
        if (existing?.cancelled && existing.status==='error') cancelled ??= existing;
        if (!pending.has(id) && (!existing || ((existing.smart || existing.arc) &&
            existing.status !== 'ready' && existing.status !== 'error'))) {
          const {book,page:first,last} = source;
          pending.add(id);
          const item = existing || {id:book.id+':'+first+'-'+last,bookId:book.id,
            first,last,title:issue.title,issueId:id,reuse:false,...(pinned.has(id) ? {arc:true} : {smart:true})};
          jobs.push({item,key:arc.key,title:arc.title});
        }
        if (smart && seen.size === 5) break;
      }
      return jobs;
    });
    // Rotate the starting arc after each transfer, even when the previous
    // transfer exhausted one group or satisfied several overlapping groups.
    if (cancelled) {
      windowIds.clear();
      windows.clear();
    }
    const next = cancelled ? undefined : groups.find(jobs => jobs.length)?.[0];
    return {remove,promote,next,remaining:pending.size,windowIds,windows,pinned,cancelled};
  }
  if (typeof module !== 'undefined') {
    module.exports = {plan};
    return;
  }
  const store = root.PanelOffline;
  const status = $('#smartStatus'), pauseButton = $('#smartPause'), resumeButton = $('#smartResume');
  if (!store || !status || !root.PanelDownloads) return;
  const key = 'panel-arcs-paused-v1';
  let running = false, timer, active, dirty = false, loaded = false, paused = false, previous;
  function restore() {
    try { paused = localStorage.getItem(key) === '1'; } catch {}
  }
  function setPaused(value) {
    paused = value;
    try { localStorage.setItem(key,value ? '1' : '0'); }
    catch { notify('Настройки загрузок действуют до закрытия страницы.'); }
    refresh();
    if (!paused) root.PanelTranslations?.refresh?.();
  }
  function open(item) {
    const reader = $('#reader');
    if (reader.hidden) return false;
    // Dragging the slider previews a page but does not turn it until release.
    const book = reader.dataset?.bookId ?? location.hash.split('/')[1];
    const page = Number(reader.dataset?.page ?? $('#seek').value);
    return book === item.bookId && page >= item.first && page <= item.last;
  }
  const queues = () => root.PanelArcs?.queues() || [];
  const backgroundStatus = job => job.title+' · В фоне только этот выпуск. Для следующих оставь Panel открытым.';
  function refresh() {
    clearTimeout(timer);
    if (!loaded) return;
    const arcs = queues();
    if (pauseButton) pauseButton.hidden = !arcs.length || paused;
    if (resumeButton) resumeButton.hidden = !arcs.length || !paused;
    if (running) dirty = true;
    const job = store.background?.();
    if (active || job?.managed) {
      // The settings can change while Chrome is reserving a transfer or after
      // a reload. Only stop a managed issue, never a manually resumed copy.
      const {windowIds,pinned} = plan(arcs,root.smartIsRead,bestCopy,store.snapshot().items,issueChoice,open);
      const wanted = item => !paused && (pinned.has(item.issueId) || windowIds.has(item.issueId));
      if (active && !wanted(active.item)) {
        active.cancelled = true;
        store.cancel(active.item.id);
      }
      if (job?.managed && !wanted(job)) {
        root.PanelTransfers.stop(job.id).catch(error => notify(error.message));
      }
    }
    if (!arcs.length || paused) {
      status.textContent = arcs.length ? 'Загрузка арок приостановлена.' : '';
      return;
    }
    if (!running) timer = setTimeout(run,250);
  }
  async function run(retryToken) {
    if (running) return;
    running = true;
    dirty = false;
    try {
      if (!await store.ready) return;
      while (!paused && !dirty) {
        const state = store.snapshot();
        if (state.active) {
          status.textContent = state.background?.managed ? backgroundStatus(state.background) : 'Ждём завершения загрузки.';
          return;
        }
        const arcs = queues();
        if (!arcs.length) return;
        const {remove,promote,next,remaining,cancelled} = plan(arcs,root.smartIsRead,bestCopy,state.items,issueChoice,open,previous);
        if (cancelled) {
          status.textContent = 'Загрузка арок остановлена. Нажми «Продолжить» у выпуска «'+cancelled.title+'».';
          return;
        }
        if (promote.size) {
          await store.pinArc(promote);
          continue;
        }
        for (const item of remove) {
          if (paused || dirty) return;
          if (!open(item)) await store.remove(item.id,item.issueId);
        }
        if (paused || dirty) return;
        if (!next) {
          status.textContent = 'Очередь арок обновлена.';
          return;
        }
        const {item} = next;
        if (item.status === 'waiting' && item.retry.token !== retryToken) {
          status.textContent = 'Продолжим после подключения к библиотеке.';
          root.dispatchEvent(new Event('panel:retry-arc'));
          return;
        }
        if (retryToken && item.retry?.token !== retryToken) return;
        if (!navigator.onLine || (!retryToken && root.PanelDownloads.offline)) {
          status.textContent = 'Продолжим после подключения к библиотеке.';
          return;
        }
        status.textContent = next.title+' · '+item.title+' · Осталось '+remaining;
        active = next;
        const translate = item.smart && !item.status && root.PanelTranslations
          ? (entry,signal) => root.PanelTranslations.smart(entry,signal,() =>
              !next.cancelled && windowIds().has(item.issueId))
          : undefined;
        const start = root.PanelTransfers?.start || store.download;
        await start(item,items => issueChoice(item.issueId,items),retryToken,translate,
          () => !paused && !next.cancelled);
        if (next.cancelled) return;
        previous = next.key;
        retryToken = undefined;
        active = null;
        const updated = store.snapshot();
        if (updated.background?.managed) status.textContent = backgroundStatus(updated.background);
        if (updated.items.find(i => i.id === item.id)?.status !== 'ready') return;
      }
    } catch (error) {
      if (!paused && store.snapshot().items.some(i => i.id === active?.item.id && i.retry)) {
        status.textContent = 'Продолжим после подключения к библиотеке.';
        root.dispatchEvent(new Event('panel:retry-arc'));
      } else if (!paused) status.textContent = error.message;
      dirty = false;
    } finally {
      active = null;
      running = false;
      if (dirty) refresh();
    }
  }
  function pause() { setPaused(true); }
  function resume() { setPaused(false); }
  // Only resume a managed issue if it is still next in an enabled arc.
  // A worker has no access to the user's arc settings in localStorage.
  function canRetry(item) {
    if (paused || !loaded) return false;
    const {next} = plan(queues(),root.smartIsRead,bestCopy,store.snapshot().items,issueChoice,open,previous);
    return next?.item.id === item.id;
  }
  function currentPlan() {
    if (!paused && loaded)
      return plan(queues(),root.smartIsRead,bestCopy,store.snapshot().items,issueChoice,open,previous);
  }
  const windowIds = () => currentPlan()?.windowIds ?? new Set();
  const readingWindow = key => currentPlan()?.windows.get(key) ?? [];
  root.PanelSmart = {refresh,pause,resume,canRetry,windowIds,readingWindow,retry:run,libraryReady() {
    loaded = true;
    refresh();
    root.PanelTranslations?.refresh?.();
  }};
  restore();
  if (pauseButton) pauseButton.onclick = pause;
  if (resumeButton) resumeButton.onclick = resume;
  root.addEventListener('storage',event => {
    if (event.key === key || event.key === null) { restore(); refresh(); }
  });
  root.addEventListener('online',refresh);
  root.addEventListener('pageshow',refresh);
  root.addEventListener('panel:arcs',refresh);
  root.addEventListener('panel:downloads',() => { if (!running) refresh(); });
  let busy = false;
  store.subscribe(state => {
    if (busy && !state.active && !running) refresh();
    busy = !!state.active;
  });
})(globalThis);
