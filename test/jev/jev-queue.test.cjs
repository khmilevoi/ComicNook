const {scriptSource} = require('../../tools/script-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');
const {validatePanels,panelVersion} = require('../../src/offline/offline.js').create({supported:false});
const panels = [{x:0,y:0,w:1,h:1}];
const target = (page,bookId='sample') => ({bookId,page,token:bookId+'/'+page,sha256:'b'.repeat(64)});
const ok = {ok:true,json:async () => ({panels,sha256:'b'.repeat(64),version:panelVersion})};
const item = {bookId:'sample',first:1,last:3,done:3,panels:0};

function fixture(pages,fetch,online=true,layout,ready) {
  const calls = [], saved = new Map(), events = {}, timers = [];
  let now = 0;
  const listen = (event,fn) => events[event] = fn;
  const navigator = {onLine:online,connection:{addEventListener:listen},
    serviceWorker:ready && {controller:{}}};
  const document = {addEventListener:listen};
  function physical(id,page) {
    if (id==='copy') return pages.find(t=>t.bookId==='large' && t.page===page-10);
    return pages.find(t => t.bookId===(id==='alias'?'sample':id) && t.page===page);
  }
  const store = {
    ready,validatePanels,panelVersion,subscribe(fn){events.commit = fn;fn();},
    panelTarget:physical,
    pagePanels:(id,n)=>saved.get(physical(id,n)?.token),
    missingPanels:()=>pages.filter(t=>!saved.has(t.token)),
    async storePagePanels(t,result) {
      saved.set(t.token,result.panels);
      events.commit();
      return true;
    }
  };
  const window = {
    PanelOffline:store, addEventListener:listen,
    navigator,location:layout && {protocol:'https:'},
    fetch(path,options) {
      if (path.endsWith('/layout')) return layout(path);
      calls.push({path,headers:options.headers,body:JSON.parse(options.body)});
      return fetch(calls.length);
    },
    setTimeout(fn,delay) { timers.push({fn,delay}); return timers.length; }
  };
  const modules = layout ? ['translation/reviewed-layout','translation/editorial','translation/jev'] : ['translation/jev'];
  const queue = runInNewContext(modules.map(scriptSource).join('\n')+'\nlayoutQueue',{
    window,navigator,document,AbortSignal,TextDecoder,Date:{now:()=>now},
    createEditorialStore:()=>({get(){},known:()=>true,prepare(){},invalidate(){}}),
    editorialLayout:(book,page,hash)=>book.id==='sample' && (page===4 || hash==='c'.repeat(64)) ?
      {editorial:book.id,page} : undefined
  });
  queue.start([{id:'sample',local:true,pages:4},{id:'second',local:true,pages:1},
    {id:'large',local:true,pages:10},{id:'copy',local:true,pages:20},
    {id:'remote',local:false,pages:1}]);
  function next() {
    assert.equal(timers.length,1);
    const {fn,delay} = timers.shift();
    now += delay;
    return fn();
  }
  return {queue,timers,next,calls,saved,events,navigator,document};
}

test('предпросмотр и фоновый Jev дожидаются одной разметки, алиас сверяет SHA',async () => {
  const calls = [], physical = target(1);
  const alias = {id:'alias',pages:1,local:true};
  const layout = path => {
    calls.push(path);
    const id = path.split('/')[3];
    return Response.json({version:1,id,count:id==='sample'?4:1,
      pages:id==='sample'?{1:[physical.sha256,[[0,0,10000,10000]],[]]}:{}});
  };
  const {queue,next,calls:jev} = fixture([physical],()=>ok,true,layout);
  await Promise.all([next(),queue.prepare(alias,1),queue.read('sample',1,new AbortController().signal)]);
  assert.deepEqual(calls,['/api/translation/sample/layout','/api/translation/alias/layout']);
  assert.deepEqual(jev,[]);
  assert.equal(queue.reviewedPage(alias,1).editorial,'sample');
  physical.sha256='d'.repeat(64);
  assert.equal(queue.reviewedPage(alias,1),undefined);
  await next();
  assert.equal(jev.length,1);
});

test('холодный старт без карты не запускает Jev, пустая карта после подключения разрешает его',async()=>{
  const replies=[new Response(null,{status:503}),Response.json({version:1,id:'sample',count:4,pages:{}})];
  const {queue,next,calls,events}=fixture([target(1)],()=>ok,true,()=>replies.shift());
  const read=()=>queue.read('sample',1,new AbortController().signal);
  await next();
  assert.equal(await read(),undefined);
  assert.equal(calls.length,0);
  assert.equal(replies.length,1);
  events.online();
  assert.deepEqual(await read(),panels);
  assert.equal(calls.length,1);
  assert.equal(replies.length,0);
});

test('отказ карты одного тома не останавливает другой и не вызывает цикл повторов',async()=>{
  const maps=[];
  const {next,calls,timers,events}=fixture([target(1),target(2),target(1,'second')],()=>ok,true,path=>{
    maps.push(path);
    return path.includes('/second/') ? Response.json({version:1,id:'second',count:1,pages:{}}) :
      new Response(null,{status:503});
  });
  await next();
  await next();
  events.commit();
  await next();
  assert.equal(timers.length,0);
  assert.deepEqual(maps,['/api/translation/sample/layout','/api/translation/second/layout']);
  assert.deepEqual(calls.map(c=>c.body),[{id:'second',page:1}]);
});

test('до чтения IndexedDB карта не принимается без проверки SHA физической страницы',async()=>{
  const ready=Promise.withResolvers(), pages=[];
  const book={id:'sample',local:true,pages:4};
  const {queue}=fixture(pages,()=>ok,true,()=>Response.json({
    version:1,id:book.id,count:book.pages,pages:{1:['b'.repeat(64),[],[]]}
  }),ready.promise);
  const loading=queue.prepare(book,1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(queue.reviewedPage(book,1),undefined);
  const physical={...target(1),sha256:'c'.repeat(64)};
  pages.push(physical);
  ready.resolve();
  await loading;
  assert.equal(queue.reviewedPage(book,1),undefined);
  physical.sha256='b'.repeat(64);
  assert.equal(queue.reviewedPage(book,1).panels.length,0);
});

test('готовая книга без пропусков в машинных кадрах загружает разметку один раз даже в экономном режиме',async()=>{
  const calls=[];
  const {queue,navigator,events}=fixture([],()=>ok,true,path=>{
    calls.push(path);
    return Response.json({version:1,id:'sample',count:4,pages:{1:['b'.repeat(64),[],[]]}});
  });
  navigator.connection.saveData=true;
  const state={items:[item]};
  events.commit(state);
  events.commit(state);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(queue.reviewedPage({id:'sample',pages:4},1).panels.length,0);
  assert.deepEqual(calls,['/api/translation/sample/layout']);
});

test('резервный ответ Jev с ручными кадрами не записывается в машинный кэш',async () => {
  const {next,calls,saved} = fixture([target(1)],()=>({
    ok:true,json:async()=>({...await ok.json(),editorial:true})
  }));
  await next();
  await next();
  assert.equal(calls.length,1);
  assert.equal(saved.size,0);
});

test('existing and newly saved pages share the pool, skipping reviewed and remote pages',async () => {
  const pages = [target(4),target(1,'remote'),target(1),target(2)];
  const {queue,next,calls,events,timers} = fixture(pages,()=>ok);
  assert.equal(queue.status(item),'');
  await next();
  assert.equal(calls.length,2);
  assert.equal(calls[0].path,'/api/jev/panels');
  assert.equal(calls[0].headers['X-Panel-Background'],'1');
  assert.equal(calls[0].headers['X-Panel-SHA256'],pages[2].sha256);
  assert.equal(queue.status({...item,panels:2}),'Кадры 2/3');
  await next();
  assert.equal(timers.length,0);
  pages.push(target(3));
  events.commit();
  await next();
  assert.deepEqual(calls.map(c=>c.body.page),[1,2,3]);
  assert.ok(calls.every(c=>c.body.id==='sample'));
});

test('физическая копия передаёт редакционную разметку алиасу до замены JPEG',async () => {
  const physical = {...target(1),sha256:'c'.repeat(64)};
  const {queue,next,calls,events} = fixture([physical],()=>ok);
  const alias = {id:'alias',pages:1,local:true};
  assert.equal(queue.reviewedPage(alias,1).editorial,'sample');
  await next();
  assert.equal(calls.length,0);
  physical.sha256='b'.repeat(64);
  assert.equal(queue.reviewedPage(alias,1),undefined);
  events.commit();
  await next();
  assert.equal(calls.length,1);
  assert.equal(calls[0].body.id,'sample');
});

test('foreground shares a physical alias request and bypasses pending background work',async () => {
  const gate = Promise.withResolvers();
  const pages = [target(1),target(2),target(3)];
  const {queue,next,calls} = fixture(pages,n=>n<=2 ? gate.promise : ok);
  const job = next();
  const controller = new AbortController();
  const alias = queue.read('alias',1,controller.signal);
  const current = queue.read('sample',3,controller.signal);
  assert.deepEqual(calls.map(c=>c.body.page),[1,2,3]);
  assert.deepEqual(calls.map(c=>c.headers['X-Panel-Background']),['1','1',undefined]);
  assert.deepEqual(await current,panels);
  gate.resolve(ok);
  await job;
  assert.deepEqual(await alias,panels);
  assert.deepEqual(await queue.read('alias',1,controller.signal),panels);
  await next();
  assert.equal(calls.length,3);
});

test('освободившееся место принимает следующую страницу, пока первая ещё в работе',async () => {
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const third = Promise.withResolvers();
  const pages = [target(1),target(1),target(2),target(3),target(1,'second')];
  const {next,calls,timers,events,document,saved} = fixture(pages,n =>
    [first,second,third][n-1]?.promise ?? ok);
  const initial = next();
  events.commit();
  assert.deepEqual(calls.map(c=>c.body.page),[1,2]);
  assert.equal(timers.length,0);
  second.resolve(ok);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual([...saved.keys()],['sample/2']);
  assert.equal(timers[0].delay,0);
  const refill = next();
  assert.deepEqual(calls.map(c=>c.body.page),[1,2,3]);
  document.hidden = true;
  third.resolve(ok);
  await refill;
  assert.equal(timers.length,0);
  document.hidden = false;
  events.visibilitychange();
  await next();
  assert.deepEqual(calls[3].body,{id:'second',page:1});
  first.resolve(ok);
  await initial;
  await next();
  assert.equal(saved.size,4);
  assert.equal(calls.length,4);
  assert.equal(timers.length,0);
});

test('ответ 429 останавливает и соседнюю страницу, ожидающую редакционную карту',async () => {
  const map = Promise.withResolvers();
  const pages = [target(1),target(1,'second')];
  const {next,calls,timers,events} = fixture(pages,n=>n===1 ?
    {ok:false,status:429,headers:{get:()=> '1'}} : ok,true,path=>
    path.includes('/second/') ? map.promise : Response.json({version:1,id:'sample',count:4,pages:{}}));
  const batch = next();
  events.commit();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,1);
  map.resolve(Response.json({version:1,id:'second',count:1,pages:{}}));
  await batch;
  assert.equal(calls.length,1);
  assert.equal(timers[0].delay,1000);
  await next();
  assert.deepEqual(calls.map(c=>c.body.id),['sample','second','sample']);
});

test('после готовой страницы приоритет получают ближайшие оригиналы алиаса без голодания очереди',async () => {
  const pages = [target(1),target(2),target(3),...[1,5,4,3,2,6].map(n=>target(n,'large'))];
  const {queue,next,calls,saved,document} = fixture(pages,()=>ok);
  const reader = {hidden:false,dataset:{bookId:'copy',page:'11'}};
  document.getElementById = id=>id==='reader' ? reader : null;
  saved.set('large/1',panels);
  // Читалка берёт готовую разметку и не вызывает queue.read().
  queue.prepare({id:'copy',local:true,pages:20},11);
  const sequence = () => calls.map(({body})=>body.id+'/'+body.page);
  await next();
  assert.deepEqual(sequence(),['large/2','large/3']);
  await next();
  assert.deepEqual(sequence().slice(2),['sample/1','large/4']);
  reader.dataset.page='14';
  reader.hidden=true;
  await next();
  assert.deepEqual(sequence().slice(4),['sample/2','sample/3']);
  await next();
  assert.deepEqual(sequence().slice(6),['large/5','large/6']);
});

test('приоритет не обходит отказ сервера, отсрочку и границы скачанного диапазона',async () => {
  const pages = [target(1),target(2,'large'),target(4,'large')];
  const {queue,next,calls,timers,document} = fixture(pages,n=>n===1 ?
    {ok:false,status:409} : n===2 ? {ok:false,status:429,headers:{get:()=> '3'}} : ok);
  document.getElementById = ()=>({hidden:false,dataset:{bookId:'large',page:'1'}});
  await next();
  assert.deepEqual(calls.map(c=>c.body.page),[2,4]);
  // Перелистывание во время паузы не отправляет новых запросов.
  queue.prepare({id:'large',local:true,pages:10},1);
  await next();
  if (calls.length===2) {
    assert.equal(timers[0].delay,3000);
    await next();
  }
  assert.deepEqual(calls.map(c=>c.body.page),[2,4,1,4]);
});

test('offline, hidden and data saver pause work, reconnect resumes with server backoff',async () => {
  const {navigator,document,timers,events,next,queue,calls} = fixture([target(1)],n=>
    n===1 ? {ok:false,status:429,headers:{get:()=> '60'}} : ok,false);
  assert.equal(timers.length,0);
  navigator.onLine=true;
  document.hidden=true;
  events.online();
  document.hidden=false;
  navigator.connection.saveData=true;
  events.visibilitychange();
  assert.equal(timers.length,0);
  navigator.connection.saveData=false;
  events.change();
  await next();
  events.commit();
  events.pageshow();
  assert.equal(timers[0].delay,60000);
  assert.match(queue.status(item),/недоступно/);
  await next();
  assert.equal(calls.length,2);
  assert.equal(queue.status({...item,panels:1}),'Кадры 1/3');
});

test('stale physical pages never block the next download or relaunch on unrelated commits',async () => {
  const {next,calls,saved,events} = fixture([target(1),target(2),target(3)],n=>
    n===1 ? {ok:false,status:409} : n===2 ? {ok:false,status:404,headers:{get:()=> '1'}} : ok);
  await next();
  await next();
  await next();
  events.commit();
  await next();
  assert.deepEqual(calls.map(c=>c.body.page),[1,2,3]);
  assert.equal(saved.size,1);
});
