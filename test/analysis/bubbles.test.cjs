const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');
const {scriptSource} = require('../../tools/script-source.cjs');
const {create} = require('../../src/offline/offline.js');

const text = {x:.15,y:.12,w:.1,h:.06};
const bubble = {x:.1,y:.1,w:.2,h:.15};
const extra = {x:.7,y:.5,w:.12,h:.05,supplemental:true};
function service(fetch) {
  const state = {items:[],sizes:new Map()};
  const store = create({
    start:async()=>async change=>{
      change?.(state,{put(){},delete(){}});
      return structuredClone(state);
    },
    load:async()=>new Blob(['original'])
  });
  const api = runInNewContext(scriptSource('analysis/bubbles')+'\n;({combineDialogues,requestDialogues})',{
    window:{fetch,PanelOffline:store},navigator:{onLine:true},AbortSignal,setTimeout,clearTimeout
  });
  return {...api,store};
}

test('only independent high-confidence lettering supplements model bubbles',()=>{
  const {combineDialogues} = service();
  const local = [extra,{...text,x:.11,supplemental:true},{...text,x:.45}];
  assert.equal(combineDialogues(undefined,local),local);
  assert.deepEqual(combineDialogues([],local).map(b=>b.x),[extra.x,.11]);
  const merged = combineDialogues([{...text,bubble}],local);
  assert.equal(merged.length,2);
  assert.equal(merged[0].bubble,bubble);
  assert.equal(merged[1].x,extra.x);
  assert.ok(merged.every(box=>box.detected));
});

test('detection uses its own endpoint and downloaded pages retain geometry until removed',async()=>{
  const calls = [];
  const {requestDialogues,store} = service(async (url,options)=>{
    calls.push([url,options.method,JSON.parse(options.body),options.headers['X-Panel']]);
    return Response.json({dialogues:[{...text,bubble}]});
  });
  await store.download({id:'a',bookId:'book',title:'Book',first:1,last:1});
  const boxes = await requestDialogues('book',1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(boxes,[{...text,bubble}]);
  assert.deepEqual(store.pageDialogues('book',1),boxes);
  await requestDialogues('book',1);
  assert.deepEqual(calls,[['/api/translation/dialogues','POST',{id:'book',page:1},'1']]);
  await store.remove('a');
  assert.equal(store.pageDialogues('book',1),undefined);
  await store.storePageDialogues('book',1,boxes);
  assert.equal(store.pageDialogues('book',1),undefined);
});

test('invalid nested bounds and cancelled requests leave the local detector in charge',async()=>{
  let calls = 0;
  const {requestDialogues} = service(async()=>{
    calls++;
    return Response.json({dialogues:[{...text,bubble:{...bubble,w:1}}]});
  });
  assert.equal(await requestDialogues('book',1),undefined);
  assert.equal(await requestDialogues('book',2,AbortSignal.abort()),undefined);
  assert.equal(calls,1);
});
