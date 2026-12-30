const {scriptSource} = require('../tools/script-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {plan} = require('node:vm').runInNewContext(scriptSource('smart')+';module.exports',{module:{},Set});
const {create} = require('../src/offline.js');
const {runInNewContext} = require('node:vm');

const arc = (key,mode,ids,cursor = 0) => ({key,title:key,mode,cursor,
  books:ids.split('').map(id => ({id,title:'№'+id}))});
const copy = id => id === '4' ? null : {book:{id:'book'},page:+id,last:+id};
const choice = (id,items) => items.find(i => i.issueId === id);
const read = issue => ['1','2','5'].includes(issue.id);
const smart = arc('a','smart','123345678',5);
const full = arc('b','all','1269',3);
const decide = (arcs,items,previous) => plan(arcs,read,copy,items,choice,item => item.issueId === '5',previous);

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
  const controls = {'#smartPause':{},'#smartResume':{},'#smartStatus':{},'#reader':{hidden:true}};
  let task;
  const starts = [];
  const context = {
    PanelOffline:{
      ready:Promise.resolve(true),
      subscribe:fn => fn({ready:true}),
      snapshot:() => ({items:[item]}),
      download:async (entry,existing,token) => { starts.push(token); entry.status = 'ready'; }
    },
    PanelDownloads:{offline:true},navigator:{onLine:true},Event,
    $:id => controls[id],
    PanelArcs:{queues:() => [arc('a','smart','6')]},
    smartIsRead:read,bestCopy:copy,issueChoice:choice,
    localStorage:{getItem:()=>null,setItem(){}},
    addEventListener(){},dispatchEvent(){},
    setTimeout:fn => task = fn,clearTimeout:() => task = null
  };
  runInNewContext(scriptSource('smart'),context);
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
  const items = [], events = {}, controls = {'#smartPause':{},'#smartResume':{},'#smartStatus':{},'#reader':{hidden:true}};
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
    PanelDownloads:{offline:false}, navigator:{onLine:false},
    PanelTranslations:{smart:(item,signal,selected)=>{ if (selected()) translated.push(item.issueId); }},
    $:id => controls[id],
    PanelArcs:{queues:() => [{...smart,cursor:0}]},
    smartIsRead:i => marks.has(i.id),
    bestCopy:copy,issueChoice:choice,
    localStorage:{getItem:()=>null,setItem(){}},
    addEventListener:(event,fn) => events[event] = fn,
    setTimeout:fn => task = fn, clearTimeout:() => task = null
  };
  runInNewContext(scriptSource('smart'),context);
  context.PanelSmart.refresh();
  assert.equal(task,null);
  context.PanelSmart.libraryReady();
  await task();
  assert.equal(items.length,0);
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
  controls['#smartPause'].onclick();
  marks.add('2');
  events.online();
  events['panel:arcs']();
  assert.equal(task,null);
  assert.equal(items.length,5);
  controls['#smartResume'].onclick();
  await task();
  assert.deepEqual(items.map(i => i.issueId),['3','5','6','7','8']);
  assert.deepEqual(translated,['1','2','3','5','6','7','8']);
  context.PanelArcs.queues=()=>[arc('pinned','all','912')];
  events['panel:arcs']();
  await task();
  assert.deepEqual(items.filter(i=>i.arc).map(i=>i.issueId),['9','1','2']);
  assert.deepEqual(translated,['1','2','3','5','6','7','8']);
});
