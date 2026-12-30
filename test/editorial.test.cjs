const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');
const {scriptSource} = require('../tools/script-source.cjs');
const {createEditorialStore,editorialLayout} = runInNewContext(
  ['reviewed-layout','editorial'].map(scriptSource).join('\n')+
    '\n;({createEditorialStore,editorialLayout})',
  {AbortSignal,TextDecoder,arkham:{id:'bundled',pages:[['b'.repeat(64),[[0,0,5000,10000]],[]]]}}
);
const book = {id:'sample',pages:1,local:true};
const sha = 'a'.repeat(64), etag = '"'+sha+'"';
const frame = [0,0,10000,10000], dialogue = [20,10,90,100,10,5,120,110];
const row = [sha,[[...frame,0,0,10000,0,0,10000]],[dialogue]];
const edition = {id:book.id,version:1,count:1,pages:{1:row}};

test('загрузка, условный GET, офлайн-перезапуск и отзыв редакционной разметки',async()=>{
  const saved = new Map(), calls = [];
  const env = {
    location:{protocol:'https:'}, navigator:{onLine:true},
    caches:{open:async()=>({match:key=>saved.get(key)?.clone(),put:(key,res)=>saved.set(key,res)})},
    fetch:(path,options)=>{
      calls.push([path,options.headers['If-None-Match']]);
      return calls.length===1 ? Response.json(edition,{headers:{ETag:etag}}) :
        calls.length===2 ? new Response(null,{status:304}) : Response.json({...edition,pages:{}});
    }
  };
  const store = createEditorialStore(env,()=>{});
  const first = store.prepare(book);
  assert.equal(first,store.prepare(book));
  await first;
  assert.equal(store.prepare(book),undefined);
  const page = editorialLayout(book,1,sha,store.get(book.id));
  assert.equal(page.panels[0].polygon.length,3);
  assert.equal(page.dialogues[0].readingIndex,0);
  assert.equal(page.dialogues[0].bubble.x,0.001);
  assert.equal(editorialLayout(book,1,'b'.repeat(64),store.get(book.id)),undefined);
  env.navigator.onLine=false;
  const again = createEditorialStore(env,()=>{});
  await again.prepare(book);
  assert.ok(again.get(book.id).pages[1]);
  env.navigator.onLine=true;
  again.invalidate();
  await again.prepare(book);
  assert.ok(again.get(book.id).pages[1]);
  assert.deepEqual(calls,[['/api/translation/sample/layout',undefined],['/api/translation/sample/layout',etag]]);
  again.invalidate();
  await again.prepare(book);
  assert.equal(again.get(book.id).pages[1],undefined);
  assert.equal(page.panels[0].polygon.length,3);
});

test('неполный ответ, неверные рамки и превышение лимитов не затирают последнюю версию',async()=>{
  let response = Response.json(edition);
  const store = createEditorialStore({location:{protocol:'http:'},fetch:()=>response},()=>{});
  await store.prepare(book);
  const saved = store.get(book.id);
  assert.ok(saved);
  const invalid = [
    {count:2},{id:'other'},{version:2},{pages:{2:row}},{pages:{'01':row}},
    ...[['bad',[frame],[]],[sha,[],[]],[sha,Array(129).fill(frame),[]],
      [sha,[[0,0,10001,10000]],[]],[sha,[[...frame,0,0,1,1,2,2]],[]],
      [sha,[[0,0,100,100,0,0,10,0,0,101]],[]],[sha,[frame],Array(513).fill(dialogue)],
      [sha,[frame],[[...frame,100,0,10,90]]],[sha,[frame],[[0,1,2.5,3]]]
    ].map(value=>({pages:{1:value}}))
  ];
  for (const bad of [new Response(null,{status:404}),new Response('no'),
    new Response(' '.repeat(2*1024*1024)+JSON.stringify(edition)),
    ...invalid.map(overrides=>Response.json({...edition,...overrides}))]) {
    response=bad;
    store.invalidate();
    await store.prepare(book);
    assert.equal(store.get(book.id),saved);
  }
});

test('серверная версия приоритетна, встроенная остаётся для другого SHA того же издания',()=>{
  const bundled = {...book,id:'bundled'};
  const data = {...edition,id:bundled.id};
  assert.equal(editorialLayout(bundled,1,sha,data).panels[0].w,1);
  assert.equal(editorialLayout(bundled,1,'b'.repeat(64),data).panels[0].w,0.5);
  assert.equal(editorialLayout(book,1,sha,data),undefined);
});
