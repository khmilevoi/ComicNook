(function (root) {
  const fields = ['page','opened','read','fav'];
  const defaults = {page:1,opened:0,read:false,fav:false};
  const valid = (field,v) => typeof defaults[field] === 'boolean'
    ? typeof v === 'boolean' : Number.isSafeInteger(v) && v >= defaults[field];
  const idOK = id => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,80}$/.test(id);

  function create(books, save, storage, request, existingMarks) {
    const key = 'panel-sync-v1';
    let base;
    try { base = new Map(JSON.parse(storage.getItem(key) || '[]')); }
    catch { base = new Map(); }
    // Do not turn defaults into edits if the local library was cleared separately.
    if (existingMarks) {
      for (const book of books) if (!Object.hasOwn(existingMarks,book.id)) base.delete(book.id);
    }
    let running, queued = false;
    async function exchange(repair = true) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4500);
      try {
        const sent = new Map(), changes = [];
        for (const book of books) {
          const old = base.get(book.id);
          const row = {};
          for (const f of fields) {
            row[f] = book[f];
            const pair = old?.[f];
            const [value,rev] = Array.isArray(pair) && valid(f,pair[0]) &&
              Number.isSafeInteger(pair[1]) && pair[1] > 0 ? pair : [defaults[f],0];
            // A turn back to the last synced page (including page 1) still
            // competes with any newer revision saved on another device.
            const revisited = f === 'page' && book.opened > 0 && book.opened !== old?.opened?.[0];
            if (value !== book[f] || revisited) changes.push([book.id,f,book[f],rev]);
          }
          sent.set(book.id,row);
        }
        const res = await request('/api/progress', {
          method:'POST', headers:{'Content-Type':'application/json','X-Panel':'1'},
          credentials:'omit', redirect:'error', signal:controller.signal, cache:'no-store',
          keepalive:changes.length < 200,
          body:JSON.stringify({changes})
        });
        if (!res.ok) throw Error('HTTP '+res.status);
        const remote = new Map(await res.json());
        flush.analysis = res.headers?.get?.('X-Panel-Analysis')==='1';
        let dirty = false, missing = false;
        for (const book of books) {
          const row = remote.get(book.id) || {};
          const old = base.get(book.id) || {};
          for (const f of fields) {
            if (!Object.hasOwn(row,f)) {
              // Re-seed a lost database from surviving marks, once per request.
              if (old[f] && book[f] !== defaults[f]) missing = true;
              delete old[f];
              continue;
            }
            const [v,rev] = row[f];
            if (!valid(f,v) || !Number.isSafeInteger(rev) || rev < 1 ||
                (f === 'page' && v > book.pages)) continue;
            // Keep edits made while waiting pending against their original revision.
            if (book[f] !== sent.get(book.id)[f]) {
              if (v === sent.get(book.id)[f]) old[f] = [v,rev];
              continue;
            }
            old[f] = [v,rev];
            if (book[f] !== v) { book[f] = v; dirty = true; }
          }
          base.set(book.id,old);
        }
        if (dirty) save();
        const encoded = JSON.stringify([...base]);
        try { if (storage.getItem(key) !== encoded) storage.setItem(key,encoded); }
        catch { /* The in-memory revision map still works in private browsing. */ }
        if (repair && missing) await exchange(false);
      } finally {
        clearTimeout(timeout);
      }
    }
    function flush() {
      if (running) { queued = true; return running; }
      running = (async () => {
        do {
          queued = false;
          await exchange();
        } while (queued);
      })().finally(() => { running = null; });
      return running;
    }
    return flush;
  }

  function start(books,save,existingMarks,status = () => {}) {
    let storage;
    try { storage = root.localStorage; } catch {}
    const flush = create(books,save,storage,fetch,existingMarks);
    let timer, revision = 0, retryAt = 0;
    async function run(manual = false) {
      clearTimeout(timer);
      const token = ++revision;
      if (root.navigator.onLine === false || (manual !== true && Date.now() < retryAt)) {
        status('offline');
        return false;
      }
      if (manual === true) status('busy');
      try {
        await flush();
        retryAt = 0;
        if (token === revision) status('ok',flush.analysis);
        return true;
      } catch {
        // Mobile data can be online even when the home server is unreachable.
        // Local marks are already persisted. Don't retry on every page turn.
        retryAt = Date.now() + 30000;
        if (token === revision) status('offline');
        return false;
      }
    }
    function schedule() {
      ++revision;
      clearTimeout(timer);
      if (root.navigator.onLine === false || Date.now() < retryAt) {
        status('offline');
        return;
      }
      status('waiting');
      timer = setTimeout(run,350);
    }
    addEventListener('online',() => run(true));
    addEventListener('offline',() => { ++revision; clearTimeout(timer); status('offline'); });
    addEventListener('pageshow', event => { if (event.persisted) run(); });
    addEventListener('pagehide',run);
    document.addEventListener('visibilitychange',run);
    setInterval(() => { if (!document.hidden) run(); },15000);
    return Object.assign(schedule,{ready:run(true),flush:run});
  }
  if (typeof module !== 'undefined') module.exports = {create,valid,idOK,fields};
  else root.PanelSync = {start};
})(globalThis);

