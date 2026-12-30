'use strict';
const version = '__PANEL_VERSION__';
const coverPages = /* COVER_PAGES */{};
const assets = /* PANEL_ASSETS */[];
const shell = 'panel-shell-' + version;
const covers = 'panel-covers-v1';
const base = self.registration.scope;
const absolute = path => new URL(path,base).href;
const catalog = 'library/index.json';
const files = new Set(assets.map(absolute));

async function valid(response,path) {
  if (response.status !== 200 || response.redirected) return false;
  if (!path) return /^text\/html\b/i.test(response.headers.get('content-type'));
  if (path !== catalog) return true;
  try {
    const books = await response.clone().json();
    const seen = new Set();
    if (!Array.isArray(books) || !books.length) return false;
    for (const book of books) {
      if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(book.id) || seen.has(book.id) ||
          typeof book.title !== 'string' || !Number.isInteger(book.pages) || book.pages < 1) return false;
      seen.add(book.id);
    }
    return true;
  } catch { return false; }
}

self.addEventListener('install',event => {
  event.waitUntil((async () => {
    const cache = await caches.open(shell);
    await Promise.all(['',catalog,...assets].map(async path => {
      const url = absolute(path);
      const response = await fetch(url,{cache:'no-store',redirect:'error'});
      if (!await valid(response,path)) throw Error('Panel installation failed: '+path);
      await cache.put(url,response);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate',event => {
  event.waitUntil((async () => {
    await self.clients.claim();
    for (const name of await caches.keys()) {
      if (name.startsWith('panel-shell-') && name !== shell) await caches.delete(name);
    }
  })());
});

// An unreachable home server can take a long time to time out on mobile data.
// A slow successful response still updates the next visit's cached copy.
async function update(request,path,extend) {
  const url = absolute(path);
  const local = caches.open(shell).catch(() => null);
  const hit = local.then(cache => cache?.match(url)).catch(() => null);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(),8000);
  const network = (async () => {
    let response;
    try {
      response = await fetch(request,{signal:controller.signal,cache:'no-store',redirect:'error'});
      if (await valid(response,path)) {
        const cache = await local;
        if (cache) await cache.put(url,response.clone()).catch(() => {});
        return response;
      }
    } catch { /* Offline, timeout or captive portal. */ }
    finally { clearTimeout(timeout); }
    return await hit || response || Response.error();
  })();
  extend(network);
  const cached = await hit;
  if (!cached) return network;
  if (self.navigator?.onLine === false) return cached;
  let delay;
  try {
    return await Promise.race([network,new Promise(resolve => {
      delay = setTimeout(() => resolve(cached),1200);
    })]);
  } finally { clearTimeout(delay); }
}

async function knownBook(id) {
  try {
    const cache = await caches.open(shell);
    const index = await cache.match(absolute(catalog));
    return (await index.json()).some(book => book.id === id);
  } catch { return false; }
}

async function smallFile(request,bookId) {
  if (bookId && !await knownBook(bookId)) return fetch(request);
  const cache = await caches.open(bookId ? covers : shell).catch(() => null);
  const hit = cache && await cache.match(request).catch(() => null);
  if (hit) return hit;
  const response = await fetch(request);
  if (!cache || response.status !== 200 || response.redirected) return response;
  try {
    if (bookId) {
      const max = 1024 ** 2;
      if (!/^image\/jpeg\b/i.test(response.headers.get('content-type')) ||
          Number(response.headers.get('content-length')) > max) return response;
      const thumbnail = await response.clone().blob();
      if (!thumbnail.size || thumbnail.size > max) return response;
    }
    await cache.put(request,response.clone());
    if (bookId) {
      const keys = await cache.keys();
      for (const key of keys.slice(0,-64)) await cache.delete(key);
    }
  } catch { /* A full cache must not interrupt online reading. */ }
  return response;
}

function compatible(client) {
  return new Promise(resolve => {
    const {port1,port2} = new MessageChannel();
    const timer = setTimeout(() => finish(false),600);
    function finish(ok) {
      clearTimeout(timer);
      port1.close();
      resolve(ok);
    }
    port1.onmessage = event => finish(event.data === true);
    try { client.postMessage('panel:aliases:client-v1',[port2]); }
    catch { finish(false); }
  });
}
self.addEventListener('message',event => {
  if (event.data !== 'panel:aliases:check-v1' || !event.ports[0]) return;
  event.waitUntil((async () => {
    let ok = false;
    try {
      const tabs = await self.clients.matchAll({type:'window',includeUncontrolled:true});
      const others = tabs.filter(tab => tab.id !== event.source?.id && tab.url.startsWith(base));
      ok = (await Promise.all(others.map(compatible))).every(Boolean);
    } catch { /* Continue without new links while client versions are unknown. */ }
    event.ports[0].postMessage(ok);
  })());
});

function readPage(key) {
  return new Promise((resolve,reject) => {
    const open = indexedDB.open('panel-offline-v1',1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('pages');
      open.result.createObjectStore('metadata');
    };
    open.onblocked = open.onerror = () => reject();
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction(['pages','metadata']);
        const pages = tx.objectStore('pages');
        const page = pages.get(key);
        let shared;
        page.onsuccess = () => {
          if (page.result?.size) return;
          const library = tx.objectStore('metadata').get('library');
          library.onsuccess = () => {
            const target = library.result?.aliases?.get(key);
            if (target && target !== key) shared = pages.get(target);
          };
        };
        tx.oncomplete = () => resolve(page.result || shared?.result);
        tx.onabort = () => reject();
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}
async function numberedPage(request,key) {
  const blob = await readPage(key).catch(() => null);
  if (blob?.size) return new Response(blob,{headers:{
    'Content-Type':blob.type,'Cache-Control':'no-store'
  }});
  // Normal reading must not populate any download or the HTTP cache.
  return fetch(request,{cache:'no-store'});
}

self.addEventListener('fetch',event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(base)) return;
  const path = request.url.slice(base.length);
  const translation = /^api\/translation\/([a-z0-9][a-z0-9-]{0,80}\/[1-9]\d*)\.jpg$/.exec(path);
  if (translation) {
    event.respondWith(numberedPage(request,'ru:'+translation[1]));
    return;
  }
  const chapter = /^library\/([a-z0-9][a-z0-9-]{0,80}\/[1-9]\d*)\.jpg$/.exec(path);
  const numberedCover = /^library\/([a-z0-9][a-z0-9-]{0,80})\/([1-9]\d*)\.jpg\?cover$/.exec(path);
  const thumbnail = /^library\/([a-z0-9][a-z0-9-]{0,80})\/cover\.jpg$/.exec(path) ||
    (numberedCover && coverPages[numberedCover[1]] === +numberedCover[2] && numberedCover);
  const extend = task => event.waitUntil(task);
  if (chapter) event.respondWith(numberedPage(request,chapter[1]));
  else if (thumbnail) event.respondWith(smallFile(request,thumbnail[1]));
  else if (path === catalog) event.respondWith(update(request,catalog,extend));
  // Chromium сохраняет #read/... в URL навигации при перезагрузке открытой книги.
  else if (request.mode === 'navigate' && /^(?:index\.html)?(?:[?#].*)?$/.test(path)) {
    event.respondWith(update(request,'',extend));
  } else if (files.has(request.url)) event.respondWith(smallFile(request,false));
  // All other traffic, including progress and external covers, bypasses the worker.
});
