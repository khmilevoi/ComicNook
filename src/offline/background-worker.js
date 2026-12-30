// Native transfers outlive all Panel windows. Do not retain decoded images in
// RAM: stream each response through the same quota-checked IDB transaction as
// foreground downloads, with a durable checkpoint after every saved page.
(() => {
  const scope = self.registration.scope;
  const running = new Set();
  const ours = token => typeof token === 'string' && token.startsWith('panel-books-');
  const retry = 'Не все страницы удалось сохранить. Продолжи загрузку в домашней сети.';
  const storageError = 'Не удалось сохранить загрузку. Проверь свободное место и продолжи.';

  // Chrome can stop listing a transfer before the completion event has
  // finished writing its pages. A reopened tab must not mark that job stale.
  self.addEventListener('message',event => {
    const port = event.ports?.[0];
    if (!port) return;
    if (event.data?.type === 'panel:background:available') {
      event.waitUntil(compatibleTabs(event.source?.id).then(ok => port.postMessage(ok)));
    }
    if (event.data?.type === 'panel:background:status') port.postMessage(running.has(event.data.id));
  });

  self.addEventListener('sync',event => {
    if (!self.PanelRetry || event.tag !== self.PanelRetry.tag) return;
    event.waitUntil((async () => {
      if (!await compatibleTabs()) throw Error('Incompatible Panel client');
      // Rejection tells Chrome the home server is still unreachable.
      await self.PanelRetry.sync(self,self.PanelOffline,notify);
    })());
  });

  async function compatibleTabs(except) {
    try {
      const tabs = await self.clients.matchAll({type:'window',includeUncontrolled:true});
      const others = tabs.filter(tab => (!except || tab.id !== except) && tab.url.startsWith(scope));
      return (await Promise.all(others.map(compatible))).every(Boolean);
    } catch { return false; }
  }

  function compatible(client) {
    return new Promise(resolve => {
      const {port1,port2} = new MessageChannel();
      const timer = setTimeout(() => finish(false),500);
      function finish(ok) {
        clearTimeout(timer);
        port1.close();
        resolve(ok);
      }
      port1.onmessage = event => finish(event.data === true);
      try { client.postMessage({type:'panel:background:client'},[port2]); }
      catch { finish(false); }
    });
  }

  async function windows() {
    try {
      const clients = await self.clients.matchAll({type:'window',includeUncontrolled:true});
      return clients.filter(client => client.url.startsWith(scope));
    } catch { return []; }
  }

  async function notify(token,phase,done,total) {
    for (const client of await windows()) {
      try { client.postMessage({type:'panel:background',id:token,phase,done,total}); }
      catch { /* The tab closed between matchAll and postMessage. */ }
    }
  }

  self.addEventListener('backgroundfetchclick',event => {
    if (!ours(event.registration.id)) return;
    event.waitUntil((async () => {
      for (const client of await windows()) {
        try {
          await client.focus();
          client.postMessage({type:'panel:downloads:open'});
          return;
        } catch { /* Try the next window. */ }
      }
      await self.clients.openWindow(new URL('#downloads',scope).href);
    })());
  });

  async function responses(registration,task) {
    const pages = new Map(), expected = new Map();
    for (const n of task.numbers) {
      expected.set(new URL('library/'+task.bookId+'/'+n+'.jpg',scope).href,n);
    }
    if (registration.recordsAvailable === false) return pages;
    const records = await registration.matchAll();
    for (const record of records) {
      // Failed records have rejected promises. Handle them immediately, even
      // if an earlier record fails the storage quota check or the job is paused.
      const response = Promise.resolve(record.responseReady).catch(() => null);
      const url = record.request.url;
      const n = expected.get(url);
      if (!n || record.request.method !== 'GET' || pages.has(n)) continue;
      pages.set(n,{response,url});
    }
    return pages;
  }

  async function process(event) {
    const panel = self.PanelOffline;
    const token = event.registration.id;
    if (!await panel.ready) return;
    await panel.refresh();
    const task = panel.background();
    if (!task || task.token !== token) return;
    const snapshot = () => panel.snapshot().items.find(item => item.id === task.id);
    const failure = event.registration.failureReason || '';
    const paused = event.type === 'backgroundfetchabort' || failure === 'aborted';
    let network = failure === 'fetch-error';
    let terminal = !['','bad-status','fetch-error'].includes(failure);
    const total = task.last-task.first+1;
    let done = snapshot()?.done || 0;
    let error = failure === 'quota-exceeded' ? storageError : '';
    let queue;
    try {
      await notify(token,'processing',done,total);
      const pages = await responses(event.registration,task);
      // Читаем следующую запись Chrome во время обработки предыдущей.
      // Транзакции и проверка квоты остаются строго последовательными.
      queue = panel.prefetch(task.numbers,async (n,signal) => {
        const page = pages.get(n);
        pages.delete(n);
        const response = await page?.response;
        if (!response) {
          // A bad status is ambiguous unless Chrome supplies the HTTP code.
          if (failure !== 'bad-status' && (page || event.type === 'backgroundfetchfail')) network = true;
          return;
        }
        if (response.redirected || (response.url && response.url !== page.url)) {
          terminal = true;
          return;
        }
        // Chrome may label a dropped connection "bad-status", but the
        // individual Response.error() still distinguishes it from HTTP 404.
        if (response.status === 0 && response.type === 'error') {
          network = true;
          return;
        }
        if (response.status !== undefined && response.status !== 200) {
          if ([500,502,503,504].includes(response.status)) network = true;
          else terminal = true;
          return;
        }
        try {
          return await panel.prepareBackground(token,n,response,signal);
        } catch (reason) {
          if (reason?.code !== 'PAGE') throw reason;
          terminal = true;
          // A single invalid JPEG must not discard the other completed records.
        }
      },undefined,2);
      let nextStatus = Date.now()+750;
      for (const n of task.numbers) {
        const write = await queue.take(n);
        if (write) await write();
        if (panel.background()?.token !== token) return;
        if (Date.now() >= nextStatus) {
          done = snapshot()?.done || 0;
          await notify(token,'processing',done,total);
          nextStatus = Date.now()+750;
        }
      }
    } catch (reason) {
      if (reason?.name === 'TimeoutError' || reason?.name === 'NetworkError') network = true;
      else if (reason?.code === 'STORAGE' || reason?.name === 'QuotaExceededError') terminal = true;
      if (!paused) error = reason?.code === 'STORAGE' ? reason.message :
        reason?.name === 'QuotaExceededError' ? storageError : retry;
    } finally { queue?.stop(); }
    const item = snapshot();
    if (!item || panel.background()?.token !== token) return;
    done = item.done;
    const incomplete = done !== total && !paused;
    // Chrome's own Cancel button must not cause the arc to restart on reopen.
    // A pause requested from Panel takes precedence in the IDB transaction.
    const cancelled = paused && task.managed && done !== total;
    const reason = cancelled ? 'Загрузка отменена в браузере.' : incomplete ? error || retry : '';
    if (!await panel.finishBackground(token,reason,incomplete && network && !terminal,cancelled)) return;
    const phase = snapshot()?.status;
    await notify(token,phase,done,total);
    await self.PanelRetry?.schedule(self.registration,panel.snapshot());
    if (!paused && event.updateUI) {
      try {
        const label = phase === 'ready' ? 'Скачано' :
          phase === 'waiting' ? 'Ждём сеть' : 'Сохранено '+done+' из '+total+' стр.';
        await event.updateUI({title:label+' · '+task.title});
      } catch { /* IDB is authoritative even when the OS has hidden its UI. */ }
    }
  }

  for (const name of ['backgroundfetchsuccess','backgroundfetchfail','backgroundfetchabort']) {
    self.addEventListener(name,event => {
      const token = event.registration.id;
      if (!ours(token) || running.has(token)) return;
      running.add(token);
      event.waitUntil(process(event).finally(() => running.delete(token)));
    });
  }
})();
