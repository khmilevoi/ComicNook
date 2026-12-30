import { editorialLayout, createEditorialStore } from './editorial.js';
import { newXMenLayout } from './new-x-men.js';
import { paxAmericanaLayout } from './pax-americana.js';
import { weaponXLayout } from './weapon-x.js';

// Both readers and downloads request the physical JPEG. A visible reader
// can join a saved page's job, but leaving the reader must not cancel it.
function createLayoutQueue(env) {
  const store = env.PanelOffline;
  const books = new Map(), pending = new Map(), rejected = new Set(), reviewed = new Map();
  const editorial = createEditorialStore(env,()=>reviewed.clear());
  function checkedLayout(book,page,sha256) {
    return editorialLayout(book,page,sha256,editorial.get(book.id)) ?? weaponXLayout(book,page) ??
      newXMenLayout(book,page) ?? paxAmericanaLayout(book,page);
  }
  function prepare(book,page) {
    const direct = editorial.prepare(book);
    const source = store?.panelTarget?.(book.id,page)?.bookId;
    const shared = source && source!==book.id && editorial.prepare(books.get(source));
    if (direct || shared) return Promise.all([direct,shared]);
  }
  let timer, deferredToken, running = false, retryAt = 0, unavailable = false, supported = false;
  const online = () => navigator.onLine !== false && !env.PanelDownloads?.offline;
  const allowed = () => online() && !document.hidden && !navigator.connection?.saveData;
  const idOf = t => t.bookId+'/'+t.page;
  function eligible(bookId,page) {
    const book = books.get(bookId);
    if (!book || !book.local || page<1 || page>book.pages) return false;
    const hash = store?.panelTarget?.(bookId,page)?.sha256;
    const key = bookId+'/'+page+'/'+(hash || '');
    if (!reviewed.has(key)) reviewed.set(key,!!checkedLayout(book,page,hash));
    return !reviewed.get(key);
  }
  function reviewedPage(book,page) {
    const target = store?.panelTarget?.(book.id,page);
    const direct = checkedLayout(book,page,target?.sha256);
    if (direct) return direct;
    const source = books.get(target?.bookId);
    if (source && (source.id!==book.id || target.page!==page))
      return checkedLayout(source,target.page,target.sha256);
  }
  function status(item) {
    if (!item.done || (!supported && !item.panels)) return '';
    let total = 0, blocked = false;
    for (let n=item.first;n<=item.last;n++) {
      if (!eligible(item.bookId,n)) continue;
      const target = store.panelTarget(item.bookId,n);
      if (target && !eligible(target.bookId,target.page)) continue;
      total++;
      if (target && rejected.has(target.token)) blocked = true;
    }
    if (!total) return '';
    const done = Math.min(total,item.panels || 0);
    const paused = done<item.done && done<total && (blocked || unavailable || !online());
    return 'Кадры '+done+'/'+total+(paused ? ' · недоступно' : '');
  }

  async function send(target,background,signal) {
    const headers = {'Content-Type':'application/json','X-Panel':'1'};
    if (background) headers['X-Panel-Background'] = '1';
    if (target.sha256) headers['X-Panel-SHA256'] = target.sha256;
    const response = await env.fetch('/api/jev/panels',{
      method:'POST',headers,body:JSON.stringify({id:target.bookId,page:target.page}),
      redirect:'error',cache:'no-store',signal
    });
    if (signal.aborted) return;
    if (!response.ok) {
      const missing = response.status===404 && response.headers?.get('X-Panel-Missing')==='1';
      if (target.token && (missing || [400,409].includes(response.status))) {
        rejected.add(target.token);
        supported = true;
        return;
      }
      const delay = Number(response.headers?.get('Retry-After'));
      if (delay>0) supported = true;
      retryAt = Math.max(retryAt,Date.now()+1000*Math.min(86400,delay>0 ? delay : 60));
      unavailable = true;
      return;
    }
    const result = await response.json();
    const boxes = store.validatePanels(result.panels);
    if (!boxes ||
        (store?.panelVersion && result.version!==store.panelVersion) ||
        (target.sha256 && target.sha256!==result.sha256)) throw Error('Invalid layout');
    if (signal.aborted) return;
    supported = true;
    // Редакционная разметка не должна остаться в кэше Jev после её отзыва.
    if (result.editorial===true) {
      if (target.token) rejected.add(target.token);
      return;
    }
    if (target.token && !await store.storePagePanels(target,result)) {
      // Deleted or replaced while the server was working.
      if (store.panelTarget(target.bookId,target.page)?.token===target.token &&
          !store.pagePanels(target.bookId,target.page)) throw Error('Layout unavailable');
      return;
    }
    return boxes;
  }

  function request(target,readerSignal) {
    const key = idOf(target);
    const existing = pending.get(key);
    if (existing && existing.token===target.token && !existing.signal.aborted) return existing.promise;
    const timeout = AbortSignal.timeout(30000);
    const signal = readerSignal ? AbortSignal.any([readerSignal,timeout]) : timeout;
    const job = {token:target.token,signal};
    job.promise = send(target,!readerSignal,signal).catch(() => {
      if (!readerSignal?.aborted) {
        retryAt = Math.max(retryAt,Date.now()+60000);
        unavailable = true;
      }
    }).finally(() => {
      if (pending.get(key)===job) pending.delete(key);
      if (target.token) env.dispatchEvent?.(new Event('panel:layout-status'));
      schedule();
    });
    pending.set(key,job);
    return job.promise;
  }

  async function read(bookId,page,signal) {
    if (store?.ready) await store.ready;
    const book = books.get(bookId);
    if (signal.aborted) return;
    if (book) {
      const loading = prepare(book,page);
      if (loading) await loading;
      if (reviewedPage(book,page)) return;
    }
    if (signal.aborted) return;
    const saved = store?.pagePanels?.(bookId,page);
    if (saved) return saved;
    if (!online() || document.hidden || !env.fetch) return;
    const target = store?.panelTarget?.(bookId,page) || {bookId,page};
    if (target.token && (!eligible(target.bookId,target.page) || rejected.has(target.token))) return;
    return request(target,signal);
  }

  function schedule() {
    if (!books.size || !store?.missingPanels || running || timer || !allowed()) return;
    timer = env.setTimeout(run,Math.max(250,retryAt-Date.now()));
  }
  async function run() {
    timer = undefined;
    if (!allowed()) return;
    if (retryAt>Date.now()) return schedule();
    const candidates = store.missingPanels().filter(t =>
      !rejected.has(t.token) && eligible(t.bookId,t.page) && !pending.has(idOf(t)));
    const target = candidates.find(t=>t.token!==deferredToken) || candidates[0];
    if (!target) return;
    running = true;
    unavailable = false;
    try {
      const loading = editorial.prepare(books.get(target.bookId));
      if (loading) {
        await loading;
        if (!allowed() || !eligible(target.bookId,target.page) ||
            store.pagePanels(target.bookId,target.page) ||
            store.panelTarget(target.bookId,target.page)?.token!==target.token) return;
      }
      const result = await request(target);
      deferredToken = result ? undefined : target.token;
    }
    finally { running = false; schedule(); }
  }
  function start(catalog) {
    for (const book of catalog) books.set(book.id,book);
    for (const event of ['online','pageshow']) env.addEventListener(event,editorial.invalidate);
    if (!books.size || !store?.missingPanels || !env.fetch) return;
    store.subscribe(schedule);
    for (const event of ['online','pageshow','panel:downloads']) env.addEventListener(event,schedule);
    document.addEventListener('visibilitychange',schedule);
    navigator.connection?.addEventListener?.('change',schedule);
  }
  return {start,read,status,reviewedPage,prepare};
}

const layoutQueue = createLayoutQueue(window);
export { layoutQueue };
