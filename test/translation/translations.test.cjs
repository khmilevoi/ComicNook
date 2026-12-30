const test = require('node:test');
const assert = require('node:assert/strict');
const {create} = require('../../src/translation/translations.js');

function library(translate = false) {
  const item = {id:'book:1-4',bookId:'book',first:1,last:4,total:4,ru:0,status:'ready',translate};
  const data = {ready:[1],pending:[3],failed:[4]};
  const saved = new Set(), requests = [], posts = [];
  const store = {
    snapshot:() => ({items:[item],ready:true}),
    translated:(id,n) => saved.has(n),has:() => true,
    storeTranslation:async (id,n) => { saved.add(n);item.ru=saved.size; },
  };
  const env = {
    navigator:{onLine:true},dispatchEvent(){},confirm:() => false,
    async fetch(url,options) {
      requests.push(url);
      if (url.includes('?ids=')) return Response.json({book:data});
      if (options.method === 'POST') {
        const body = JSON.parse(options.body);
        assert.equal(options.headers['X-Panel'],'1');
        posts.push(body);
        if (typeof body.paused === 'boolean') {
          data.paused=body.paused;
          return Response.json(data);
        }
        if (data.paused) return Response.json({status:'paused',paused:true},{status:409});
        if (body.page) return Response.json({status:'queued'},{status:202});
        for (const n of body.pages) {
          data.pending.push(n);
          data.failed = data.failed.filter(v=>v!==n);
        }
      }
      return Response.json(data);
    }
  };
  return {api:create(store,env),env,item,requests,posts,data,saved,store};
}

test('ready JPEGs overlap by two, save in order and never revert a newer local revision',async()=>{
  const {api,env,store,saved,data,posts} = library();
  const revisions = new Map(), waiting = Promise.withResolvers(), overlap = Promise.withResolvers();
  const fetch = env.fetch, started = [];
  data.ready = [1,2,3,4];
  data.revisions = {2:'2'.repeat(64)};
  store.translationRevision = (_,n)=>revisions.get(n);
  env.fetch = async (url,options)=>{
    if (url.includes('?ids=')) return fetch(url,options);
    assert.equal(options.method,undefined);
    started.push(url);
    if (url.endsWith('1.jpg')) await waiting.promise;
    if (started.length===2) overlap.resolve();
    return new Response('jpeg');
  };
  const running = api.sync();
  await overlap.promise;
  assert.deepEqual(started,['/api/translation/book/1.jpg','/api/translation/book/2.jpg?revision='+data.revisions[2]]);
  assert.deepEqual([...saved],[]);
  revisions.set(2,'f'.repeat(64));
  waiting.resolve();
  await running;
  assert.deepEqual([...saved],[1,3,4]);
  assert.deepEqual(posts,[]);
});

test('a live hidden tab finishes the confirmed batch but starts no new polls or paid work',async()=>{
  const {api,env,item,data,saved,requests,posts} = library();
  const original = env.fetch, started = Promise.withResolvers(), release = Promise.withResolvers();
  env.document = {hidden:false};
  data.ready = [1,2,3];
  env.fetch = async (url,options)=>{
    if (url.endsWith('1.jpg')) {
      started.resolve();
      await release.promise;
      assert.equal(options.signal.aborted,false);
    }
    return original(url,options);
  };
  const running = api.sync();
  await started.promise;
  env.document.hidden = true;
  api.refresh();
  release.resolve();
  await running;
  await api.sync();
  await api.smart({...item,smart:true},null,()=>true);
  assert.deepEqual([...saved],[1,2,3]);
  assert.deepEqual(requests,['/api/translation?ids=book','/api/translation/book/2.jpg',
    '/api/translation/book/1.jpg','/api/translation/book/3.jpg']);
  assert.deepEqual(posts,[]);
});

test('original transfer or offline transition abort ready JPEGs before committing them',async()=>{
  for (const reason of ['original','offline']) {
    const {api,env,store,saved,data,posts} = library();
    const fetch = env.fetch, requests = [], started = Promise.withResolvers();
    data.ready = [1,2,3,4];
    env.fetch = async (url,options)=>{
      if (url.includes('?ids=')) return fetch(url,options);
      requests.push(options.signal);
      if (requests.length===2) started.resolve();
      return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));
    };
    const running = api.sync();
    await started.promise;
    if (reason==='original') {
      const current = store.snapshot();
      store.snapshot = ()=>({...current,active:'another'});
    } else env.navigator.onLine=false;
    api.refresh();
    await running;
    assert.equal(requests.length,2);
    assert.ok(requests.every(signal=>signal.aborted));
    assert.equal(saved.size,0);
    assert.deepEqual(posts,[]);
  }
});

test('old and unmarked downloads only GET existing translations and resume on reconnect',async () => {
  const {api,env,requests,posts,data,saved} = library();
  env.navigator.onLine=false;
  await api.sync();
  assert.deepEqual(requests,[]);
  env.navigator.onLine=true;
  assert.ok(await api.sync());
  assert.deepEqual([...saved],[1]);
  data.ready.push(3);
  data.pending=[];
  await api.sync();
  assert.deepEqual([...saved],[1,3]);
  assert.equal(requests.filter(path=>path.endsWith('1.jpg')).length,1);
  assert.deepEqual(posts,[]);
});

test('редакционная версия заменяет старые переводы после восстановления сети без повторного заказа',async () => {
  const {api,env,requests,posts,data,saved,store,item} = library();
  const revisions = new Map([[1,'1'.repeat(64)]]);
  item.ru = item.total = item.done = item.last = 2;
  item.smart = true;
  item.issueId = 'issue';
  env.PanelSmart = {windowIds:()=>new Set(['issue'])};
  saved.add(1);
  saved.add(2);
  Object.assign(data,{ready:[1,2],pending:[],failed:[],revisions:{1:'1'.repeat(64),2:'2'.repeat(64)}});
  store.translationRevision = (_,n) => revisions.get(n);
  store.storeTranslation = async (_,n,response,hash) => { revisions.set(n,hash); };
  env.navigator.onLine=false;
  await api.sync();
  assert.deepEqual(requests,[]);
  env.navigator.onLine=true;
  await api.sync();
  await api.sync();
  assert.deepEqual(requests,['/api/translation?ids=book','/api/translation/book/2.jpg?revision='+data.revisions[2]]);
  assert.equal(revisions.get(2),data.revisions[2]);
  assert.deepEqual(posts,[]);
});

test('a complete download keeps its old translation until a verified repair fits',async t=>{
  const state={items:[],sizes:new Map()}, pages=new Map();
  const store=require('../../src/offline/offline.js').create({
    start:async()=>async change=>{
      change?.(state,{put:(blob,key)=>pages.set(key,blob),delete:key=>pages.delete(key)});
      return structuredClone(state);
    },
    load:async()=>new Blob(['original']),maxBytes:13,
  });
  const bitmap=globalThis.createImageBitmap;
  t.after(()=>{globalThis.createImageBitmap=bitmap;});
  globalThis.createImageBitmap=async()=>({close(){}});
  const boxes=[{x:.2,y:.3,w:.1,h:.05}];
  const jpeg=(text,metadata=JSON.stringify(boxes))=>new Response(text,{
    headers:{'Content-Type':'image/jpeg','X-Panel-Dialogues':metadata}
  });
  await store.download({id:'a',bookId:'book',title:'Book',first:1,last:1});
  await store.storeTranslation('book',1,jpeg('old'));
  assert.deepEqual(store.translationDialogues('book',1),boxes);
  const key='ru:book/1';
  const hash=text=>require('node:crypto').createHash('sha256').update(text).digest('hex');
  for (const [body,expected] of [['wrong','fixed'],['toolarge','toolarge']]) {
    await assert.rejects(store.storeTranslation('book',1,jpeg(body,'bad'),hash(expected)));
    assert.deepEqual(store.translationDialogues('book',1),boxes);
    assert.equal(await pages.get(key).text(),'old');
    assert.equal(store.translationRevision('book',1),undefined);
  }
  const digest=hash('fixed'), calls=[];
  const api=create(store,{navigator:{onLine:true},dispatchEvent(){},async fetch(url,options){
    calls.push(url);
    assert.equal(options.method,undefined);
    return url.includes('?ids=') ?
      Response.json({book:{ready:[1],revisions:{1:digest}}}) : jpeg('fixed');
  }});
  await api.sync();
  await api.sync();
  assert.deepEqual(calls,['/api/translation?ids=book','/api/translation/book/1.jpg?revision='+digest]);
  assert.equal(await pages.get(key).text(),'fixed');
  assert.equal(store.translationRevision('book',1),digest);
  assert.equal(state.sizes.get(key),5);
  await store.storeTranslation('book',1,jpeg('new','[{"x":0,"y":0,"w":2,"h":1}]'),hash('new'));
  assert.equal(store.translationDialogues('book',1),undefined);
  await store.storeTranslation('book',1,jpeg('fixed'),digest);
  assert.deepEqual(store.translationDialogues('book',1),boxes);
  await store.remove('a');
  assert.equal(store.translationDialogues('book',1),undefined);
  assert.equal(store.translationRevision('book',1),undefined);
});

test('smart reservation queues only missing RU pages while the original is still loading',async () => {
  const {create:offline} = require('../../src/offline/offline.js');
  const state = {items:[],sizes:new Map()};
  const started = Promise.withResolvers(), jpeg = Promise.withResolvers(), posted = Promise.withResolvers();
  const store = offline({
    start:async () => async change => {
      change?.(state,{put(){}});
      return structuredClone(state);
    },
    load:async () => { started.resolve(); return jpeg.promise; }
  });
  const item = {id:'book:1-4',bookId:'book',issueId:'1',first:1,last:4,title:'One',smart:true};
  const requests = [];
  const api = create(store,{
    navigator:{onLine:true},dispatchEvent(){},
    async fetch(url,options) {
      if (options.method==='POST') {
        requests.push(JSON.parse(options.body));
        posted.resolve();
        return Response.json({pending:[2],ready:[],failed:[]});
      }
      return Response.json(requests.length ? {pending:[],ready:[],failed:[]} : {ready:[1],pending:[3],failed:[4]});
    }
  });
  const reserve = (entry,signal) => api.smart(entry,signal,() => true);
  const loading = store.download(item,undefined,undefined,reserve);
  await Promise.all([started.promise,posted.promise]);
  assert.equal(store.snapshot().items[0].done,0);
  assert.deepEqual(requests,[{id:'book',pages:[2],intent:'smart'}]);
  jpeg.resolve(new Blob(['page']));
  await loading;
  assert.equal(store.snapshot().items[0].status,'ready');
  await store.download(item,undefined,undefined,reserve);
  await api.sync();
  assert.equal(requests.length,1);
});

test('Smart ждёт карту, не заказывает редакционные страницы и возобновляется с пустой картой',async()=>{
  const {api,item,posts,data}=library();
  item.smart=true;
  data.pending=[];
  const pending=Promise.withResolvers(), started=Promise.withResolvers();
  api.setSmartLayout(id=>{
    assert.equal(id,item.bookId);
    started.resolve();
    return pending.promise;
  });
  const submit=()=>api.smart(item,null,()=>true);
  const first=submit();
  await started.promise;
  assert.deepEqual(posts,[]);
  pending.resolve();
  await first;
  assert.deepEqual(posts,[]);
  api.setSmartLayout(async()=>n=>n===2);
  await submit();
  assert.deepEqual(posts,[{id:'book',pages:[3],intent:'smart'}]);
  api.setSmartLayout(async()=>()=>false);
  await submit();
  assert.deepEqual(posts[1],{id:'book',pages:[2],intent:'smart'});
});

test('smart work skips disabled servers, pinned arcs and hidden, cancelled or removed ranges',async () => {
  for (const reason of ['disabled','pinned','cancelled','removed','paused','hidden']) {
    const {api,env,item,posts} = library();
    item.smart=true;
    item.arc=reason==='pinned';
    const controller = new AbortController();
    let active=true;
    const original=env.fetch;
    env.fetch = async (...args) => {
      if (reason==='disabled') return Response.json({status:'disabled'},{status:503});
      if (reason==='cancelled') controller.abort();
      if (reason==='hidden') env.document={hidden:true};
      if (reason==='removed') item.smart=false;
      if (reason==='paused') active=false;
      return original(...args);
    };
    await api.smart({...item},controller.signal,()=>active);
    assert.deepEqual(posts,[],reason);
    assert.equal(item.translate,false);
  }
});

test('smart original does not wait for a stalled translation probe',async () => {
  const state={items:[],sizes:new Map()};
  const store=require('../../src/offline/offline.js').create({
    start:async()=>async change=>{change?.(state,{put(){}});return structuredClone(state);},
    load:async()=>new Blob(['original'])
  });
  const probe=Promise.withResolvers();
  const item={id:'a',issueId:'1',bookId:'book',title:'One',first:1,last:2,smart:true};
  await store.download(item,undefined,undefined,()=>probe.promise);
  assert.equal(store.snapshot().items[0].status,'ready');
  probe.reject(Error('offline'));
});

test('legacy translation intent, partial downloads and pinned arcs never generate requests',async () => {
  const {api,posts,item,data} = library(true);
  for (const status of ['ready','paused','waiting','error','downloading']) {
    item.status=status;
    item.arc=true;
    await api.sync();
  }
  assert.deepEqual(posts,[]);
  data.pending=[];
  data.ready.push(2,3);
  await api.sync();
  assert.equal(api.status(item.id),'Ошибка перевода на стр. 4');
  assert.equal(posts.length,0);
});

test('a smart download reports failed translations while later pages are queued without retrying',async()=>{
  const {api,env,item,data,posts,store} = library();
  Object.assign(item,{last:198,total:198,done:173,status:'downloading',smart:true,issueId:'1'});
  env.PanelSmart={windowIds:()=>new Set(['1'])};
  store.has=(_id,n)=>n<=item.done;
  data.ready=[];
  data.failed=Array.from({length:173},(_,i)=>173-i);
  data.pending=Array.from({length:25},(_,i)=>174+i);
  assert.equal(await api.sync(),8000);
  assert.equal(api.status(item.id),'Готовим перевод · Ошибка перевода на стр. 1, 2, 3 и ещё 170');
  data.failed.push(...data.pending);
  data.pending=[];
  assert.equal(await api.sync(),60000);
  assert.equal(api.status(item.id),'Ошибка перевода на стр. 1, 2, 3 и ещё 170');
  item.done=198;
  item.status='ready';
  await api.sync();
  assert.equal(api.status(item.id),'Ошибка перевода на стр. 1, 2, 3 и ещё 195');
  assert.deepEqual(posts,[]);

});

test('Ошибки на страницах 42 и 192 из 198 не задерживают остальные переводы',async()=>{
  const {api,env,item,data,posts,store,saved,requests} = library();
  Object.assign(item,{last:198,total:198,done:100,status:'downloading',smart:true,issueId:'1'});
  env.PanelSmart = {windowIds:()=>new Set(['1'])};
  store.has = (_,n)=>n<=item.done;
  const snapshot = store.snapshot;
  store.snapshot = ()=>({...snapshot(),active:item.status==='downloading' ? item.id : null});
  const ready = Array.from({length:198},(_,i)=>i+1).filter(n=>n!==42 && n!==192);
  Object.assign(data,{ready,pending:[],failed:[192,42],failureReasons:{42:'unavailable',192:'network'}});
  assert.equal(await api.sync(),60000);
  assert.deepEqual(api.details(item.id),{
    ready:196,page:42,text:'Ошибка перевода на стр. 42 · Стр. 42 — Сервис перевода недоступен'
  });
  item.done = 198;
  item.status = 'ready';
  assert.equal(requests.length,1);
  assert.equal(saved.size,0);
  assert.match(api.status(item.id),/42, 192.*192 — Сбой связи/);
  assert.equal(await api.sync(),60000);
  assert.deepEqual([...saved],ready);
  assert.equal(item.ru,196);
  assert.equal(api.details(item.id).page,42);
  data.ready.push(42);
  data.failed=[192];
  data.failureReasons={192:'НЕ ПОКАЗЫВАТЬ'};
  await api.sync();
  assert.deepEqual(api.details(item.id),{ready:197,page:192,text:'Ошибка перевода на стр. 192'});
  assert.equal(requests.filter(path=>path.endsWith('.jpg')).length,197);
  assert.deepEqual(posts,[]);
});

test('Недоступный и повреждённый JPEG пропускаются, остальные сохраняются без платных повторов',async()=>{
  const {create:offline,decodePage} = require('../../src/offline/offline.js');
  const state = {items:[],sizes:new Map()}, calls = [];
  const store = offline({
    start:async()=>async change=>{
      change?.(state,{put(){}});
      return structuredClone(state);
    },
    load:async()=>new Blob(['original']),
    decode:(response,n)=>n===9 ? decodePage(response,n) : response.blob()
  });
  // Реальный декодер проверяет тип данных ещё до обращения к браузерному кодеку.
  const first = 8, last = 11;
  const item = {id:'partial',bookId:'book',first,last,title:'Book'};
  await store.download(item);
  const api = create(store,{navigator:{onLine:true},dispatchEvent(){},async fetch(url,options){
    calls.push(url);
    assert.equal(options.method,undefined);
    if (url.includes('?ids=')) {
      return Response.json({book:{ready:[1,8,9,10,10],pending:[],failed:[11,20]}});
    }
    if (url.endsWith('8.jpg')) return new Response(null,{status:404});
    if (url.endsWith('9.jpg')) return new Response('invalid');
    return new Response('ok');
  }});
  assert.equal(await api.sync(),60000);
  assert.deepEqual(calls,['/api/translation?ids=book','/api/translation/book/8.jpg',
    '/api/translation/book/9.jpg','/api/translation/book/10.jpg']);
  assert.equal(store.translated('book',10),true);
  assert.deepEqual(api.details('partial'),{page:11,ready:3,
    text:'Ошибка перевода на стр. 11 · Не удалось скачать перевод стр. 8, 9'});
});

test('Сетевой сбой и отказ хранилища останавливают партию и сохраняют сообщение о failed',async()=>{
  for (const storage of [true,false]) {
    const {api,env,store,item,data,posts,requests} = library();
    data.ready = [1,2,3];
    data.pending = [];
    if (storage) store.storeTranslation = async()=>{ throw new DOMException('quota','QuotaExceededError'); };
    else {
      const fetch = env.fetch;
      env.fetch=async (url,options)=>{
        if (url.endsWith('.jpg')) { requests.push(url); throw TypeError('network'); }
        return fetch(url,options);
      };
    }
    assert.equal(await api.sync(),60000);
    assert.equal(api.status(item.id),'Ошибка перевода на стр. 4 · '+
      (storage ? 'Не удалось сохранить перевод' : 'Перевод недоступен'));
    assert.deepEqual(requests,['/api/translation?ids=book','/api/translation/book/1.jpg','/api/translation/book/2.jpg']);
    assert.deepEqual(posts,[]);
  }
});

test('translation errors exclude saved pages, duplicates and other download ranges',async()=>{
  const {api,item,data,posts,saved} = library();
  item.first=10;
  item.last=20;
  item.done=item.total=11;
  data.ready=[];
  data.failed=[21,17,17,15,12,10,9];
  data.pending=[8,22];
  saved.add(15);
  item.ru=1;
  assert.equal(await api.sync(),60000);
  assert.equal(api.status(item.id),'Ошибка перевода на стр. 10, 12, 17');
  data.failed=[];
  await api.sync();
  assert.equal(api.status(item.id),'');
  assert.deepEqual(posts,[]);
});

test('partial ranges fetch only existing original pages, poll when idle and stop when complete',async () => {
  const item={id:'a',bookId:'book',first:1,last:4,total:4,done:2,ru:0,status:'paused'};
  const pages = new Set(), calls = [];
  const store={snapshot:()=>({ready:true,items:[item,{...item,id:'overlap'}]}),
    translated:(id,n)=>pages.has(n),has:(id,n)=>n===2||n===4,
    async storeTranslation(id,n){pages.add(n);item.ru=pages.size;}};
  const ready=[1,2,3];
  const env={navigator:{onLine:true},dispatchEvent(){},async fetch(url,options){
    calls.push(url);
    assert.equal(options.method,undefined);
    return Response.json({book:{ready,failed:[],pending:[]}});
  }};
  const api=create(store,env);
  assert.equal(await api.sync(),60000);
  assert.deepEqual([...pages],[2]);
  ready.push(4);
  await api.sync();
  assert.deepEqual([...pages],[2,4]);
  assert.equal(await api.sync(),undefined);
  assert.deepEqual(calls,['/api/translation?ids=book','/api/translation/book/2.jpg',
    '/api/translation?ids=book','/api/translation/book/4.jpg']);
});

test('reconnect only submits for an active smart window when generation is enabled',async()=>{
  const {api,env,posts,item,data}=library(true);
  item.smart=true;
  item.issueId='22';
  env.PanelSmart={windowIds:()=>new Set(['21'])};
  await api.sync();
  env.PanelSmart.windowIds=()=>new Set(['22']);
  const normal=env.fetch;
  env.fetch=async (url,options)=>url.includes('?ids=') ?
    Response.json({book:data},{headers:{'X-Panel-Translation':'disabled'}}):normal(url,options);
  await api.sync();
  assert.deepEqual(posts,[]);
  env.fetch=normal;
  await api.sync();
  await api.sync();
  assert.deepEqual(posts,[{id:'book',pages:[2],intent:'smart'}]);
});

test('reader checks status without billing and submits only the requested page',async () => {
  const {api,posts} = library();
  assert.equal(await api.check('book',1),'ready');
  assert.equal(await api.check('book',2),undefined);
  assert.deepEqual(posts,[]);
  assert.equal(await api.queue('book',2),'pending');
  assert.deepEqual(posts,[{id:'book',page:2}]);
});

function reader() {
  const mock=library();
  let time=0, timer;
  Object.assign(mock.env,{
    performance:{now:()=>time},
    document:{hidden:false,querySelector:()=>null},
    clearTimeout:()=>{ timer=undefined; },
    setTimeout:(run,delay)=>{ timer={run,at:time+delay};return 1; }
  });
  return {...mock,async tick(ms){
    time+=ms;
    if(timer && timer.at<=time){const {run}=timer;timer=undefined;await run();}
  }};
}

test('a paused book keeps completed translations and blocks smart and reader batches',async()=>{
  const {api,tick,posts,env,data,item,saved}=reader();
  Object.assign(item,{smart:true,issueId:'1'});
  env.PanelSmart={windowIds:()=>new Set(['1'])};
  data.paused=true;
  await api.sync();
  assert.equal(api.paused('book'),true);
  assert.equal(api.paused('other'),undefined);
  assert.deepEqual([...saved],[1]);
  assert.equal(await api.check('book',1),'ready');
  assert.equal(await api.check('book',3),'paused');
  await api.smart(item,null,()=>true);
  api.watch('book',2,{page:1,last:4},true);
  await tick(3000);
  assert.deepEqual(posts,[]);
  assert.equal(await api.queue('book',2),'paused');
  await api.setPaused('book',false);
  await api.sync();
  assert.equal(api.paused('book'),false);
  assert.deepEqual(posts,[{id:'book',page:2},{id:'book',paused:false},
    {id:'book',pages:[2],intent:'smart'}]);
  await api.setPaused('book',true);
  assert.equal(api.paused('book'),true);
  assert.deepEqual(posts.at(-1),{id:'book',paused:true});
});

test('a rejected pause request does not report a stopped translation',async()=>{
  const {api,env,item}=library();
  await api.sync();
  assert.equal(api.paused(item.bookId),false);
  env.fetch=async()=>new Response(null,{status:503});
  await assert.rejects(api.setPaused(item.bookId,true));
  assert.equal(api.paused(item.bookId),false);
});

test('автоматический перевод выпуска пропускает отдельные редакционные страницы',async()=>{
  const {api,tick,posts}=reader();
  api.watch('book',3,{page:2,last:5},true,n=>n===2 || n===5);
  await tick(3000);
  assert.deepEqual(posts,[{id:'book',pages:[3],intent:'reading',priority:3,
    prepare:{first:2,last:5,current:3}}]);
});

test('visible dwell survives same-issue turns and prioritizes the current pending page',async()=>{
  const {api,tick,posts}=reader();
  const source={page:2,last:5};
  api.watch('book',2,source,false);
  await tick(5000);
  assert.deepEqual(posts,[]);
  api.watch('book',2,source,true);
  await tick(1900);
  api.watch('book',3,source,false);
  api.watch('book',3,source,true);
  await tick(1099);
  assert.deepEqual(posts,[]);
  await tick(1);
  assert.deepEqual(posts,[{id:'book',pages:[3,2,5],intent:'reading',priority:3,
    prepare:{first:2,last:5,current:3}}]);
  api.resume();
  await tick(5000);
  assert.equal(posts.length,1);
  api.watch('book',5,source,true);
  await tick(400);
  assert.deepEqual(posts.slice(1),[{id:'book',pages:[5],intent:'reading',priority:5}]);
});

test('готовые и ошибочные страницы получают разметку без нового заказа перевода',async()=>{
  const {api,tick,posts,data,saved}=reader();
  const source={page:1,last:4};
  saved.add(2);
  data.ready.push(3);
  data.pending=[];
  api.watch('book',1,source,true);
  await tick(3000);
  api.watch('book',4,source,true);
  await tick(400);
  assert.deepEqual(posts,[{id:'book',pages:[],intent:'reading',prepare:{first:1,last:4,current:1}}]);
});

test('редакционный выпуск не заказывает фоновую разметку',async()=>{
  const {api,tick,posts}=reader();
  api.watch('book',2,{page:1,last:4},true,()=>true);
  await tick(3000);
  assert.deepEqual(posts,[]);
});

const activeArc = {key:'local:story',issueId:'1'};
const ranges = [
  {issueId:'1',bookId:'book',first:1,last:4},
  {issueId:'2',bookId:'book',first:4,last:6},
  {issueId:'3',bookId:'other',first:1,last:4},
  {issueId:'4',bookId:'other',first:4,last:5},
  {issueId:'5',bookId:'paused',first:1,last:2}
];

test('поздняя разметка текущей страницы сохраняет заказ остальных страниц',async()=>{
  const {api,tick,posts}=reader();
  api.watch('book',3,{page:2,last:5},true,n=>n===3);
  await tick(3000);
  assert.deepEqual(posts,[{id:'book',pages:[2,5],intent:'reading'}]);
});

test('без DeepL у явно читаемого выпуска и его окна запрашивается только разметка',async()=>{
  for (const reason of ['disabled','header','other']) {
    const {api,tick,posts,env,data}=reader();
    env.PanelSmart={readingWindow:()=>[ranges[0],ranges[2]]};
    const normal=env.fetch;
    env.fetch=async(url,params)=>{
      if (params.method!=='POST' && url.endsWith(reason==='other' ? '/other' : '/book')) {
        return reason==='header' ? Response.json(data,{headers:{'X-Panel-Translation':'disabled'}}) :
          Response.json({status:'disabled'},{status:503});
      }
      return normal(url,params);
    };
    api.watch('book',2,{page:1,last:4},true,()=>false,activeArc);
    await tick(3000);
    assert.deepEqual(posts,[
      {id:'book',pages:reason==='other' ? [2] : [],intent:'reading',prepare:{first:1,last:4,current:2},
        ...(reason==='other' && {priority:2})},
      {id:'other',pages:[],intent:'smart',prepare:{pages:[1,2,3,4]}}
    ],reason);
  }
});

test('отказ в доступе, пустой ответ и сбой сервера не разрешают подготовку',async()=>{
  for (const other of [false,true]) {
    for (const response of [Response.json({status:'disabled'},{status:403}),
      new Response(null,{status:503}),Response.json({status:'unavailable'},{status:503})]) {
      const {api,tick,posts,env}=reader();
      env.PanelSmart={readingWindow:()=>[ranges[0],ranges[2]]};
      const normal=env.fetch;
      env.fetch=async(url,params)=>params.method!=='POST' && url.endsWith(other ? '/other' : '/book') ?
        response : normal(url,params);
      api.watch('book',2,{page:1,last:4},true,()=>false,activeArc);
      await tick(3000);
      assert.deepEqual(posts.map(p=>p.id),other ? ['book'] : []);
    }
  }
});

test('при чтении готовим окно арки по физическим книгам до локальной загрузки',async()=>{
  const {api,tick,posts,env,saved}=reader();
  const options=[], normal=env.fetch;
  env.PanelSmart={readingWindow:key=>key===activeArc.key ? ranges : []};
  env.fetch=async(url,params)=>{
    if (params.method==='POST') options.push(params);
    else if (url.endsWith('/paused')) return Response.json({paused:true});
    else if (url.endsWith('/other')) return Response.json({ready:[1],pending:[3],failed:[4]});
    return normal(url,params);
  };
  saved.add(6);
  api.setSmartLayout(async id=>n=>id==='other' && n===5);
  api.watch('book',1,{page:1,last:4},true,()=>false,activeArc);
  await tick(2999);
  assert.deepEqual(posts,[]);
  await tick(1);
  assert.deepEqual(posts[0],{id:'book',pages:[2],intent:'reading',prepare:{first:1,last:4,current:1}});
  assert.equal(posts.length,3);
  assert.deepEqual(posts.find(p=>p.id==='other'),
    {id:'other',pages:[2],intent:'smart',prepare:{pages:[1,2,3,4]}});
  assert.deepEqual(posts.find(p=>p.id==='book' && p.intent==='smart'),
    {id:'book',pages:[5],intent:'smart',prepare:{pages:[5,6]}});
  assert.ok(options.every(params=>params.keepalive));
});

test('готовый выпуск в окне ждёт конкурирующий заказ без повторного перевода',async()=>{
  const {api,tick,posts,env,item,data}=reader();
  const started=Promise.withResolvers(), resume=Promise.withResolvers();
  Object.assign(item,{smart:true,issueId:'2',first:5,last:6});
  env.PanelSmart={readingWindow:()=>ranges.slice(0,2)};
  const normal=env.fetch;
  env.fetch=async(url,params)=>{
    if (params.method==='POST' && JSON.parse(params.body).intent==='smart') {
      started.resolve();
      await resume.promise;
    }
    return normal(url,params);
  };
  data.ready.push(2);
  const downloading=api.smart(item,null,()=>true);
  await started.promise;
  api.watch('book',1,{page:1,last:4},true,()=>false,activeArc);
  const reading=tick(3000);
  await new Promise(resolve=>setImmediate(resolve));
  resume.resolve();
  await Promise.all([downloading,reading]);
  assert.deepEqual(posts.filter(p=>p.intent==='smart'),[
    {id:'book',pages:[5,6],intent:'smart'},
    {id:'book',pages:[],intent:'smart',prepare:{pages:[5,6]}}
  ]);
});

test('после отмены окна или потери связи не заказываем соседний выпуск',async()=>{
  for (const reason of ['pause','offline','hidden','close']) {
    const {api,tick,posts,env}=reader();
    env.PanelSmart={readingWindow:()=>ranges.slice(0,2)};
    api.setSmartLayout(async()=>{
      if (reason==='pause') env.PanelSmart.readingWindow=()=>[];
      if (reason==='offline') env.navigator.onLine=false;
      if (reason==='hidden') env.document.hidden=true;
      if (reason==='close') api.watch();
      return ()=>false;
    });
    api.watch('book',1,{page:1,last:4},true,()=>false,activeArc);
    await tick(3000);
    assert.deepEqual(posts.map(p=>p.intent),['reading'],reason);
  }
});

test('closed, hidden, replaced and offline readers do not enqueue stale issues',async()=>{
  const {api,tick,posts,env}=reader();
  api.watch('book',2,{page:2,last:5},true);
  await tick(2000);
  api.watch('book',8,undefined,true);
  await tick(1500);
  api.watch();
  await tick(5000);
  api.watch('book',8,undefined,true);
  env.document.hidden=true;
  api.resume();
  await tick(5000);
  env.document.hidden=false;
  env.navigator.onLine=false;
  api.resume();
  await tick(5000);
  assert.deepEqual(posts,[]);
  env.navigator.onLine=true;
  api.resume();
  await tick(3000);
  assert.deepEqual(posts,[{id:'book',pages:[8],intent:'reading',priority:8,
    prepare:{first:8,last:8,current:8}}]);
});

test('closing a reader while a status request is in flight cancels the batch',async()=>{
  const {api,tick,posts,env}=reader();
  const normal=env.fetch;
  env.fetch=(...args)=>{api.watch();return normal(...args);};
  api.watch('book',2,{page:2,last:5},true);
  await tick(3000);
  assert.deepEqual(posts,[]);
});
