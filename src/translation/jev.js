import { editorialLayout, createEditorialStore } from './editorial.js';

// Both readers and downloads request the physical JPEG. A visible reader
// can join a saved page's job, but leaving the reader must not cancel it.
function createLayoutQueue(env) {
  const store = env.PanelOffline;
  const books = new Map(), pending = new Map(), rejected = new Set(), reviewed = new Map();
  const missingMaps = new Set();
  const editorial = createEditorialStore(env,id=>{
    reviewed.clear();
    if (missingMaps.delete(id)) schedule();
  });
  // При первом посещении без активного SW оригинал приходит напрямую с сервера.
  // Регистрация нового SW может занять до 20 секунд, её не ждём при чтении.
  let starting = (env.navigator?.serviceWorker?.controller || env.navigator?.onLine===false ||
    env.PanelDownloads?.offline) ? store?.ready : undefined;
  starting?.then(()=>{ starting = undefined; });
  function checkedLayout(book,page,sha256) {
    return editorialLayout(book,page,sha256,editorial.get(book.id));
  }
  function prepareSource(book,page) {
    const source = store?.panelTarget?.(book.id,page)?.bookId;
    if (source && source!==book.id) return editorial.prepare(books.get(source));
  }
  function prepare(book,page) {
    // Читалка вызывает prepare и для страниц с уже сохранёнными кадрами.
    schedule();
    const direct = editorial.prepare(book);
    // На холодном старте SHA и физическая книга алиаса появляются после чтения IndexedDB.
    const shared = starting ? starting.then(()=>prepareSource(book,page)) : prepareSource(book,page);
    if (direct || shared) return Promise.all([direct,shared]);
  }
  // Два фоновых места на сервере. Запрос текущей страницы идёт вне этого пула.
  const capacity = 2, active = new Set(), deferred = new Set();
  let timer, retryAt = 0, unavailable = false, supported = false, boosted = 0;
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
    if (starting) return;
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
      if (target && (rejected.has(target.token) || missingMaps.has(target.bookId))) blocked = true;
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
    if (starting) await starting;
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
    if (!editorial.known(book) || !editorial.known(books.get(target.bookId))) return;
    if (target.token && (!eligible(target.bookId,target.page) || rejected.has(target.token))) return;
    return request(target,signal);
  }

  function schedule() {
    if (!books.size || !store?.missingPanels || active.size>=capacity || timer || !allowed()) return;
    timer = env.setTimeout(run,Math.max(active.size ? 0 : 250,retryAt-Date.now()));
  }
  function readingPriority() {
    const ranks = new Map();
    // Как в очереди арок, берём открытую страницу, а не предпросмотр ползунка.
    const reader = document.getElementById?.('reader');
    const book = books.get(reader?.dataset?.bookId);
    const page = Number(reader?.dataset?.page);
    if (reader?.hidden || !book?.local || !Number.isInteger(page) || page<1) return ranks;
    for (let n=page+1;n<=Math.min(page+3,book.pages);n++) {
      const target = store.panelTarget(book.id,n);
      if (target && !ranks.has(target.token) && eligible(book.id,n)) ranks.set(target.token,n);
    }
    return ranks;
  }
  function run() {
    timer = undefined;
    if (!allowed()) return;
    if (retryAt>Date.now()) return schedule();
    unavailable = false;
    const ranks = readingPriority();
    const jobs = [], nearby = [], normal = [], retry = [], selected = new Set();
    // Меняем только порядок уже скачанных страниц без разметки.
    for (const target of store.missingPanels()) {
      if (normal.length>=capacity && nearby.length===ranks.size) break;
      const {bookId,page,token} = target;
      const priority = ranks.has(token), key = idOf(target);
      if ((!priority && normal.length>=capacity) || selected.has(key) || missingMaps.has(bookId) ||
          rejected.has(token) || active.has(key) || pending.has(key) || !eligible(bookId,page)) continue;
      selected.add(key);
      if (deferred.has(token)) retry.push(target);
      else (priority ? nearby : normal).push(target);
    }
    deferred.clear();
    nearby.sort((a,b)=>ranks.get(a.token)-ranks.get(b.token));
    while (active.size<capacity) {
      // Даже при непрерывном чтении оставляем каждый третий запуск общей очереди.
      const boost = nearby.length && (boosted<2 || !normal.length);
      const target = boost ? nearby.shift() : normal.shift() || retry.shift();
      if (!target) break;
      boosted = boost ? boosted+1 : 0;
      jobs.push(background(target));
    }
    return Promise.all(jobs);
  }
  async function background(target) {
    // Занимаем место ещё до ожидания редакционной карты. Подписки на
    // хранилище могут разбудить очередь, пока запрос к Jev не начался.
    const key = idOf(target);
    active.add(key);
    try {
      const loading = editorial.prepare(books.get(target.bookId));
      if (loading) {
        await loading;
        if (!allowed() || retryAt>Date.now() || pending.has(key) || rejected.has(target.token) ||
            !eligible(target.bookId,target.page) ||
            store.pagePanels(target.bookId,target.page) ||
            store.panelTarget(target.bookId,target.page)?.token!==target.token) return;
      }
      if (!editorial.known(books.get(target.bookId))) {
        // Ошибка одной карты не должна удерживать остальные книги или запускать цикл повторов.
        missingMaps.add(target.bookId);
        return;
      }
      const result = await request(target);
      if (!result && !rejected.has(target.token)) deferred.add(target.token);
    } finally {
      active.delete(key);
      schedule();
    }
  }
  function start(catalog) {
    for (const book of catalog) books.set(book.id,book);
    env.PanelTranslations?.setSmartLayout?.(async id => {
      const book = books.get(id);
      if (!book) return;
      await editorial.prepare(book);
      if (editorial.known(book)) return n=>reviewedPage(book,n)?.editorial===id;
    });
    let downloads = new Set();
    for (const event of ['online','pageshow']) env.addEventListener(event,()=>{
      editorial.invalidate();
      missingMaps.clear();
      for (const id of downloads) {
        const book = books.get(id);
        if (!editorial.known(book)) editorial.prepare(book);
      }
      schedule();
    });
    if (!books.size || !store?.missingPanels || !env.fetch) return;
    // У книги уже могут быть все машинные кадры. Сохраняем разметку и в этом
    // случае, ещё до первого открытия и независимо от фоновой очереди Jev.
    store.subscribe(snapshot => {
      const ids = new Set(snapshot?.items?.map(item=>item.bookId));
      for (const id of ids) if (!downloads.has(id)) editorial.prepare(books.get(id));
      downloads = ids;
      schedule();
    });
    env.addEventListener('panel:downloads',schedule);
    document.addEventListener('visibilitychange',schedule);
    navigator.connection?.addEventListener?.('change',schedule);
  }
  return {start,read,status,reviewedPage,prepare,known:editorial.known};
}

const layoutQueue = createLayoutQueue(window);
export { layoutQueue };
