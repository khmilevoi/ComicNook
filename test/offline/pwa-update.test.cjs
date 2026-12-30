// Exercise the installed bundles, including scope and cache keys, without a live Pi.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const scope = 'https://panel.test/';
const catalog = 'library/index.json';
const book = { id: 'volume', title: 'Том', pages: 3 };
const bundle = readFileSync(join(__dirname, '..', '..', 'public', 'sw.js'), 'utf8');

function fixture() {
  const stores = new Map();
  const pages = new Map();
  const requests = [];
  const key = request => request.url || request;
  const server = {
    online: true,
    html: 'old',
    index: () => Response.json([book]),
    async fetch(request) {
      const url = key(request);
      requests.push(url);
      if (!server.online) throw new TypeError('offline');
      if (url === scope) return new Response(server.html, { headers: { 'Content-Type': 'text/html' } });
      if (url === scope + catalog) return server.index();
      return new Response('asset');
    },
  };
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const data = stores.get(name);
      return {
        async put(request, response) { data.set(key(request), response.clone()); },
        async match(request) { return data.get(key(request))?.clone(); },
      };
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
  };
  // Only the two direct page reads are needed here. Match actual storage keys.
  const indexedDB = {
    open(name) {
      assert.equal(name, 'panel-offline-v1');
      const db = {
        close() {},
        transaction() {
          const tx = {
            objectStore(store) {
              assert.equal(store, 'pages');
              return { get: id => ({ result: pages.get(id) }) };
            },
          };
          queueMicrotask(() => tx.oncomplete());
          return tx;
        },
      };
      const request = { result: db };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };

  function worker(version) {
    const handlers = {};
    const lifecycle = [];
    const self = {
      registration: { scope },
      clients: { claim() { lifecycle.push('claimed'); } },
      skipWaiting() { lifecycle.push('ready'); },
      addEventListener(name, handler) { handlers[name] = handler; },
    };
    const code = bundle.replace(/panel-shell-[a-f0-9]{16}/g, 'panel-shell-' + version);
    runInNewContext(code, {
      self, caches, indexedDB, fetch: server.fetch, URL, Response, AbortController, setTimeout, clearTimeout,
    });
    async function dispatch(name, event = {}) {
      const pending = [];
      handlers[name]({ ...event, waitUntil(task) { pending.push(task); } });
      await Promise.all(pending);
    }
    return {
      lifecycle,
      install: () => dispatch('install'),
      activate: () => dispatch('activate'),
      async read(path, mode = 'cors') {
        let response;
        await dispatch('fetch', {
          request: { url: scope + path, method: 'GET', mode },
          respondWith(task) { response = task; },
        });
        assert.ok(response, 'Worker must handle ' + path);
        return response;
      },
    };
  }
  return { stores, pages, requests, worker, server };
}

test('activating a new build replaces only old shells and still serves both saved languages offline', async () => {
  const { stores, pages, requests, worker, server } = fixture();
  const old = worker('old');
  await old.install();
  await old.activate();
  pages.set('volume/2', new Blob(['original'], { type: 'image/webp' }));
  pages.set('ru:volume/2', new Blob(['translated'], { type: 'image/jpeg' }));
  const covers = new Map([[scope + 'library/volume/cover.jpg', new Response('cover')]]);
  stores.set('panel-covers-v1', covers);
  stores.set('another-app', new Map());
  server.html = 'new';
  const next = worker('new');
  await next.install();
  assert.ok(stores.has('panel-shell-old'));
  await next.activate();
  assert.deepEqual(next.lifecycle, ['ready', 'claimed']);
  assert.deepEqual([...stores.keys()].sort(), ['another-app', 'panel-covers-v1', 'panel-shell-new']);
  server.online = false;
  assert.equal(await (await next.read('index.html?resume=1', 'navigate')).text(), 'new');
  assert.equal(await (await next.read('#read/volume/2', 'navigate')).text(), 'new');
  assert.equal(await (await next.read('index.html#downloads', 'navigate')).text(), 'new');
  assert.deepEqual(await (await next.read(catalog)).json(), [book]);
  requests.length = 0;
  assert.equal(await (await next.read('library/volume/cover.jpg')).text(), 'cover');
  const original = await next.read('library/volume/2.jpg');
  const translated = await next.read('api/translation/volume/2.jpg');
  assert.equal(original.headers.get('Content-Type'), 'image/webp');
  assert.equal(translated.headers.get('Content-Type'), 'image/jpeg');
  assert.equal(await original.text(), 'original');
  assert.equal(await translated.text(), 'translated');
  assert.deepEqual(requests, []);
});

for (const [label, invalid] of [
  ['empty catalog', () => Response.json([])],
  ['duplicate book IDs', () => Response.json([book, book])],
  ['invalid page count', () => Response.json([{ ...book, pages: 0 }])],
  ['HTML instead of JSON', () => new Response('<html>sign in</html>')],
  ['server error', () => Response.json([book], { status: 503 })],
]) {
  test('failed update preserves the last usable library after ' + label, async () => {
    const { worker, server } = fixture();
    const active = worker('old');
    await active.install();
    await active.activate();
    server.html = 'new';
    server.index = invalid;
    const next = worker('new');
    await assert.rejects(next.install(), /Panel installation failed: library\/index\.json/);
    assert.deepEqual(next.lifecycle, []);
    assert.deepEqual(await (await active.read(catalog)).json(), [book]);
    server.online = false;
    assert.equal(await (await active.read('', 'navigate')).text(), 'old');
    assert.deepEqual(await (await active.read(catalog)).json(), [book]);
  });
}
