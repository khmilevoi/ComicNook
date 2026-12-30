const test = require('node:test');
const assert = require('node:assert/strict');
const {join} = require('node:path');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const {create,compress,decodePage} = require('../../src/offline/offline.js');

const book = {id:'book:volume',bookId:'volume',title:'Том 1',first:1,last:5};
const issue = {...book,id:'issue:2',title:'Выпуск 2',first:2,last:3};
const page = new Blob(['jpeg'],{type:'image/jpeg'});

function memory() {
  let state = {items:[],sizes:new Map()};
  const pages = new Map(), transfers = [];
  const start = async () => async change => {
    const next = structuredClone(state);
    if (change) change(next,{put:(value,key) => pages.set(key,value),delete:key => pages.delete(key)});
    state = next;
    return structuredClone(state);
  };
  const load = async (id,n) => { transfers.push(n); return page; };
  return {start,load,pages,transfers};
}

test('overlapping downloads reuse pages, count bytes once and remove only unshared pages',async () => {
  const db = memory();
  const api = create(db);
  assert.equal(await api.ready,true);
  assert.equal(api.snapshot().limit,1024**3);
  assert.deepEqual(db.transfers,[]);
  await api.download(issue);
  assert.deepEqual(db.transfers,[2,3]);
  await api.download(book);
  await api.download(book);
  assert.deepEqual(db.transfers,[2,3,1,4,5]);
  assert.equal(api.snapshot().used,20);
  assert.equal(api.snapshot().items.length,2);
  assert.ok(api.snapshot().items.every(i => i.status === 'ready'));
  await api.remove(book.id);
  assert.equal(api.snapshot().used,8);
  assert.deepEqual([...db.pages.keys()],['volume/2','volume/3']);
  assert.ok(api.has('volume',3));
  assert.ok(!api.has('volume',1));
  await api.remove(issue.id);
  assert.equal(db.pages.size,0);
  assert.equal(api.snapshot().used,0);
});

test('cancel, reload without network and resume a partial range',async () => {
  const db = memory();
  const api = create(db);
  const observed = [];
  const unsubscribe = api.subscribe(({items:[item]}) => {
    if (!item) return;
    observed.push(item.done);
    if (item.done === 2) api.cancel(item.id);
  });
  await api.download(book);
  unsubscribe();
  assert.ok(observed.includes(1));
  // Two speculative transfers may have completed, but neither was committed.
  assert.deepEqual(db.transfers,[1,2,3,4]);
  assert.deepEqual([...db.pages.keys()],['volume/1','volume/2']);
  assert.equal(api.snapshot().items[0].status,'paused');
  const next = create(db);
  await next.ready;
  const [partial] = next.snapshot().items;
  assert.equal(partial.status,'paused');
  assert.equal(partial.done,2);
  await next.download(partial);
  assert.deepEqual(db.transfers,[1,2,3,4,3,4,5]);
  assert.deepEqual([...db.pages.keys()],['volume/1','volume/2','volume/3','volume/4','volume/5']);
  assert.equal(next.snapshot().items[0].status,'ready');
});

test('окно на три физических страницы ждёт запись первой, пропускает повторы и отменяется сразу',async()=>{
  const db = memory(), requests = [], aborted = [];
  const first = Promise.withResolvers(), third = Promise.withResolvers();
  const api = create({...db,peers:key=>key==='volume/2'?['volume/1']:[],
    load:async (id,n,signal)=>{
      requests.push(n);
      if (n===1) await first.promise;
      if (n===4) third.resolve();
      if (n>=4) await new Promise((_,reject)=>signal.addEventListener('abort',()=>{
        aborted.push(n);
        reject(signal.reason);
      }));
      return page;
    }
  });
  api.subscribe(({active,items})=>{ if (active && items[0]?.done===3) api.cancel(active); });
  const task = api.download(book);
  await third.promise;
  assert.deepEqual(requests,[1,3,4]);
  assert.equal(db.pages.size,0);
  first.resolve();
  await task;
  assert.deepEqual([...db.pages.keys()],['volume/1','volume/3']);
  assert.deepEqual(aborted,[4,5]);
  assert.equal(api.snapshot().items[0].reused,1);
});

test('новая ссылка закрывает отказавший запрос и не блокирует отменённый хвост',async()=>{
  const db = memory(), requests = [], aborted = Promise.withResolvers();
  let canLink=false;
  const api = create({...db,peers:key=>canLink && key==='volume/2'?['volume/1']:[],
    load:async (id,n,signal)=>{
      requests.push(n);
      if (n===1) await aborted.promise;
      if (n===2) throw TypeError('network');
      if (n===3 && !canLink) {
        await new Promise((_,reject)=>signal.addEventListener('abort',()=>{
          canLink=true;
          aborted.resolve();
          reject(signal.reason);
        }));
      }
      return page;
    }
  });
  await api.download({...book,last:3});
  assert.deepEqual(requests,[1,2,3,3]);
  assert.deepEqual([...db.pages.keys()],['volume/1','volume/3']);
  assert.equal(api.snapshot().items[0].status,'ready');
  assert.equal(api.snapshot().items[0].reused,1);
});

test('ранний отказ второй страницы отменяет хвост и сохраняет первую до повтора',async()=>{
  const db = memory(), first = Promise.withResolvers(), stopped = Promise.withResolvers();
  const requested = [];
  const api = create({...db,load:async (id,n,signal)=>{
    requested.push(n);
    if (n===1) return first.promise;
    if (n===2) throw TypeError('network');
    await new Promise((_,reject)=>signal.addEventListener('abort',()=>{
      stopped.resolve(n);
      reject(signal.reason);
    }));
  }});
  const task = api.download(book);
  assert.equal(await stopped.promise,3);
  assert.equal(db.pages.size,0);
  first.resolve(page);
  await assert.rejects(task,/соединение/);
  assert.deepEqual(requested,[1,2,3]);
  assert.deepEqual([...db.pages.keys()],['volume/1']);
  assert.equal(api.snapshot().items[0].status,'waiting');
});

test('автоматический резерв проверяет актуальность и запускает перевод один раз даже без новых JPEG',async()=>{
  const db = memory(), api = create(db), reserved = [];
  const item = {...issue,smart:true,issueId:'123'};
  const callback = row=>reserved.push(row.id);
  await api.download(item,null,undefined,callback,()=>false);
  await api.beginBackground(item,null,'panel-books-test',undefined,callback,()=>false);
  assert.equal(api.snapshot().items.length,0);
  await api.download(book);
  for (let i=0;i<2;i++) {
    assert.equal(await api.beginBackground(item,null,'panel-books-test',undefined,callback,()=>true),null);
  }
  assert.deepEqual(reserved,[issue.id]);
  assert.equal(api.snapshot().items[1].status,'ready');
});

test('Russian pages share overlapping ranges, count toward quota and go away with the last owner',async () => {
  const db = memory();
  const api = create({...db,decode:async () => page,maxBytes:24});
  await api.download({...issue,translate:true});
  await api.storeTranslation('volume',2,{});
  await api.download(book);
  assert.equal(api.snapshot().used,24);
  assert.deepEqual(api.snapshot().items.map(i => i.ru),[1,1]);
  assert.equal(api.snapshot().items[0].translate,undefined);
  await assert.rejects(api.storeTranslation('volume',3,{}),/места/);
  await api.remove(issue.id);
  assert.equal(api.translated('volume',2),true);
  await api.remove(book.id);
  assert.equal(db.pages.size,0);
  assert.equal(api.snapshot().used,0);
});

test('an in-flight translation cannot recreate a deleted download',async () => {
  const db = memory();
  let release;
  const api = create({...db,decode:() => new Promise(resolve => { release = resolve; })});
  await api.download(issue);
  const save = api.storeTranslation('volume',2,{});
  await new Promise(resolve => setImmediate(resolve));
  await api.remove(issue.id);
  release(page);
  await save;
  assert.equal(api.snapshot().used,0);
  assert.equal(db.pages.size,0);
});

test('a stale tab cannot duplicate an issue in another edition, and volume deletion keeps the issue',async () => {
  const db = memory();
  const original = create(db), second = create(db);
  await Promise.all([original.ready,second.ready]);
  const alternate = {...issue,bookId:'other',id:'other:2-3',issueId:'123'};
  await original.download({...issue,issueId:'123'});
  await second.download(alternate);
  assert.deepEqual(db.transfers,[2,3]);
  assert.equal(second.snapshot().items.length,1);
  assert.equal(second.snapshot().items[0].id,issue.id);
  await original.download(book);
  await original.remove(book.id);
  assert.deepEqual([...db.pages.keys()],['volume/2','volume/3']);
  await original.remove(issue.id);
  await original.download(issue); // A legacy entry without issueId.
  await second.download(alternate,items => items.find(i => i.bookId === 'volume' && i.first === 2));
  assert.equal(second.snapshot().items.length,1);
  assert.equal(second.snapshot().items[0].id,issue.id);
});

test('immediate cancel and remove drains the active request and resets storage counters',async () => {
  const db = memory();
  const api = create({...db,estimate:() => ({quota:32*1024**2+12,usage:0})});
  let removing;
  let left;
  api.subscribe(({active,available,items}) => {
    if (active && items[0]?.done === 1 && !removing) {
      left = available;
      api.cancel(active);
      removing = api.remove(active);
    }
  });
  await api.download(book);
  await removing;
  assert.equal(left,8);
  assert.equal(api.snapshot().active,null);
  assert.equal(api.snapshot().available,12);
  assert.equal(api.snapshot().used,0);
  assert.equal(api.snapshot().items.length,0);
  assert.equal(db.pages.size,0);
});

test('estimate reserve, byte limit and real quota errors preserve previous downloads',async () => {
  const db = memory();
  const api = create({...db,maxBytes:10});
  await api.download(issue);
  await assert.rejects(api.download(book),/места/);
  assert.equal(api.snapshot().used,8);
  assert.equal(api.snapshot().available,2);
  assert.equal(api.snapshot().items[0].status,'ready');
  assert.equal(api.snapshot().items[1].status,'error');
  const full = create({...db,estimate:() => ({quota:32*1024**2,usage:0})});
  await assert.rejects(full.download(book),/места/);
  assert.equal(full.snapshot().available,0);
  assert.equal(full.snapshot().used,8);
  const blocked = create({...db,load:async () => { throw new DOMException('quota','QuotaExceededError'); }});
  await assert.rejects(blocked.download(book),/места/);
  assert.deepEqual([...db.pages.keys()],['volume/2','volume/3']);
});

test('unsafe ranges, conflicting IDs and network errors do not create false positives',async () => {
  const db = memory();
  const api = create({...db,load:async (id,n) => {
    if (n === 3) throw new TypeError('network');
    return db.load(id,n);
  }});
  for (const bad of [{first:0},{last:1},{first:2.5},{last:Infinity},{bookId:'../api'}]) {
    await assert.rejects(api.download({...issue,...bad}),/Неверные/);
  }
  assert.equal(api.snapshot().items.length,0);
  await assert.rejects(api.download(issue),/соединение/);
  assert.equal(api.snapshot().items[0].status,'waiting');
  assert.equal(api.snapshot().items[0].done,1);
  assert.equal(api.has('volume',3),false);
  await assert.rejects(api.download({...issue,first:1}),/другие страницы/);
  await api.remove(issue.id);
  assert.equal(db.pages.size,0);
  const unavailable = create({supported:false});
  assert.equal(await unavailable.ready,false);
  await assert.rejects(unavailable.download(book),/HTTPS/);
});

test('only transient page requests wait for a connection, never damaged JPEGs or client errors',async t => {
  const {fetch,createImageBitmap} = global;
  t.after(() => {
    global.fetch = fetch;
    if (createImageBitmap) global.createImageBitmap = createImageBitmap;
    else delete global.createImageBitmap;
  });
  global.createImageBitmap = async () => { throw new TypeError('bad codec'); };
  for (const [status,wait] of [[200,false],[302,false],[404,false],[429,false],[501,false],[503,true],[504,true]]) {
    const db = memory();
    global.fetch = async () => new Response(page,{status});
    const api = create({start:db.start});
    await assert.rejects(api.download(issue));
    const [item] = api.snapshot().items;
    assert.equal(item.status,wait ? 'waiting' : 'error',String(status));
    assert.equal(!!item.retry,wait);
    assert.equal(api.snapshot().active,null);
    const reopened = create(db);
    await reopened.ready;
    assert.equal(reopened.snapshot().items[0].status,item.status);
  }
});

test('waiting items survive a restart and each retry token has exactly one owner',async () => {
  const db = memory();
  const failed = create({...db,load:async (id,n) => {
    if (n === 3) throw new TypeError('network');
    return db.load(id,n);
  }});
  await assert.rejects(failed.download({...issue,smart:true,issueId:'123'}));
  const other = {...book,id:'another',bookId:'another',first:3};
  await assert.rejects(failed.download(other));
  assert.deepEqual(db.transfers,[2,4,5]);
  assert.deepEqual([...db.pages.keys()],['volume/2']);
  const a = create(db), b = create(db);
  await Promise.all([a.ready,b.ready]);
  const [first,second] = a.snapshot().items;
  assert.equal(first.smart,true);
  assert.equal(first.retry.attempt,1);
  assert.ok(first.retry.at > 0 && first.retry.token);
  assert.notEqual(first.retry.token,second.retry.token);
  const attempts = await Promise.all([a.download(first,null,first.retry.token),b.download(first,null,first.retry.token)]);
  assert.deepEqual(attempts.sort(),[false,true]);
  assert.deepEqual(db.transfers,[2,4,5,3]);
  assert.deepEqual([...db.pages.keys()],['volume/2','volume/3']);
  await a.refresh();
  assert.equal(a.snapshot().items[0].status,'ready');
  assert.equal(a.snapshot().items[0].retry,undefined);
  assert.deepEqual(a.snapshot().items[1].retry,second.retry);
  assert.equal(await a.pauseRetry(second.id,second.retry.token),true);
  assert.equal(await b.download(second,null,second.retry.token),false);
  assert.equal(b.snapshot().items[1].status,'paused');
  await a.remove(second.id);
  assert.equal(await b.beginBackground(second,null,'panel-books-stale',second.retry.token),null);
  assert.equal(b.snapshot().items.length,1);
});

test('a late network rejection cannot queue a removed or replaced copy',async () => {
  const db = memory();
  let release, started;
  const pending = new Promise((_,reject) => { release = reject; });
  const loading = new Promise(resolve => { started = resolve; });
  const first = create({...db,load:() => { started(); return pending; }});
  const second = create(db);
  const old = first.download(issue);
  await loading;
  await second.remove(issue.id);
  await second.beginBackground(issue,null,'panel-books-new');
  await second.finishBackground('panel-books-new');
  release(new TypeError('network'));
  await assert.rejects(old);
  await second.refresh();
  assert.equal(second.snapshot().items[0].status,'paused');
});

test('два кодека доступны только для двух малых JPEG на достаточно мощном устройстве',async t=>{
  const nav = Object.getOwnPropertyDescriptor(global,'navigator');
  const device = {hardwareConcurrency:8,deviceMemory:8};
  t.mock.method(global.crypto.subtle,'digest',async()=>new ArrayBuffer(32));
  Object.defineProperty(global,'navigator',{configurable:true,value:device});
  t.after(()=>{
    Object.defineProperty(global,'navigator',nav);
    delete global.OffscreenCanvas;
    delete global.createImageBitmap;
  });
  let peak,active=0;
  global.createImageBitmap=async()=>({width:200,height:200,close(){}});
  global.OffscreenCanvas=class {
    getContext(){return {drawImage(){}};}
    async convertToBlob() {
      peak=Math.max(peak,++active);
      await new Promise(resolve=>setImmediate(resolve));
      active--;
      return new Blob(['w'],{type:'image/webp'});
    }
  };
  const header = (side,marker=192)=>new Uint8Array([
    255,216,255,224,0,2,255,marker,0,11,8,side>>8,side&255,side>>8,side&255,1,1,17,0
  ]);
  const small=header(2000), large=header(2001);
  async function measure(...images) {
    peak=0;
    await Promise.all(images.map((bytes,i)=>decodePage({
      status:200,headers:new Headers({'Content-Type':'image/jpeg'}),
      blob:async()=>new Blob([bytes],{type:'image/jpeg'})
    },i+1)));
    return peak;
  }
  assert.equal(await measure(small,header(1280,194),small),2);
  assert.equal(await measure(large,small),1);
  assert.equal(await measure(small,large),1);
  assert.equal(await measure(small,page),1);
  assert.equal(await measure(small,header(600,201)),1);
  device.hardwareConcurrency=4;
  assert.equal(await measure(small,small),1);
  device.hardwareConcurrency=8;
  delete device.deviceMemory;
  assert.equal(await measure(small,small),1);
});

test('WebP conversion caps the width, preserves aspect and skips larger encodings',async t => {
  t.after(() => { delete global.Image; delete global.document; });
  global.Image = class {
    naturalWidth = 2400;
    naturalHeight = 3600;
    async decode() {}
  };
  let output;
  global.document = {createElement:() => ({
    getContext:() => ({drawImage:(_img,x,y,w,h) => assert.deepEqual([x,y,w,h],[0,0,1440,2160])}),
    toBlob(resolve,type,q) {
      assert.equal(type,'image/webp');
      assert.equal(q,0.84);
      resolve(output);
    }
  })};
  output = new Blob(['w'],{type:'image/webp'});
  assert.equal(await compress(page),output);
  output = new Blob(['larger'],{type:'image/webp'});
  assert.equal(await compress(page),page);
});

test('worker installs only shell assets, refreshes the index and keeps API/third-party requests out',async () => {
  const handlers = {}, saved = new Map(), calls = [];
  const base = 'https://panel.test/';
  const key = request => request.url || request;
  const thumbs = new Map();
  function store(data) {
    return {
      put:async (request,response) => data.set(key(request),response.clone()),
      match:async request => data.get(key(request))?.clone(),
      keys:async () => [...data.keys()],
      delete:async request => data.delete(key(request))
    };
  }
  let online = true, count = 5;
  const {coverURL} = create({supported:false,coverIndex:{sample:2}});
  const story = 'sample';
  const art = coverURL(story);
  assert.equal(art,'library/sample/2.jpg?cover');
  assert.equal(coverURL('volume'),'library/volume/cover.jpg');
  const network = async request => {
    const url = key(request);
    calls.push(url);
    if (!online) throw Error('offline');
    if (url.endsWith('index.json')) return Response.json([
      {id:'volume',title:'Том',pages:count},
      {id:story,title:'История',pages:6},
      ...Array.from({length:65},(_,i) => ({id:'vol-'+i,title:'Book',pages:1}))
    ]);
    if (url.endsWith('vol-64/cover.jpg')) return new Response(new Blob([new Uint8Array(1024**2+1)],{type:'image/jpeg'}));
    if (url === base+art) return new Response(new Blob(['title'],{type:'image/jpeg'}));
    if (url.endsWith('.jpg')) return new Response(page);
    return new Response('Panel',{headers:{'Content-Type':'text/html'}});
  };
  const code = readFileSync(join(__dirname,'..','..','src','offline','sw.js'),'utf8')
    .replace('/* COVER_PAGES */{}','{"sample":2}')
    .replace('/* PANEL_ASSETS */[]','["manifest.webmanifest","icon.png"]');
  const context = {
    self:{registration:{scope:base},addEventListener:(name,fn) => { handlers[name]=fn; },skipWaiting:async()=>{}},
    fetch:network,caches:{open:async name=>store(name.startsWith('panel-shell-') ? saved : thumbs)},
    URL,Response,AbortController,setTimeout,clearTimeout
  };
  runInNewContext(code,context);
  let installing;
  handlers.install({waitUntil:promise => { installing = promise; }});
  await installing;
  assert.deepEqual(calls.sort(),[base,base+'icon.png',base+'library/index.json',base+'manifest.webmanifest']);
  function request(path,method='GET',mode='cors') {
    let reply;
    handlers.fetch({request:{url:new URL(path,base).href,method,mode},waitUntil:() => {},respondWith:promise => { reply=promise; }});
    return reply;
  }
  assert.equal(request('api/progress'),undefined);
  assert.equal(request('api/progress','POST'),undefined);
  assert.equal(request('https://outside.test/library/volume/1.jpg'),undefined);
  assert.equal(request('library/not-a-page.html'),undefined);
  // A browser with blocked IndexedDB must still read online.
  assert.equal(await (await request('library/volume/2.jpg')).text(),'jpeg');
  assert.equal(saved.has(base+'library/volume/2.jpg'),false);
  await request('library/unknown/cover.jpg');
  await request('library/vol-64/cover.jpg');
  assert.equal(thumbs.size,0);
  for (let i=0;i<64;i++) await request('library/vol-'+i+'/cover.jpg');
  await request('library/volume/cover.jpg');
  assert.equal(thumbs.size,64);
  assert.equal(thumbs.has(base+'library/vol-0/cover.jpg'),false);
  assert.equal(request('library/volume/2.jpg?cover'),undefined);
  assert.equal(await (await request(art)).text(),'title');
  assert.equal(await (await request('library/'+story+'/2.jpg')).text(),'jpeg');
  assert.equal(thumbs.has(base+'library/'+story+'/2.jpg'),false);
  count = 10;
  await request('library/index.json');
  online = false;
  context.self.navigator = {onLine:false};
  context.indexedDB = {open:() => {
    const open = {result:{close(){},transaction() {
      const tx = {objectStore:() => ({get:k => ({result:k === 'volume/3' ? page : null})})};
      queueMicrotask(() => tx.oncomplete());
      return tx;
    }}};
    queueMicrotask(() => open.onsuccess());
    return open;
  }};
  const callsBefore = calls.length;
  assert.equal(await (await request(art)).text(),'title');
  assert.equal(await (await request('library/volume/3.jpg')).text(),'jpeg');
  assert.equal(calls.length,callsBefore);
  assert.equal(await (await request('index.html','GET','navigate')).text(),'Panel');
  assert.equal(await (await request('library/volume/cover.jpg')).text(),'jpeg');
  assert.equal((await (await request('library/index.json')).json())[0].pages,10);
});

const alternate = {bookId:'other',title:'Том 2',id:'other:12-13',first:12,last:13};
const task1 = 'panel-books-aaaaaaaa-aaaa-4aaa-baaa-aaaaaaaaaaaa';
const task2 = 'panel-books-bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const decoded = async response => response.blob();

test('a background transfer continues without a document and preserves existing and future aliases',async () => {
  const db = memory();
  const match = (key,visual) => key === 'volume/5' ? ['volume/4'] : peers(key,visual);
  const client = create({...db,peers:match});
  await client.download(alternate);
  const job = await client.beginBackground({...book,reuse:true},undefined,task1);
  assert.deepEqual(job.numbers,[1,4]);
  assert.equal(job.token,task1);
  assert.equal(job.startedAt,job.updatedAt);
  assert.equal(client.snapshot().active,book.id);
  assert.equal(client.snapshot().items[1].done,2);
  assert.ok(client.has('volume',3));
  assert.ok(!client.has('volume',5));
  await client.remove(alternate.id);
  assert.equal(client.snapshot().used,8);
  const worker = create({...db,decode:decoded});
  await worker.ready;
  assert.equal(worker.background().token,task1);
  assert.equal(await worker.storeBackground(task1,2,new Response(page)),false);
  assert.equal(await worker.storeBackground(task1,4,new Response(page)),true);
  assert.equal(worker.has('volume',5),true);
  assert.equal(await worker.storeBackground(task1,4,new Response(page)),false);
  assert.equal(await worker.storeBackground(task1,1,new Response(page)),true);
  assert.equal(await worker.finishBackground(task1),true);
  await client.refresh();
  assert.equal(client.snapshot().active,null);
  assert.equal(client.background(),null);
  assert.equal(client.snapshot().items[0].status,'ready');
  assert.equal(client.snapshot().items[0].reused,3);
  assert.equal(client.snapshot().used,16);
  await client.remove(book.id);
  assert.equal(db.pages.size,0);
  assert.equal(client.snapshot().used,0);
});

test('a stale background event cannot overwrite a restarted or removed transfer',async () => {
  const db = memory();
  let release,started;
  const gate = new Promise(resolve => { release = resolve; });
  const decoding = new Promise(resolve => { started = resolve; });
  const client = create(db);
  const worker = create({...db,decode:async () => { started(); await gate; return page; }});
  await client.beginBackground(book,null,task1);
  const saving = worker.storeBackground(task1,1,new Response(page));
  await decoding;
  await client.remove(book.id);
  assert.equal(client.background(),null);
  await client.beginBackground(book,null,task2);
  release();
  assert.equal(await saving,false);
  assert.equal(await worker.finishBackground(task1),false);
  assert.equal(await worker.finishBackground(null),false);
  assert.equal(worker.background().token,task2);
  assert.equal(db.pages.size,0);
  await client.remove(book.id);
  assert.equal(await worker.storeBackground(task2,2,new Response(page)),false);
  assert.equal(await worker.finishBackground(task2),false);
  assert.equal(db.pages.size,0);
});

test('background reservation excludes another tab, interrupted records resume in foreground',async () => {
  const db = memory();
  const client = create(db), second = create({...db,decode:decoded});
  await Promise.all([client.ready,second.ready]);
  await assert.rejects(client.beginBackground(book,null,'bad'),/идентификатор/);
  await client.beginBackground(book,null,task1);
  await assert.rejects(second.beginBackground(issue,null,task2),/идёт загрузка/);
  await assert.rejects(second.download(issue),/идёт загрузка/);
  assert.equal(await second.storeBackground(task1,3,new Response(page)),true);
  await second.finishBackground(task1,'Сеть недоступна');
  const next = create(db);
  await next.ready;
  assert.equal(next.snapshot().items[0].error,'Сеть недоступна');
  assert.equal(next.snapshot().items[0].done,1);
  const exists = items => items.some(item => item.id === book.id);
  const retry = await next.beginBackground(book,exists,task2);
  assert.deepEqual(retry.numbers,[1,2,4,5]);
  await next.finishBackground(task2);
  assert.equal(next.snapshot().items[0].status,'paused');
  await next.download(book,exists);
  assert.deepEqual(db.transfers,[1,2,4,5]);
  assert.equal(next.snapshot().items[0].status,'ready');
  assert.equal(await next.beginBackground(issue,null,task1),null);
  assert.equal(next.snapshot().items[1].status,'ready');
  assert.equal(next.background(),null);
});

test('retry carries backoff and page progress across browser, worker and foreground',async () => {
  const db = memory();
  const client = create({...db,load:async () => { throw new DOMException('timeout','TimeoutError'); }});
  await assert.rejects(client.download({...issue,reuse:false,issueId:'123',smart:true}));
  const [first] = client.snapshot().items;
  await client.pinArc(new Set([first.issueId]));
  const worker = create({...db,decode:decoded});
  const job = await worker.beginBackground({...first,reuse:true},null,task1,first.retry.token);
  assert.equal(job.reuse,false);
  assert.equal(await client.beginBackground(first,null,task2,first.retry.token),null);
  assert.equal(await worker.storeBackground(task1,2,new Response(page)),true);
  assert.equal(await worker.finishBackground(task1,'Сеть недоступна',true),true);
  await client.refresh();
  const [next] = client.snapshot().items;
  assert.equal(next.status,'waiting');
  assert.equal(next.done,1);
  assert.equal(next.arc,true);
  assert.ok(!next.smart);
  assert.equal(next.retry.attempt,2);
  assert.notEqual(next.retry.token,first.retry.token);
  assert.equal(await client.pauseRetry(issue.id,first.retry.token),false);
  await assert.rejects(client.download(next,null,next.retry.token));
  assert.equal(client.snapshot().items[0].retry.attempt,3);
  const manual = await worker.beginBackground(issue,null,task2);
  assert.deepEqual(manual.numbers,[3]);
  await worker.finishBackground(task2,'',true);
  assert.equal(worker.snapshot().items[0].retry.attempt,1);
  const online = create(db);
  await online.ready;
  const [last] = online.snapshot().items;
  await online.download(last,null,last.retry.token);
  assert.deepEqual(db.transfers,[3]);
  assert.equal(online.snapshot().items[0].status,'ready');
});

test('pause wins on either side of the background failure transaction and preserves received pages',async () => {
  for (const before of [true,false]) {
    const db = memory();
    const client = create(db), worker = create({...db,decode:decoded});
    await client.beginBackground(issue,null,task1);
    if (before) assert.equal(await client.requestPause(task1),true);
    await worker.storeBackground(task1,2,new Response(page));
    assert.equal(await worker.finishBackground(task1,'Сеть недоступна',true),true);
    if (!before) {
      assert.equal(worker.snapshot().items[0].status,'waiting');
      assert.equal(await client.requestPause(task1),true);
    }
    await client.refresh();
    const [item] = client.snapshot().items;
    assert.equal(item.status,'paused');
    assert.equal(item.done,1);
    assert.equal(item.retry,undefined);
    assert.equal(item.error,'');
    await worker.beginBackground(item,null,task2);
    assert.equal(await client.requestPause(task1),false);
    await worker.finishBackground(task2,'',true);
    assert.equal(await client.requestPause(task1),false);
    assert.equal(client.snapshot().items[0].status,'waiting');
  }
});

test('pause can cancel a foreground retry even after its metadata was written',async () => {
  const db = memory();
  const start = async () => {
    const tx = await db.start();
    return async change => {
      const state = await tx(change);
      if (state.items[0]?.retry) api.cancel(issue.id);
      return state;
    };
  };
  const api = create({start,load:async () => { throw new TypeError('network'); }});
  await api.download(issue);
  const next = create(db);
  await next.ready;
  assert.equal(next.snapshot().items[0].status,'paused');
});

test('a failed storage reservation can retire its retry token without clearing another attempt',async () => {
  const db = memory();
  const api = create(db);
  await api.beginBackground(issue,null,task1);
  await api.finishBackground(task1,'',true);
  const [item] = api.snapshot().items;
  const full = create({...db,maxBytes:0});
  await assert.rejects(full.beginBackground(item,null,task2,item.retry.token),{code:'STORAGE'});
  assert.equal(await full.pauseRetry(item.id,item.retry.token,'Мало места'),true);
  await api.refresh();
  const [next] = api.snapshot().items;
  assert.equal(next.status,'error');
  assert.equal(next.error,'Мало места');
  assert.equal(next.retry,undefined);
  assert.equal(await api.beginBackground(item,null,task2,item.retry.token),null);
});

test('background quota and invalid JPEG errors preserve committed pages without false completion',async () => {
  const db = memory(), api = create({...db,maxBytes:7,decode:decoded});
  await api.beginBackground(issue,null,task1);
  const worker = create({...db,maxBytes:7});
  await assert.rejects(worker.storeBackground(task1,2,new Response('error',{status:404})),{code:'PAGE'});
  await assert.rejects(worker.storeBackground(task1,2,new Response('HTML')),{code:'PAGE'});
  assert.equal(await api.storeBackground(task1,2,new Response(page)),true);
  await assert.rejects(api.storeBackground(task1,3,new Response(page)),{code:'STORAGE',message:/места/});
  assert.equal(await api.finishBackground(task1),true);
  assert.equal(api.snapshot().items[0].status,'paused');
  assert.deepEqual([...db.pages.keys()],['volume/2']);
  assert.equal(api.snapshot().used,4);
});

test('service worker compression uses a bounded WebP canvas, closes the bitmap and releases the surface',async t => {
  let closed = false, surface;
  t.after(() => { delete global.OffscreenCanvas; delete global.createImageBitmap; });
  global.createImageBitmap = async () => ({width:2400,height:3600,close() {closed = true;}});
  global.OffscreenCanvas = class {
    constructor(w,h) { this.width = w; this.height = h; surface = this; }
    getContext() { return {drawImage:(_img,x,y,w,h) => assert.deepEqual([x,y,w,h],[0,0,1440,2160])}; }
    async convertToBlob(options) {
      assert.deepEqual(options,{type:'image/webp',quality:0.84});
      return new Blob(['w'],{type:'image/webp'});
    }
  };
  const db = memory(), api = create(db);
  await api.beginBackground(issue,null,task1);
  await api.storeBackground(task1,2,new Response(page));
  assert.ok(closed);
  assert.equal(surface.width+surface.height,0);
  assert.equal(db.pages.get('volume/2').type,'image/webp');
});
function peers(key,visual) {
  const pairs = [['volume/2','other/12']];
  if (visual) pairs.push(['volume/3','other/13']);
  return pairs.find(pair => pair.includes(key))?.filter(other => key !== other) || [];
}

test('planning and saving in either direction share unique bytes even at the quota limit',async () => {
  for (const [source,target] of [[issue,alternate],[alternate,issue]]) {
    for (const sourceFirst of [true,false]) {
      const db = memory();
      const api = create({...db,peers,maxBytes:8});
      await api.download(source);
      assert.deepEqual(api.plan(target),{total:2,saved:0,exact:1,visual:1,reused:2,missing:0});
      assert.deepEqual(api.plan({...target,reuse:false}),{total:2,saved:0,exact:1,visual:0,reused:1,missing:1});
      await api.download(target);
      assert.equal(db.transfers.length,2);
      assert.equal(api.snapshot().items[1].reused,2);
      assert.equal(api.snapshot().items[1].reusedBytes,8);
      assert.equal(api.snapshot().items[1].status,'ready');
      assert.equal(api.snapshot().used,8);
      const next = create(db); // Neither map nor network is needed to read the aliases.
      await next.ready;
      assert.equal(next.plan(target).saved,2);
      const [remove,keep] = sourceFirst ? [source,target] : [target,source];
      await next.remove(remove.id);
      assert.equal(next.snapshot().used,8);
      assert.equal(next.has(keep.bookId,keep.first),true);
      assert.equal(next.has(keep.bookId,keep.last),true);
      await next.remove(keep.id);
      assert.equal(next.snapshot().used,0);
      assert.equal(db.pages.size,0);
    }
  }
});

test('same-volume exact repeats are forecast as one request and survive overlapping removals',async () => {
  const db = memory();
  const api = create({...db,peers:key => key === 'volume/3' ? ['volume/2'] : []});
  await api.ready;
  const before = api.plan({...book,reuse:false});
  assert.deepEqual(before,{total:5,saved:0,exact:1,visual:0,reused:1,missing:4});
  await api.download({...book,reuse:false});
  assert.deepEqual(db.transfers,[1,2,4,5]);
  assert.equal(db.transfers.length,before.missing);
  const last = {...issue,first:3};
  await api.download(last);
  await api.remove(book.id);
  assert.deepEqual([...db.pages.keys()],['volume/2']);
  assert.equal(api.has('volume',3),true);
  assert.equal(api.snapshot().items[0].status,'ready');
  await api.remove(last.id);
  assert.equal(db.pages.size,0);
});

test('interruption, reload and explicit choice when continuing an older transfer',async () => {
  for (const policy of [undefined,false,true]) {
    const db = memory();
    const api = create({...db,peers});
    await api.download(issue);
    const tx = await db.start();
    await tx(data => { data.items.push(alternate); }); // Legacy metadata without a reuse flag.
    const options = policy === undefined ? alternate : {...alternate,reuse:policy};
    const stop = api.subscribe(({active,items}) => {
      if (active === alternate.id && items[1]?.done === 1) api.cancel(active);
    });
    await api.download(options);
    stop();
    assert.equal(api.snapshot().items[1].status,'paused');
    const next = create({...db,peers});
    await next.ready;
    assert.equal(next.snapshot().items[1].reuse,policy);
    await next.download(alternate);
    assert.equal(next.snapshot().items[1].status,'ready');
    assert.equal(next.snapshot().items[1].reused,policy ? 2 : 1);
    assert.deepEqual(db.transfers,policy ? [2,3] : [2,3,13]);
  }
});

test('a visual alias is never a second-hop source and explicit exact-only stays exact',async () => {
  const db = memory();
  const api = create({...db,peers:(key,visual) =>
    key === 'third/1' ? ['other/13'] : peers(key,visual)});
  await api.download(issue);
  await api.download(alternate);
  const another = {id:'third',bookId:'third',title:'Третий',first:1,last:1,reuse:false};
  assert.equal(api.plan(another).missing,1);
  await api.download(another);
  assert.deepEqual(db.transfers,[2,3,1]);
  await api.remove(alternate.id);
  assert.equal(api.snapshot().used,12);
});

test('switching a paused download to original pages affects only its missing pages',async () => {
  const db = memory();
  const api = create({...db,peers:(key,visual) => visual && key.startsWith('other/') ?
    ['volume/'+(Number(key.split('/')[1])-10)] : []});
  await api.download(issue);
  const stop = api.subscribe(({active,items}) => {
    if (active === alternate.id && items[1]?.done === 1) api.cancel(active);
  });
  await api.download({...alternate,reuse:true});
  stop();
  assert.equal(api.snapshot().items[1].reused,1);
  await api.download({...alternate,reuse:false});
  const target = api.snapshot().items[1];
  assert.equal(target.reuse,false);
  assert.equal(target.reused,1);
  assert.deepEqual(db.transfers,[2,3,13]);
  await api.remove(issue.id);
  assert.deepEqual([...db.pages.keys()],['volume/2','other/13']);
  await api.remove(alternate.id);
  assert.equal(db.pages.size,0);
});

test('older workers disable new aliases, refreshing does not merge or delete existing physical copies',async () => {
  const db = memory();
  let permitted = false;
  const api = create({...db,peers,canReuse:async () => permitted});
  await api.download(issue);
  assert.equal(api.plan(alternate).reused,0);
  permitted = true;
  await api.refresh();
  assert.equal(api.plan(alternate).reused,2);
  permitted = false; // A stale client appeared after the estimate.
  await api.download(alternate);
  permitted = true;
  await api.refresh();
  assert.equal(api.snapshot().used,16);
  assert.equal(db.pages.size,4);
  assert.equal(api.plan(alternate).saved,2);
  await api.remove(issue.id);
  assert.deepEqual([...db.pages.keys()],['other/12','other/13']);
});

test('the worker reads a shared blob without a fetch, and falls back on missing data',async () => {
  const handlers = {}, network = [], base = 'https://panel.test/';
  const aliases = new Map([['other/12','volume/2'],['other/13','missing/5']]);
  const indexedDB = {open:() => {
    const open = {result:{close(){},transaction() {
      let pending = 0;
      const tx = {objectStore:name => ({get:key => {
        pending++;
        const req = {result:name === 'metadata' ? {aliases} : key === 'volume/2' ? page : null};
        queueMicrotask(() => {
          req.onsuccess?.();
          if (!--pending) tx.oncomplete();
        });
        return req;
      }})};
      return tx;
    }}};
    queueMicrotask(() => open.onsuccess());
    return open;
  }};
  let tabs = [];
  runInNewContext(readFileSync(join(__dirname,'..','..','src','offline','sw.js'),'utf8'),{
    self:{registration:{scope:base},addEventListener:(name,fn) => { handlers[name]=fn; },
      clients:{matchAll:async () => tabs}},
    fetch:async req => { network.push(req.url); return new Response('network'); },
    URL,Response,indexedDB,MessageChannel,setTimeout,clearTimeout
  });
  async function check() {
    let reply,done;
    handlers.message({source:{id:'self'},data:'panel:aliases:check-v1',
      ports:[{postMessage:value => { reply = value; }}],waitUntil:promise => { done = promise; }});
    await done;
    return reply;
  }
  assert.equal(await check(),true);
  tabs = [{url:base,id:'another',postMessage:(_msg,[port]) => { port.postMessage(true); port.close(); }}];
  assert.equal(await check(),true);
  tabs = [{url:base,id:'old',postMessage:(_msg,[port]) => port.close()}];
  assert.equal(await check(),false);
  async function read(key) {
    let response;
    const request = {method:'GET',url:base+'library/'+key+'.jpg'};
    handlers.fetch({request,respondWith:p => { response = p; }});
    return (await response).text();
  }
  assert.equal(await read('other/12'),'jpeg');
  assert.equal(await read('volume/2'),'jpeg');
  assert.equal(network.length,0);
  assert.equal(await read('other/13'),'network');
  assert.equal(network.length,1);
});

const frames = [{x:0,y:0,w:1,h:1,polygon:[[0,0],[1,0],[1,1],[0,1]]}];
const resultFor = (api,sha256='a'.repeat(64)) => ({panels:structuredClone(frames),version:api.panelVersion,sha256});

test('partial downloads persist sanitized Jev frames, skip translations and invalidate old versions',async () => {
  const db = memory();
  const api = create({...db,decode:decoded});
  const stop = api.subscribe(({items:[item]}) => {
    if (item?.done===2) api.cancel(item.id);
  });
  await api.download(book);
  stop();
  await api.storeTranslation('volume',1,new Response(page));
  assert.deepEqual(api.missingPanels().map(t => t.page),[1,2]);
  assert.equal(api.panelTarget('volume',3),undefined);
  const target = api.panelTarget('volume',1);
  const response = resultFor(api);
  response.panels[0].extra = 'ignore';
  assert.equal(await api.storePagePanels(target,response),true);
  response.panels[0].polygon[0][0] = 0.9;
  assert.deepEqual(api.pagePanels('volume',1),frames);
  const again = create(db);
  await again.ready;
  assert.deepEqual(again.pagePanels('volume',1),frames);
  again.pagePanels('volume',1)[0].polygon[0][0] = 0.4;
  assert.deepEqual(again.pagePanels('volume',1),frames);
  assert.equal(again.snapshot().items[0].panels,1);
  assert.deepEqual(again.missingPanels().map(t => t.page),[2]);
  assert.equal(again.snapshot().used,3*page.size);
  const tx = await db.start();
  await tx(data => { data.panelPages.get('volume/1').version = 'old'; });
  await again.refresh();
  assert.equal(again.snapshot().items[0].panels,0);
  assert.equal(again.pagePanels('volume',1),undefined);
  assert.deepEqual(again.missingPanels().map(t => t.page),[1,2]);
});

test('a late layout cannot restore a deleted page or replace the same key after a fresh download',async () => {
  const db = memory();
  const old = create(db);
  const owner = create(db);
  await owner.download(issue);
  await old.refresh();
  const stale = old.panelTarget('volume',2);
  const result = resultFor(old);
  await owner.remove(issue.id);
  assert.equal(await old.storePagePanels(stale,result),false);
  assert.equal(old.pagePanels('volume',2),undefined);
  await owner.download(issue);
  assert.notEqual(owner.panelTarget('volume',2).token,stale.token);
  assert.equal(await old.storePagePanels(stale,result),false);
  const fresh = owner.panelTarget('volume',2);
  assert.equal(await owner.storePagePanels(fresh,result),true);
  const other = {...result,panels:[{x:0,y:0,w:.5,h:.5}]};
  assert.equal(await old.storePagePanels(fresh,other),false);
  assert.deepEqual(old.pagePanels('volume',2),frames);
  assert.equal(await old.storePagePanels(stale,other,true),false);
  await old.storePageDialogues('volume',2,frames,stale.token);
  assert.equal(old.pageDialogues('volume',2),undefined);
  assert.equal(await old.storePagePanels(fresh,other,true),true);
  assert.equal(await old.storePagePanels(fresh,result),false);
  assert.deepEqual(old.pagePanels('volume',2),other.panels);
});

test('shared originals keep a single layout until the last alias and automatic owner disappear',async () => {
  const db = memory();
  const api = create({...db,peers});
  await api.download({...issue,smart:true,issueId:'123'});
  await api.download(alternate);
  assert.equal(api.missingPanels().length,2);
  for (const n of [2,3]) {
    const target = api.panelTarget('other',n+10);
    assert.deepEqual(target,api.panelTarget('volume',n));
    assert.equal(target.bookId,'volume');
    await api.storePagePanels(target,resultFor(api));
  }
  assert.deepEqual(api.snapshot().items.map(i => i.panels),[2,2]);
  await api.remove(issue.id,'123');
  assert.deepEqual(api.pagePanels('other',13),frames);
  assert.deepEqual(api.missingPanels(),[]);
  await api.remove(alternate.id);
  const read = await db.start();
  assert.equal((await read()).panelPages.size,0);
  assert.equal(api.pagePanels('volume',3),undefined);
  await api.download({...alternate,reuse:false});
  assert.equal(api.pagePanels('other',13),undefined);
  assert.equal(api.panelTarget('other',13).bookId,'other');
});

test('legacy downloads accept current layouts without storing or reading JPEG copies',async () => {
  const db = memory();
  const write = await db.start();
  await write(data => {
    data.items.push(issue);
    data.sizes.set('volume/2',page.size);
  });
  const api = create(db);
  await api.ready;
  const [target] = api.missingPanels();
  assert.equal(target.sha256,undefined);
  const response = resultFor(api);
  for (const invalid of [
    {...response,version:'old'},
    {...response,sha256:''},
    {...response,panels:[]},
    {...response,panels:[{x:0,y:0,w:NaN,h:1}]},
    {...response,panels:[{...frames[0],polygon:[[0,0],[1,1],[2,0]]}]},
  ]) assert.equal(await api.storePagePanels(target,invalid),false);
  assert.equal(await api.storePagePanels(target,response),true);
  assert.deepEqual(api.pagePanels('volume',2),frames);
  await api.remove(issue.id);
  await api.download(issue);
  assert.equal(await api.storePagePanels(target,response),false);
});

test('foreground and worker downloads pin Jev to the JPEG digest before WebP compression',async t => {
  const original = global.fetch;
  t.after(() => {
    global.fetch = original;
    delete global.createImageBitmap;
    delete global.OffscreenCanvas;
  });
  global.fetch = async () => new Response(page);
  global.createImageBitmap = async () => ({width:100,height:150,close(){}});
  global.OffscreenCanvas = class {
    getContext() { return {drawImage(){}}; }
    async convertToBlob() { return new Blob(['a'],{type:'image/webp'}); }
  };
  const expected = require('node:crypto').createHash('sha256').update('jpeg').digest('hex');
  const db = memory();
  const api = create({start:db.start});
  await api.download({...book,last:1});
  await api.beginBackground(issue,undefined,task1);
  assert.equal(await api.storeBackground(task1,2,new Response(page)),true);
  for (const n of [1,2]) {
    const target = api.panelTarget('volume',n);
    assert.equal(db.pages.get('volume/'+n).type,'image/webp');
    assert.equal(target.sha256,expected);
    assert.equal(await api.storePagePanels(target,resultFor(api)),false);
    assert.equal(await api.storePagePanels(target,resultFor(api,expected)),true);
  }
  assert.deepEqual(api.missingPanels(),[]);
});
