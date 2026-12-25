// Shared by the page and the service worker. Only the IDB transaction that
// consumes a retry token is allowed to start another transfer.
(function(root) {
  'use strict';
  const tag = 'panel-resume-books-v1';
  const sizes = /* PAGE_SIZES */null;
  const manual = item => !item.smart && !item.arc;
  function waiting(state,allowed = manual) {
    if (state.active) return;
    return state.items.filter(i => i.status === 'waiting' && i.retry?.token && allowed(i))
      .sort((a,b) => a.retry.at-b.retry.at)[0];
  }
  function delay(item) {
    const interval = Math.min(120000,3000 * 2 ** Math.min(6,(item.retry.attempt || 1)-1));
    return Math.max(0,Math.min(interval,item.retry.at+interval-Date.now()));
  }
  async function schedule(registration,state) {
    const item = waiting(state);
    if (!item || !registration?.backgroundFetch?.fetch || !registration.sync?.register) return;
    try { await registration.sync.register(tag); }
    catch { /* Chrome may only allow registration with a visible client. */ }
  }
  async function probe(env,item,store) {
    // The ordinary catalog URL can return the offline shell's cached catalog.
    // Check an uncached response from this actual server, even on mobile data.
    const url = new URL('library/index.json?panel-retry=1',env.registration?.scope || env.location.href);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(),7000);
    try {
      const response = await env.fetch(url.href,{cache:'no-store',redirect:'error',signal:controller.signal});
      if (response.status !== 200 || response.redirected) return false;
      const bytes = await response.arrayBuffer();
      const books = JSON.parse(new TextDecoder().decode(bytes));
      if (!Array.isArray(books) || !books.length ||
          !books.every(book => typeof book?.id === 'string' && Number.isInteger(book.pages))) return false;
      if (!books.some(book => book.id === item.bookId && book.pages >= item.last)) {
        await store?.pauseRetry(item.id,item.retry.token,'Этих страниц больше нет в каталоге. Проверь издание.');
        return false;
      }
      if (!env.document) await env.PanelMatches?.connect(bytes,books);
      return true;
    } catch { return false; }
    finally { clearTimeout(timer); }
  }
  function transferBytes(index,catalog,job) {
    if (!catalog || index?.catalog !== catalog) return 0;
    const pages = index.sizes[job.bookId];
    if (!pages) return 0;
    let total = 0;
    for (const n of job.numbers) {
      const size = pages[n-1];
      if (!Number.isSafeInteger(size) || size <= 0) return 0;
      total += size;
    }
    return total;
  }
  function register(env,bg,job,index = sizes) {
    const base = env.registration?.scope || env.location.href;
    const total = transferBytes(index,env.PanelMatches?.catalog,job);
    const urls = job.numbers.map(n => new URL('library/'+job.bookId+'/'+n+'.jpg',base).href);
    const options = {title:'Panel · '+job.title,
      icons:[{src:new URL('icon-192.png',base).href,sizes:'192x192',type:'image/png'}]};
    if (total) options.downloadTotal = total;
    return bg.fetch(job.token,urls,options);
  }
  async function sync(env,store,notify) {
    if (!await store.ready) return;
    await store.refresh();
    const item = waiting(store.snapshot());
    const bg = env.registration.backgroundFetch;
    if (!item || !bg?.fetch) return;
    // A one-off sync may fire immediately while the board is still down.
    // Reject transient failures so Chrome can apply its own retry policy.
    const wait = delay(item);
    if (wait > 3000) throw Error('Panel retry deferred');
    if (wait) await new Promise(resolve => setTimeout(resolve,wait));
    if (!await probe(env,item,store)) {
      if (waiting(store.snapshot())?.retry.token === item.retry.token) throw Error('Panel library unreachable');
      await notify(item.retry.token,'changed');
      await schedule(env.registration,store.snapshot());
      return;
    }
    const token = 'panel-books-'+env.crypto.randomUUID();
    let job;
    try {
      job = await store.beginBackground(item,null,token,item.retry.token);
    } catch (error) {
      if (error.code !== 'STORAGE') throw error;
      await store.pauseRetry(item.id,item.retry.token,error.message);
      await notify(token,'error');
      return;
    }
    if (!job) {
      await notify(token,'changed');
      await schedule(env.registration,store.snapshot());
      return;
    }
    let transfer;
    try { transfer = await register(env,bg,job); }
    catch (error) {
      await store.finishBackground(token,'',true);
      await notify(token,'waiting');
      throw error;
    }
    await store.refresh();
    if (store.background()?.token !== token) {
      await transfer.abort().catch(() => {});
      return;
    }
    await notify(token,'resumed');
  }
  function attach(env,store,start) {
    let timer,checking,lastToken,misses = 0;
    function next() {
      return waiting(store.snapshot(),i => manual(i) || env.PanelSmart?.canRetry?.(i));
    }
    function plan(now = false) {
      clearTimeout(timer);
      const item = next();
      if (!item || checking) return;
      if (item.retry.token !== lastToken) {
        lastToken = item.retry.token;
        misses = 0;
        if (manual(item)) env.navigator.serviceWorker?.getRegistration()
          .then(reg => schedule(reg,store.snapshot())).catch(() => {});
      }
      if (env.navigator.onLine === false) return;
      const backoff = misses ? Math.min(60000,3000 * 2 ** Math.min(misses-1,5)) : 0;
      timer = setTimeout(run,now ? 0 : Math.max(backoff,delay(item)));
    }
    async function run() {
      const item = next();
      if (!item || checking) return;
      checking = true;
      try {
        if (!await probe(env,item,store)) { misses++; return; }
        await store.refresh();
        if (next()?.retry.token !== item.retry.token) return;
        if (manual(item)) await start(item,undefined,item.retry.token);
        else await env.PanelSmart.retry(item.retry.token);
        if (next()?.retry.token === item.retry.token) misses++;
      } catch (error) {
        if (error.code === 'STORAGE') await store.pauseRetry(item.id,item.retry.token,error.message).catch(() => {});
        misses++;
      } finally {
        checking = false;
        plan();
      }
    }
    store.subscribe(() => plan());
    const wake = () => plan(true);
    env.addEventListener('online',wake);
    env.addEventListener('offline',() => clearTimeout(timer));
    env.addEventListener('pageshow',wake);
    env.addEventListener('panel:arcs',() => plan());
    env.addEventListener('panel:retry-arc',() => plan());
    env.navigator.connection?.addEventListener('change',wake);
    env.document.addEventListener('visibilitychange',() => { if (!env.document.hidden) wake(); });
  }
  const api = {tag,sizes,transferBytes,register,probe,waiting,delay,schedule,sync,attach};
  if (typeof module !== 'undefined') module.exports = api;
  else root.PanelRetry = api;
})(globalThis);
