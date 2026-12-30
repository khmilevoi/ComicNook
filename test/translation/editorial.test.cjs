const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');
const {scriptSource} = require('../../tools/script-source.cjs');
const {createEditorialStore,editorialLayout} = runInNewContext(
  ['translation/reviewed-layout','translation/editorial'].map(scriptSource).join('\n')+
    '\n;({createEditorialStore,editorialLayout})',
  {AbortSignal,TextDecoder}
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
    ...[['bad',[frame],[]],[sha,[],[dialogue]],[sha,Array(129).fill(frame),[]],
      [...row,null],[...row,[]],[...row,{cover:1}],[...row,{ordered:'false'}],
      [...row,{editorial:null}],[...row,{extra:true}],[...row,{},{}],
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

test('целая страница, отсутствие разметки и независимые настройки чтения',async()=>{
  const volume = {...book,pages:5};
  const data = {...edition,count:5,pages:{
    1:[sha,[],[],{cover:false,editorial:false}],
    2:[...row,{ordered:false,cover:true}],
    4:[...row,{editorial:false}],
    5:row
  }};
  const store = createEditorialStore({location:{protocol:'http:'},fetch:()=>Response.json(data)},()=>{});
  assert.equal(store.known(volume),false);
  await store.prepare(volume);
  assert.equal(store.known(volume),true);
  const page = n=>editorialLayout(volume,n,sha,store.get(volume.id));
  assert.equal(page(1).panels.length,0);
  assert.equal(page(1).cover,false);
  assert.equal(page(1).editorial,undefined);
  assert.equal(page(2).cover,true);
  assert.equal(page(2).editorial,volume.id);
  assert.equal(page(2).dialogues[0].readingIndex,undefined);
  assert.equal(page(3),undefined);
  assert.equal(page(4).editorial,undefined);
  assert.equal(page(4).dialogues[0].readingIndex,0);
  assert.equal(page(5).editorial,volume.id);
  assert.equal(page(5).cover,false);
  assert.equal(editorialLayout(volume,5,'b'.repeat(64),data),undefined);
  assert.equal(editorialLayout(volume,5,sha),undefined);
});

test('кеш без ETag и недоступное хранилище не мешают загрузке с сервера', async () => {
  for (const available of [true, false]) {
    const changes = [];
    const requests = [];
    const writes = [];
    const store = createEditorialStore(
      {
        location: { protocol: 'https:' },
        caches: {
          async open() {
            if (!available) throw new Error('Нет доступа к кешу');
            return {
              match: async () => Response.json(edition),
              put: async (url, response) => {
                writes.push([url, response.headers.get('ETag')]);
              },
            };
          },
        },
        fetch(url, { headers }) {
          requests.push([url, headers['If-None-Match']]);
          return Response.json({ ...edition, pages: {} }, { headers: { ETag: etag } });
        },
      },
      (id) => changes.push([id, Boolean(store.get(id).pages[1])]),
    );
    await store.prepare(book);
    assert.deepEqual(requests, [['/api/translation/sample/layout', undefined]]);
    assert.deepEqual(changes, available ? [[book.id, true], [book.id, false]] : [[book.id, false]]);
    assert.deepEqual(writes, available ? [['/api/translation/sample/layout', etag]] : []);
  }
});
