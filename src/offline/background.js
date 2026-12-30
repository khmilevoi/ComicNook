// The browser owns the transfer. Persist the plan before registering, since
// the app can be closed before the first progress event reaches this page.
(function(root) {
  'use strict';
  const retry = typeof module !== 'undefined' ? require('./retry.js') : root.PanelRetry;
  function ask(worker,type,id) {
    if (!worker) return Promise.resolve(false);
    return new Promise(resolve => {
      const {port1,port2} = new MessageChannel();
      const timer = setTimeout(() => finish(null),1600);
      function finish(result) {
        clearTimeout(timer);
        port1.close();
        resolve(result);
      }
      port1.onmessage = event => finish(event.data === true);
      try { worker.postMessage({type,id},[port2]); }
      catch { finish(null); }
    });
  }
  function create(store,index,env) {
    const sw = env.navigator.serviceWorker;
    const current = () => store.snapshot().background;
    const manager = async () => (await sw?.getRegistration())?.backgroundFetch;
    const refresh = () => store.refresh().catch(() => {});
    let watched, starting, meter, timer, missingSince, reconnecting, stopping;
    function show(token,phase,downloaded = 0,total = 0) {
      if (current()?.token !== token) return;
      meter = {token,phase,downloaded,total};
      env.dispatchEvent(new Event('panel:transfer'));
    }
    function detach() {
      watched?.removeEventListener('progress',progress);
      watched = null;
    }
    function progress() {
      if (!watched || stopping === watched.id || meter?.phase === 'processing') return;
      show(watched.id,'network',watched.downloaded,watched.downloadTotal);
    }
    function follow(reg) {
      if (current()?.token !== reg.id || watched === reg) return;
      detach();
      watched = reg;
      watched.addEventListener('progress',progress);
      progress();
    }
    function schedule(delay = 4500) {
      clearTimeout(timer);
      if (current() && !env.document.hidden) timer = setTimeout(reconnect,delay);
    }
    // get() only returns active transfers. The worker can still be encoding
    // pages after the registration disappears, including across page reloads.
    async function reconnect() {
      if (reconnecting || !current()) return;
      reconnecting = true;
      try {
        await refresh();
        const job = current();
        if (!job || starting === job.token) return;
        let reg;
        try { reg = await (await manager())?.get(job.token); }
        catch { /* Check the worker and durable checkpoints before releasing a stale job. */ }
        if (current()?.token !== job.token) return;
        if (reg) {
          missingSince = 0;
          follow(reg);
          return;
        }
        const processing = await ask(sw?.controller,'panel:background:status',job.token);
        if (processing) {
          missingSince = 0;
          if (meter?.phase !== 'processing') show(job.token,'processing');
        } else {
          missingSince ||= Date.now();
          const last = Math.max(missingSince,job.updatedAt || job.startedAt);
          if (Date.now()-last > 25000) {
            await store.finishBackground(job.token,'Передача остановлена. Можно продолжить загрузку.');
          }
        }
      } catch { /* Retry on the next poll if storage is temporarily unavailable. */ }
      finally { reconnecting = false; schedule(); }
    }
    async function start(item,existing,retryToken,onReserved,shouldStart) {
      if (starting || current()) throw Error('Уже идёт загрузка.');
      starting = true;
      try { return await transfer(item,existing,retryToken,onReserved,shouldStart); }
      finally { starting = null; schedule(); }
    }
    async function transfer(item,existing,retryToken,onReserved,shouldStart) {
      let bg;
      try {
        bg = await manager();
        if (!bg?.fetch || !env.crypto.randomUUID ||
            !await ask(sw.controller,'panel:background:available')) bg = null;
      } catch { bg = null; }
      if (shouldStart && !shouldStart()) return;
      if (!bg) return store.download(item,existing,retryToken,onReserved,shouldStart);
      const token = 'panel-books-'+env.crypto.randomUUID();
      starting = token;
      const job = await store.beginBackground(item,existing,token,retryToken,onReserved,shouldStart);
      if (!job) return;
      if (shouldStart && !shouldStart()) return store.finishBackground(token);
      let registration;
      try {
        registration = await retry.register(env,bg,job,index);
      } catch {
        // The reservation already ran onReserved. Never submit the same optional work again.
        if (!await store.finishBackground(token,'',!!retryToken) || (shouldStart && !shouldStart())) return;
        if (retryToken) {
          const pending = store.snapshot().items.find(i => i.id === item.id)?.retry;
          if (!pending) return;
          retryToken = pending.token;
        }
        return store.download(item,existing,retryToken,undefined,shouldStart);
      }
      if (current()?.token !== token || (shouldStart && !shouldStart())) {
        await registration.abort().catch(() => {});
        return;
      }
      follow(registration);
    }
    async function stop(id,erase = false) {
      const pending = store.snapshot().items?.find(i => i.id === id && i.status === 'waiting');
      if (pending && !erase) {
        if (await store.pauseRetry(id,pending.retry.token)) return;
        await refresh();
      }
      const job = current();
      if (job?.id !== id) return erase ? store.remove(id) : store.cancel(id);
      const token = job.token;
      if (stopping === token) return erase ? store.remove(id) : undefined;
      stopping = token;
      show(token,'stopping');
      try {
        const handle = watched?.id === token ? watched : null;
        // remove() invalidates the token and deletes the item atomically.
        // Even a broken browser registration must not prevent local removal.
        if (erase) await store.remove(id);
        else await store.requestPause?.(token);
        const reg = handle || await (await manager())?.get(token);
        if (!erase && !reg) await store.finishBackground(token);
        if (reg) {
          const aborted = await reg.abort();
          if (!aborted && !erase) await store.finishBackground(token);
        }
      } catch {
        stopping = null;
        await refresh();
        if (watched) progress();
        throw Error('Не удалось остановить передачу. Проверь загрузки Chrome.');
      } finally { schedule(1000); }
    }
    function attach() {
      retry.attach(env,store,start);
      let last;
      store.subscribe(state => {
        const token = state.background?.token;
        if (token === last) return;
        last = token;
        detach();
        meter = null;
        missingSince = 0;
        stopping = null;
        schedule(100);
      });
      sw?.addEventListener('message',event => {
        const data = event.data;
        if (data?.type === 'panel:background:client') event.ports[0]?.postMessage(true);
        if (data?.type === 'panel:downloads:open') env.PanelDownloads?.open();
        if (data?.type !== 'panel:background') return;
        if (data.phase === 'processing') show(data.id,'processing',data.done,data.total);
        else refresh();
      });
      env.document.addEventListener('visibilitychange',() => {
        if (!env.document.hidden) schedule(100);
      });
      env.addEventListener('pageshow',() => schedule(100));
    }
    return {start,stop,attach,get meter(){return meter;}};
  }
  if (typeof module !== 'undefined') module.exports = {create,transferBytes:retry.transferBytes};
  else {
    const transfers = root.PanelTransfers = create(root.PanelOffline,retry.sizes,root);
    transfers.attach();
  }
})(globalThis);
