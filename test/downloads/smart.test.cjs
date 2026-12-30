const {scriptSource} = require('../../tools/script-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {core} = require('../helpers/component.cjs');
const {create} = require('../../src/offline/offline.js');
const {create:transfers} = require('../../src/offline/background.js');
const {runInNewContext} = require('node:vm');
const source = scriptSource('downloads/smart');
const plan = runInNewContext(source+';plan',{Set});

function installSmart(context) {
  const {action,atom,bind,wrap} = core;
  runInNewContext(source,Object.assign(context,{action,atom,bind,wrap}));
}

const arc = (key,mode,ids,cursor = 0) => ({key,title:key,mode,cursor,
  books:ids.split('').map(id => ({id,title:'№'+id}))});
const copy = id => id === '4' ? null : {book:{id:'book'},page:+id,last:+id};
const choice = (id,items) => items.find(i => i.issueId === id);
const read = issue => ['1','2','5'].includes(issue.id);
const smart = arc('a','smart','123345678',5);
const full = arc('b','all','1269',3);
const decide = (arcs,items,previous) => plan(arcs,read,copy,items,choice,item => item.issueId === '5',previous);

function downloadPanel(offline = false) {
  return {offline,setSmartControls(state) { this.smart = state; }};
}

test('пауза из другой вкладки, очистка настроек и недоступное хранилище', () => {
  const key = 'panel-arcs-paused-v1';
  const panel = downloadPanel(), events = {}, notices = [];
  let saved = '1', task;
  const context = {
    PanelOffline:{subscribe(){},snapshot:()=>({items:[]})},
    PanelDownloads:panel,PanelArcs:{queues:()=>[arc('a','smart','6')]},
    smartIsRead:read,bestCopy:copy,issueChoice:choice,
    localStorage:{
      getItem(name) { return name === key ? saved : null; },
      setItem() { throw Error('denied'); }
    },
    notify:message=>notices.push(message),
    addEventListener:(name,fn)=>events[name]=fn,
    setTimeout:fn=>task=fn,clearTimeout:()=>task=null
  };
  installSmart(context);
  const api = context.PanelSmart;
  api.libraryReady();
  assert.equal(panel.smart.paused,true);
  assert.equal(task,null);
  saved = null;
  events.storage({key:'other'});
  assert.equal(panel.smart.paused,true);
  events.storage({key:null});
  assert.equal(panel.smart.paused,false);
  assert.deepEqual([...api.windowIds()],['6']);
  assert.equal(typeof task,'function');
  saved = '1';
  events.storage({key});
  assert.equal(api.windowIds().size,0);
  assert.equal(task,null);
  assert.deepEqual(notices,[]);
  panel.smart.resume();
  assert.equal(panel.smart.paused,false);
  assert.equal(typeof task,'function');
  assert.deepEqual(notices,['Настройки загрузок действуют до закрытия страницы.']);
});

async function nativeArc(mode,{reject,gate,translations}={}) {
  const data = {items:[],sizes:new Map()}, registered = [], translated = [], aborted = [], loaded = [];
  const store = create({
    start:async()=>async change=>{
      change?.(data,{put(){}});
      return structuredClone(data);
    },
    estimate:async()=>{if (gate && store.snapshot().ready) {gate.enter.resolve();await gate.exit.promise;}},
    decode:async()=>new Blob(['original']),
    load:async(_,n)=>{loaded.push(n);return new Blob(['original']);}
  });
  await store.ready;
  const controls = {'#reader':{hidden:true}};
  let task, seq = 0, arcs = [arc('first',mode,'67')];
  const env = {
    crypto:{randomUUID:()=>String(++seq)},location:{href:'https://test.local/'},
    dispatchEvent(){},document:{hidden:true},
    navigator:{serviceWorker:{
      async getRegistration(){return {backgroundFetch:{async fetch(id,urls){
        registered.push(urls);
        if (reject) throw Error('denied');
        return Object.assign(new EventTarget(),{id,async abort(){aborted.push(id);return true;}});
      }}};},
      controller:{postMessage(message,[port]) {
        port.postMessage(message.type==='panel:background:available');
        port.close();
      }}
    }}
  };
  const context = {
    PanelOffline:store,PanelTransfers:transfers(store,null,env),
    PanelDownloads:downloadPanel(),navigator:{onLine:true},Event,
    PanelTranslations:translations?.(store) || {smart:(item,signal,selected)=>{ if (selected()) translated.push(item.issueId); }},
    $:id=>controls[id],PanelArcs:{queues:()=>arcs},smartIsRead:()=>false,bestCopy:copy,issueChoice:choice,
    localStorage:{getItem:()=>null,setItem(){}},addEventListener(){},dispatchEvent(){},
    setTimeout:fn=>task=fn,clearTimeout:()=>task=null
  };
  installSmart(context);
  const api = context.PanelSmart;
  api.libraryReady();
  return {api,store,registered,translated,aborted,loaded,panel:context.PanelDownloads,
    run:async()=>{const fn=task;task=null;await fn?.();},
    clear:()=>{arcs=[];api.refresh();}};
}

for (const mode of ['smart','all']) {
  test(mode+' registers only the current issue, advances on worker completion and respects pause',async()=>{
    const {api,store,registered,translated,aborted,loaded,run,panel} = await nativeArc(mode);
    await run();
    const first = store.background();
    assert.ok(first.managed);
    assert.equal(panel.smart.enabled,true);
    assert.equal(panel.smart.paused,false);
    assert.match(panel.smart.status,/В фоне только этот выпуск/);
    assert.deepEqual(registered,[['https://test.local/library/book/6.jpg']]);
    api.refresh();
    await run();
    assert.equal(registered.length,1);
    await store.storeBackground(first.token,6,{});
    await store.finishBackground(first.token);
    await run();
    assert.equal(registered.length,2);
    assert.deepEqual(registered[1],['https://test.local/library/book/7.jpg']);
    const second = store.background();
    api.pause();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(aborted,[second.token]);
    await store.finishBackground(second.token);
    await run();
    assert.equal(registered.length,2);
    assert.deepEqual(loaded,[]);
    assert.deepEqual(translated,mode==='smart' ? ['6','7'] : []);
  });
}

test('pause or arc removal during reservation does not register, translate or fall back',async()=>{
  for (const pause of [true,false]) {
    const gate = {enter:Promise.withResolvers(),exit:Promise.withResolvers()};
    const {api,store,registered,translated,loaded,run,clear} = await nativeArc('smart',{gate});
    const job = run();
    await gate.enter.promise;
    if (pause) api.pause(); else clear();
    gate.exit.resolve();
    await job;
    assert.deepEqual(store.snapshot().items,[]);
    assert.deepEqual([registered,translated,loaded],[[],[],[]]);
  }
});

test('rejected native registration keeps foreground loading and translates each new smart issue once',async()=>{
  const {registered,translated,loaded,run} = await nativeArc('smart',{reject:true});
  await run();
  assert.equal(registered.length,2);
  assert.deepEqual(loaded,[6,7]);
  assert.deepEqual(translated,['6','7']);
});

test('native rejection and fallback issue only one paid batch per smart reservation',async()=>{
  const posts = [];
  const translations = store=>require('../../src/translation/translations.js').create(store,{
    navigator:{onLine:true},dispatchEvent(){},
    async fetch(url,options){
      if (options.method==='POST') posts.push(JSON.parse(options.body));
      return Response.json({ready:[],failed:[],pending:[]});
    }
  });
  const {run} = await nativeArc('smart',{reject:true,translations});
  await run();
  assert.deepEqual(posts,[6,7].map(n=>({id:'book',pages:[n],intent:'smart'})));
});

test('Chrome cancellation holds the queue until manual resume without billing again',async()=>{
  const {api,store,registered,translated,run} = await nativeArc('smart');
  await run();
  await store.finishBackground(store.background().token,'Остановлено',false,true);
  await run();
  assert.equal(registered.length,1);
  assert.equal(api.windowIds().size,0);
  const stopped = store.snapshot().items[0];
  assert.equal(stopped.status,'error');
  await store.download(stopped);
  await run();
  assert.deepEqual(registered[1],['https://test.local/library/book/7.jpg']);
  assert.deepEqual(translated,['6','7']);
});

test('smart uses its own cursor, skips unavailable and duplicate books and protects open issues',() => {
  const manual = {issueId:'1'};
  const completed = {issueId:'2',smart:true};
  const open = {issueId:'5',smart:true};
  const pending = {issueId:'6',smart:true,status:'paused'};
  const skipped = {issueId:'3',smart:true,status:'ready'};
  const items = [manual,completed,open,pending,skipped];
  const result = decide([smart],items);
  assert.deepEqual(result.remove,[completed]);
  assert.equal(result.remaining,3);
  assert.equal(result.next.item,pending);
  assert.deepEqual([...result.windowIds],['6','7','8']);
  assert.equal(decide([{...smart,cursor:0}],items).remaining,3);
  assert.equal(decide([],items).remaining,0);
  assert.deepEqual(decide([],items).remove,[]);
});

test('overlapping full arc wins, including read and pre-cursor books, and rotates fairly',() => {
  const items = [{issueId:'2',smart:true,status:'ready'}];
  const result = decide([smart,full],items);
  assert.deepEqual(result.promote,new Set(['2']));
  assert.deepEqual(result.remove,[]);
  assert.equal(result.remaining,5);
  assert.equal(result.next.item.issueId,'6');
  assert.equal(result.next.item.arc,true);
  assert.deepEqual([...result.windowIds],['7','8']);
  const next = decide([smart,full],items,'a').next;
  assert.equal(next.item.issueId,'1');
  assert.equal(next.key,'b');
  assert.equal(next.item.arc,true);
  assert.equal(decide([smart,full],items,'b').next.key,'a');
});

test('окно подготовки использует те же пять выпусков только читаемой арки',()=>{
  const arcs = [arc('current','smart','12334567890',1),arc('other','smart','0'),arc('pinned','all','6')];
  const result = plan(arcs,read,id=>{
    const source = copy(id);
    if (source && +id>=7) source.book.id='second';
    return source;
  },[{issueId:'3',smart:true,status:'ready'}],choice,()=>false);
  assert.deepEqual(structuredClone(result.windows.get('current')),[
    {issueId:'3',bookId:'book',first:3,last:3},
    {issueId:'7',bookId:'second',first:7,last:7},
    {issueId:'8',bookId:'second',first:8,last:8},
    {issueId:'9',bookId:'second',first:9,last:9}
  ]);
  assert.equal(result.windows.has('pinned'),false);
  assert.deepEqual(Array.from(result.windows.get('other'),i=>i.issueId),['0']);
});

test('full-arc promotion survives switching back to smart, stale deletion and manual replacements are safe',async () => {
  let state = {items:[],sizes:new Map()};
  const store = create({
    start:async () => async change => {
      change?.(state,{put(){},delete(){}});
      return structuredClone(state);
    },
    load:async () => new Blob(['page'])
  });
  const item = decide([smart],[]).next.item;
  await store.download(item);
  assert.equal(store.snapshot().items[0].smart,true);
  await store.remove(item.id,'7');
  assert.equal(store.has('book',6),true);
  await store.pinArc(decide([full],store.snapshot().items).promote);
  await store.remove(item.id,item.issueId);
  assert.equal(store.snapshot().items[0].arc,true);
  assert.equal(store.has('book',6),true);
  await store.remove(item.id);
  await store.download({...item,smart:false});
  await store.remove(item.id,item.issueId);
  assert.equal(store.has('book',6),true);
});

test('a waiting arc needs a current retry token and an enabled queue, errors remain manual',async () => {
  const item = {...decide([smart],[]).next.item,status:'waiting',retry:{token:'new'}};
  const controls = {'#reader':{hidden:true}};
  let task;
  const starts = [];
  const context = {
    PanelOffline:{
      ready:Promise.resolve(true),
      subscribe:fn => fn({ready:true}),
      snapshot:() => ({items:[item]}),
      download:async (entry,existing,token) => { starts.push(token); entry.status = 'ready'; }
    },
    PanelDownloads:downloadPanel(true),navigator:{onLine:true},Event,
    $:id => controls[id],
    PanelArcs:{queues:() => [arc('a','smart','6')]},
    smartIsRead:read,bestCopy:copy,issueChoice:choice,
    localStorage:{getItem:()=>null,setItem(){}},
    addEventListener(){},dispatchEvent(){},
    setTimeout:fn => task = fn,clearTimeout:() => task = null
  };
  installSmart(context);
  const api = context.PanelSmart;
  api.libraryReady();
  await task();
  assert.ok(api.canRetry(item));
  api.pause();
  assert.equal(api.canRetry(item),false);
  await api.retry('new');
  api.resume();
  await api.retry('old');
  assert.deepEqual(starts,[]);
  await api.retry('new');
  assert.deepEqual(starts,['new']);
  item.status = 'error';
  context.PanelDownloads.offline = false;
  await task();
  assert.deepEqual(starts,['new']);
});

test('startup gate, offline delay, automatic replenishment, pause and explicit resume',async () => {
  const items = [], events = {}, controls = {'#reader':{hidden:true}};
  const marks = new Set(), translated = [];
  let task;
  const context = {
    PanelOffline:{
      ready:Promise.resolve(true),
      subscribe:fn => fn({ready:true}),
      snapshot:() => ({items}),
      download:async (item,existing,token,reserved) => {
        items.push({...item,status:'ready'});
        reserved?.(item,{});
      },
      remove:async id => items.splice(items.findIndex(i => i.id === id),1)
    },
    PanelDownloads:downloadPanel(), navigator:{onLine:false},
    PanelTranslations:{smart:(item,signal,selected)=>{ if (selected()) translated.push(item.issueId); }},
    $:id => controls[id],
    PanelArcs:{queues:() => [{...smart,cursor:0}]},
    smartIsRead:i => marks.has(i.id),
    bestCopy:copy,issueChoice:choice,
    localStorage:{getItem:()=>null,setItem(){}},
    addEventListener:(event,fn) => events[event] = fn,
    setTimeout:fn => task = fn, clearTimeout:() => task = null
  };
  installSmart(context);
  context.PanelSmart.refresh();
  const panel = context.PanelDownloads;
  assert.equal(panel.smart,undefined);
  assert.equal(task,null);
  assert.equal(context.PanelSmart.readingWindow('a').length,0);
  context.PanelSmart.libraryReady();
  assert.deepEqual(Array.from(context.PanelSmart.readingWindow('a'),i=>i.issueId),['1','2','3','5','6']);
  await task();
  assert.equal(items.length,0);
  assert.equal(panel.smart.status,'Продолжим после подключения к библиотеке.');
  context.navigator.onLine = true;
  events.online();
  await task();
  assert.deepEqual(items.map(i => i.issueId),['1','2','3','5','6']);
  marks.add('1');
  controls['#reader'] = {hidden:false,dataset:{bookId:'book',page:'1'}};
  controls['#seek'] = {value:'9'};
  context.PanelSmart.refresh();
  await task();
  assert.deepEqual(items.map(i => i.issueId),['1','2','3','5','6','7']);
  controls['#reader'].hidden = true;
  context.PanelSmart.refresh();
  await task();
  assert.deepEqual(items.map(i => i.issueId),['2','3','5','6','7']);
  assert.equal(panel.smart.status,'Очередь арок обновлена.');
  panel.smart.pause();
  assert.equal(panel.smart.paused,true);
  assert.equal(panel.smart.status,'Загрузка арок приостановлена.');
  assert.equal(context.PanelSmart.readingWindow('a').length,0);
  marks.add('2');
  events.online();
  events['panel:arcs']();
  assert.equal(task,null);
  assert.equal(items.length,5);
  panel.smart.resume();
  assert.equal(panel.smart.paused,false);
  await task();
  assert.deepEqual(items.map(i => i.issueId),['3','5','6','7','8']);
  assert.deepEqual(translated,['1','2','3','5','6','7','8']);
  context.PanelArcs.queues=()=>[arc('pinned','all','912')];
  events['panel:arcs']();
  await task();
  assert.deepEqual(items.filter(i=>i.arc).map(i=>i.issueId),['9','1','2']);
  assert.deepEqual(translated,['1','2','3','5','6','7','8']);
  context.PanelArcs.queues=()=>[];
  events['panel:arcs']();
  assert.equal(panel.smart.enabled,false);
  assert.equal(panel.smart.status,'');
});
