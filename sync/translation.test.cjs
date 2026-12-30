const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} = require('node:fs');
const {createHash} = require('node:crypto');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {setTimeout:pause} = require('node:timers/promises');
const {DatabaseSync} = require('node:sqlite');
const createPreparation = require('./preparation.cjs');
const server = require('./server.cjs');

async function setup(t,run,withKeyFile=false,detect,scheduleResume,preparePanels) {
  const dir = mkdtempSync(join(tmpdir(),'panel-translation-'));
  const catalog = join(dir,'index.json');
  const keyFile = withKeyFile ? join(dir,'mock-secret') : undefined;
  const source = n=>join(dir,'book',n+'.jpg');
  mkdirSync(join(dir,'book'));
  writeFileSync(catalog,JSON.stringify([{id:'book',pages:4,title:'Book'},{id:'other',pages:1,title:'Other'}]));
  for (const n of [1,2,3]) writeFileSync(source(n),String(n===3?1:n));
  let api;
  const close = async()=>{
    if (api) await new Promise(resolve=>api.close(resolve));
    api = undefined;
    await pause(5);
  };
  t.after(async()=>{ await close();rmSync(dir,{recursive:true,force:true}); });
  const restart = async()=>{
    await close();
    api = server(':memory:',catalog,{
      dir:run||detect?join(dir,'cache'):null,run,keyFile,detect,scheduleResume,preparePanels
    });
    await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
  };
  await restart();
  const request = (path,options)=>fetch('http://127.0.0.1:'+api.address().port+'/api/translation'+path,options);
  const get = (path='/book')=>request(path);
  const post = (body,headers={})=>request('',{method:'POST',
    headers:{'X-Panel':'1','Content-Type':'application/json',...headers},body:JSON.stringify({id:'book',...body})});
  const wait = async expected=>{
    for (let i=0;i<100;i++) {
      const state = await (await get()).json();
      if (!state.pending?.length) return assert.deepEqual(state,{pending:[],failed:[],ready:[],...expected});
      await pause(15);
    }
    assert.fail('Queue did not settle');
  };
  const geometry = (page,extra={},headers={})=>request('/dialogues',{method:'POST',
    headers:{'X-Panel':'1','Content-Type':'application/json',...headers},
    body:JSON.stringify({id:'book',page,...extra})});
  const ready = async page=>{
    for (let i=0;i<100;i++) {
      const response = await geometry(page);
      if (response.status!==202) return response;
      await pause(15);
    }
    assert.fail('Detection did not settle');
  };
  return {get,post,restart,wait,source,keyFile,geometry,ready,dir};
}

function saveGeometry(input,out,dialogues) {
  const sha256 = createHash('sha256').update(readFileSync(input)).digest('hex');
  writeFileSync(out,JSON.stringify({sha256,dialogues}));
}

const picture = n=>Buffer.from([255,216,n,255,217]);
const sha = bytes=>createHash('sha256').update(bytes).digest('hex');
function publish(testBook,n,bytes,dialogues=[]) {
  const {dir,source} = testBook;
  const location = join(dir,'cache','reviewed','book');
  mkdirSync(location,{recursive:true});
  const revision = sha(bytes);
  const output = join(location,revision+'.jpg');
  const manifest = join(location,'manifest.json');
  const row = {source:sha(readFileSync(source(n))),revision,dialogues};
  writeFileSync(output,bytes);
  writeFileSync(manifest,JSON.stringify({id:'book',pages:{[n]:row}}));
  return {output,manifest,row,revision};
}

async function preparation(t,prepare) {
  const panels=[], requests=[], translated=[], detected=[];
  const book=await setup(t,async(input,out)=>{
    const n=readFileSync(input)[2];
    translated.push(n);
    saveGeometry(input,out.replace(/\.jpg$/,'.geometry.json'),[]);
    writeFileSync(out,picture(n+10));
  },false,async(input,out)=>{
    detected.push(readFileSync(input)[2]);
    saveGeometry(input,out,[]);
  },undefined,async({id,page},signal)=>{
    panels.push(page);
    requests.push([id,page]);
    const result=await prepare?.(page,signal);
    return result ?? {status:200,data:{
      sha256:sha(readFileSync(join(book.dir,id,page+'.jpg'))),panels:[{x:0,y:0,w:1,h:1}]
    }};
  });
  for (const n of [1,2,3,4]) writeFileSync(book.source(n),picture(n));
  // Только наблюдаем за результатом. Опрос /dialogues сам мог бы запустить распознавание.
  const prepared=pages=>t.waitFor(()=>{
    for (const n of pages) {
      const digest=sha(picture(n));
      const result=JSON.parse(readFileSync(join(book.dir,'cache',digest+'.geometry.json'),'utf8'));
      assert.deepEqual(result,{sha256:digest,dialogues:[]});
    }
  });
  return {...book,panels,requests,translated,detected,prepared};
}

const turn=()=>new Promise(resolve=>setImmediate(resolve));

function layoutQueue(t,preparePanels,pageLayout=async()=>null) {
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE paused_books(id TEXT PRIMARY KEY)');
  const controller=new AbortController();
  const options={
    preparePanels,readCatalog:()=>new Map([['book',4]]),stamp:()=> 'v1',
    manual:{pageLayout,page:async()=>null},signal:controller.signal,kick(){}
  };
  const queue=createPreparation(db,options);
  t.after(async()=>{
    controller.abort();
    await queue.close();
    db.close();
  });
  return {queue,db,options};
}

test('two layout slots reserve distinct pages during manual checks and close waits for both',async t=>{
  const gates=[Promise.withResolvers(),Promise.withResolvers()];
  const checks=[],sent=[];
  const {queue,db,options}=layoutQueue(t,async({page})=>{
    sent.push(page);
    return {status:200};
  },async(id,n)=>{
    checks.push(n);
    return gates[n-1].promise;
  });
  let closed=false;
  try {
    queue.add('book',[1,2],2);
    await turn();
    queue.add('book',[1,2],1);
    await turn();
    assert.deepEqual(checks,[2,1]);
    const stopping=queue.close().then(()=>{closed=true;});
    gates[1].resolve();
    await turn();
    assert.equal(closed,false);
    gates[0].resolve();
    await stopping;
    assert.deepEqual(sent,[]);
    const resumed=createPreparation(db,{...options,manual:{pageLayout:async()=>null,page:async()=>null}});
    await turn();
    await resumed.close();
    assert.deepEqual(sent,[1,2]);
  } finally { for (const gate of gates) gate.resolve(); }
});

test('each 429 defers one slot and a repeated plan cannot bypass either delay',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const submitted=[];
  const {queue}=layoutQueue(t,async({page})=>{
    submitted.push(page);
    if (submitted.length<=2) return {status:429,seconds:page};
    return {status:200};
  });
  queue.add('book',[1,2,3],0);
  await turn();
  queue.add('book',[1,2,3],3);
  t.mock.timers.tick(999);
  await turn();
  assert.deepEqual(submitted,[1,2]);
  t.mock.timers.tick(1);
  await turn();
  await turn();
  assert.deepEqual(submitted,[1,2,3,1]);
  t.mock.timers.tick(999);
  await turn();
  assert.deepEqual(submitted,[1,2,3,1]);
  t.mock.timers.tick(1);
  await turn();
  assert.deepEqual(submitted,[1,2,3,1,2]);
});

test('a pause during manual checks prevents submission until resume',async t=>{
  const gate=Promise.withResolvers(),sent=[];
  const {queue,db}=layoutQueue(t,async({page})=>{sent.push(page);},()=>gate.promise);
  queue.add('book',[1,2],1);
  await turn();
  db.exec("INSERT INTO paused_books VALUES ('book')");
  gate.resolve();
  await turn();
  assert.deepEqual(sent,[]);
  db.exec("DELETE FROM paused_books WHERE id='book'");
  queue.wake();
  await turn();
  assert.deepEqual(sent,[1,2]);
});

test('parallel layout jobs share one serial geometry worker',async t=>{
  const release=Promise.withResolvers(),started=Promise.withResolvers(),both=Promise.withResolvers();
  let active=0,peak=0,layouts=0,done=0;
  const book=await setup(t,null,false,async(input,out)=>{
    active++;
    peak=Math.max(peak,active);
    started.resolve();
    await release.promise;
    saveGeometry(input,out,[]);
    active--;
    done++;
  },undefined,async()=>{
    if (++layouts===2) both.resolve();
    await both.promise;
    return {status:200};
  });
  try {
    assert.equal((await book.post({intent:'smart',pages:[],prepare:{pages:[1,2]}})).status,200);
    await started.promise;
    assert.equal(layouts,2);
    assert.equal(active,1);
  } finally { both.resolve(); release.resolve(); }
  await t.waitFor(()=>assert.equal(done,2));
  assert.equal(peak,1);
});

test('reading prepares the current page first and translates only explicitly requested pages',async t=>{
  const {post,wait,prepared,panels,translated,detected}=await preparation(t);
  const prepare={first:1,last:3,current:2};
  assert.equal((await post({intent:'reading',pages:[2],priority:2,prepare})).status,200);
  await prepared([1,2,3]);
  await wait({ready:[2]});
  assert.equal(panels[0],2);
  assert.deepEqual([...panels].sort(),[1,2,3]);
  assert.deepEqual(translated,[2]);
  assert.deepEqual([...detected].sort(),[1,3]);
});

test('smart preparation without a translation request keeps gaps and skips reviewed pages',async t=>{
  const book=await preparation(t);
  const {revision}=publish(book,3,picture(13));
  const request={intent:'smart',pages:[],prepare:{pages:[1,3,4]}};
  assert.equal((await book.post(request)).status,200);
  await book.prepared([1,4]);
  await book.wait({ready:[3],revisions:{3:revision}});
  assert.deepEqual([...book.panels].sort(),[1,4]);
  assert.deepEqual([...book.detected].sort(),[1,4]);
  assert.deepEqual(book.translated,[]);
});

test('invalid preparation cannot schedule either provider or detector',async t=>{
  const {post,wait,panels,translated,detected}=await preparation(t);
  const range={first:1,last:3,current:2};
  const reading={intent:'reading',pages:[1]};
  for (const body of [
    {intent:'reading',pages:[]},{intent:'smart',pages:[]},
    {page:1,prepare:range},{pages:[1],prepare:range},
    {...reading,prepare:range,retry:true},{...reading,pages:[4],prepare:range},
    {intent:'smart',pages:[2],prepare:{pages:[1,3]}},
    ...[null,{},[],{pages:[1]},{...range,current:4},{...range,first:0},
      {...range,last:5},{...range,current:1.5},{...range,first:3,last:2},
      {...range,current:'1'},{...range,extra:1}].map(prepare=>({...reading,prepare})),
    ...[range,{pages:[]},{pages:[0]},{pages:[5]},{pages:[1,1]},{pages:[1,'2']}]
      .map(prepare=>({intent:'smart',pages:[1],prepare}))
  ]) assert.equal((await post(body)).status,400,JSON.stringify(body));
  await wait({});
  assert.deepEqual({panels,translated,detected},{panels:[],translated:[],detected:[]});
});

for (const last of [3,2]) {
  test('paused preparation resumes after an interrupted Jev call through page '+last,async t=>{
    const started=Promise.withResolvers();
    const expected=last===3 ? [2,3] : [2];
    const book=await preparation(t,async(n,signal)=>{
      if (book.panels.length>expected.length) return;
      if (book.panels.length===expected.length) started.resolve();
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      return {status:503};
    });
    const request={intent:'reading',pages:[],prepare:{first:2,last,current:2}};
    assert.equal((await book.post(request)).status,200);
    await started.promise;
    assert.equal((await book.post({paused:true})).status,200);
    await book.restart();
    assert.equal((await (await book.get()).json()).paused,true);
    assert.equal((await book.post(request)).status,409);
    assert.deepEqual([...book.panels].sort(),expected);
    assert.deepEqual(book.detected,[]);
    assert.equal((await book.post({paused:false})).status,200);
    await book.prepared(expected);
    assert.deepEqual([...book.panels].sort(),expected);
    assert.deepEqual([...book.detected].sort(),expected);
    assert.deepEqual(book.translated,[]);
    await book.wait({});
  });
}

test('keyless preparation without DeepL resumes on startup before any HTTP request',async t=>{
  const started=Promise.withResolvers(),panels=[],detected=[];
  const book=await setup(t,null,false,async(input,out)=>{
    saveGeometry(input,out,[]);
    detected.push(input);
  },undefined,async({page},signal)=>{
    panels.push(page);
    if (panels.length===1) {
      started.resolve();
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    }
    return {status:503,disabled:true,seconds:3600};
  });
  assert.equal((await book.get()).status,503);
  const prepare={first:1,last:2,current:1};
  assert.equal((await book.post({intent:'reading',pages:[],prepare})).status,200);
  await started.promise;
  await book.restart();
  await t.waitFor(()=>assert.equal(detected.length,2));
  assert.deepEqual([...panels].sort(),[1,2]);
  assert.deepEqual([...detected].sort(),[book.source(1),book.source(2)]);
  assert.equal((await book.get()).status,503);
});

test('reading preparation takes the next slot while another book is being prepared',async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers(),other=Promise.withResolvers();
  const book=await preparation(t,async n=>{
    if (book.panels.length===2) started.resolve();
    if (n===2) await release.promise;
    if (n===3) await other.promise;
  });
  mkdirSync(join(book.dir,'other'));
  writeFileSync(join(book.dir,'other','1.jpg'),picture(9));
  assert.equal((await book.post({intent:'smart',pages:[],prepare:{pages:[2,3,4]}})).status,200);
  await started.promise;
  try {
    const prepare={first:1,last:1,current:1};
    assert.equal((await book.post({id:'other',intent:'reading',pages:[],prepare})).status,200);
    assert.deepEqual([...book.requests].sort(),[['book',2],['book',3]]);
    other.resolve();
    await book.prepared([9,3,4]);
    assert.deepEqual(book.requests.slice(2),[['other',1],['book',4]]);
  } finally { release.resolve(); other.resolve(); }
  await book.prepared([2,9,3,4]);
  assert.equal(book.requests.length,4);
  assert.deepEqual(book.translated,[]);
});

test('preparation only retries busy slots and still detects text on failed or limited pages',async t=>{
  const outcomes={
    1:[{status:429,seconds:0.001},{status:503}],
    2:[{status:503,limited:true,seconds:3600}],
    3:[{status:503,disabled:true,seconds:3600}]
  };
  const book=await preparation(t,n=>outcomes[n].shift());
  const prepare={pages:[1,2,3]};
  assert.equal((await book.post({intent:'smart',pages:[],prepare})).status,200);
  await book.prepared(prepare.pages);
  assert.deepEqual([...book.panels].sort(),[1,1,2,3]);
  assert.deepEqual([...book.detected].sort(),prepare.pages);
  assert.deepEqual(book.translated,[]);
});

test('repeating a preparation plan after restart cannot replay an uncertain Jev charge',async t=>{
  const book=await preparation(t,n=>n===1 ? {status:503} : undefined);
  const submit=pages=>book.post({intent:'smart',pages:[],prepare:{pages}});
  assert.equal((await submit([1,2])).status,200);
  await book.prepared([1,2]);
  await book.restart();
  assert.equal((await submit([1,3])).status,200);
  await book.prepared([3]);
  assert.deepEqual([...book.panels].sort(),[1,2,3]);
  assert.deepEqual([...book.detected].sort(),[1,2,3]);
  writeFileSync(book.source(1),picture(8));
  assert.equal((await submit([1,4])).status,200);
  await book.prepared([8,4]);
  assert.deepEqual([...book.panels].sort(),[1,1,2,3,4]);
  assert.deepEqual([...book.detected].sort(),[1,2,3,4,8]);
  assert.deepEqual(book.translated,[]);
});

test('queued preparation rechecks editorial layouts and changed originals before a provider call',async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const book=await preparation(t,async n=>{
    if (book.panels.length===2) started.resolve();
    if (n===1 || n===4) await release.promise;
  });
  const prepare={first:1,last:4,current:4};
  assert.equal((await book.post({intent:'reading',pages:[],prepare})).status,200);
  await started.promise;
  try {
    const {manifest,row}=publish(book,2,picture(12));
    const drawing={source:row.source,frames:[[0,0,10000,10000]]};
    writeFileSync(manifest,JSON.stringify({id:'book',pages:{2:drawing}}));
    writeFileSync(book.source(3),picture(8));
  } finally { release.resolve(); }
  await book.prepared([1,4]);
  assert.deepEqual([...book.panels].sort(),[1,4]);
  assert.deepEqual([...book.detected].sort(),[1,4]);
  assert.deepEqual(book.translated,[]);
});

test('editorial layout is read-only, scoped by edition and source, and independent of translated JPEGs',async t=>{
  let calls = 0;
  const book = await setup(t,null,false,async()=>{calls++;});
  const {source,get,geometry} = book;
  writeFileSync(source(1),picture(1));
  writeFileSync(source(2),picture(2));
  const path = '/book/layout';
  const empty = {version:1,id:'book',count:4,pages:{}};
  assert.deepEqual(await (await get(path)).json(),empty);
  assert.equal((await get('/unknown/layout')).status,404);
  assert.equal((await get(path+'?ignored=1')).status,404);
  const {output,manifest,row} = publish(book,1,picture(11));
  // Existing translations without frames are still served, but have no layout.
  assert.deepEqual(await (await get(path)).json(),empty);
  const frames = [[0,0,5000,10000,0,0,5000,0,4000,10000,0,10000],[5000,0,10000,10000]];
  const box = {x:.1,y:.3,w:.1,h:.2,bubble:{x:.08,y:.19,w:.15,h:.4}};
  const text = [[1000,3000,2000,5000,800,1900,2300,5900]];
  const second = {source:sha(picture(2)),frames,dialogues:[{...box,private:'discard'}]};
  const replace = pages=>writeFileSync(manifest,JSON.stringify({id:'book',pages}));
  replace({1:{...row,frames},2:second});
  rmSync(output);
  const response = await get(path), raw = await response.text();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const etag = '"'+sha(raw)+'"';
  assert.equal(response.headers.get('etag'),etag);
  assert.deepEqual(JSON.parse(raw),{...empty,pages:{1:[row.source,frames,[]],2:[second.source,frames,text]}});
  assert.deepEqual(await (await geometry(2)).json(),{dialogues:[box]});
  assert.equal(calls,0);
  const url = response.url;
  const poll = ()=>fetch(url,{headers:{'If-None-Match':etag}});
  const hit = await poll();
  assert.equal(hit.status,304);
  assert.equal(hit.headers.get('etag'),etag);
  assert.equal((await fetch(url,{headers:{Origin:'https://example.org'}})).status,403);
  assert.equal((await fetch(url,{method:'POST'})).status,404);
  writeFileSync(source(1),picture(5));
  assert.deepEqual(await (await poll()).json(),{...empty,pages:{2:[second.source,frames,text]}});
  replace({});
  assert.deepEqual(await (await poll()).json(),empty);
});

test('a transient source read failure never publishes a partial layout or poisons the SHA cache',async t=>{
  const book = await setup(t,null,false,async()=>{});
  const {source,get} = book;
  for (const n of [1,2]) writeFileSync(source(n),picture(n));
  const {manifest} = publish(book,1,picture(11));
  const frames = [[0,0,10000,10000]];
  const row = n=>({source:sha(picture(n)),frames});
  writeFileSync(manifest,JSON.stringify({id:'book',pages:{1:row(1),2:row(2)}}));
  const fs = require('node:fs/promises');
  const open = fs.open;
  let attempts = 0;
  t.mock.method(fs,'open',async(path,...args)=>{
    if (path===source(2) && ++attempts===1) throw Error('EIO');
    return open(path,...args);
  });
  assert.equal((await get('/book/layout')).status,503);
  const pages = (await (await get('/book/layout')).json()).pages;
  assert.deepEqual(Object.keys(pages),['1','2']);
  assert.equal((await get('/book/layout')).status,200);
  assert.equal(attempts,2);
});

test('layout-only releases leave paid state independent and geometry follows manifest rollback',async t=>{
  let calls = 0;
  const book = await setup(t,async(_,out)=>{calls++;writeFileSync(out,'machine');});
  const {source,get,post,wait} = book;
  writeFileSync(source(1),picture(1));
  writeFileSync(source(2),picture(2));
  const {manifest,row,revision} = publish(book,1,picture(11));
  const frames = [[0,0,10000,10000]];
  const old = [{x:0,y:0,w:.5,h:.1}], next = [{x:.5,y:.8,w:.2,h:.2}];
  const replace = dialogues=>writeFileSync(manifest,JSON.stringify({id:'book',pages:{
    1:{...row,frames,dialogues},2:{source:sha(picture(2)),frames}
  }}));
  const header = async()=>JSON.parse((await get('/book/1.jpg?revision='+revision)).headers.get('x-panel-dialogues'));
  replace(old);
  await wait({ready:[1],revisions:{1:revision}});
  const etag = (await get('/book/layout')).headers.get('etag');
  assert.deepEqual(await header(),old);
  replace(next);
  assert.notEqual((await get('/book/layout')).headers.get('etag'),etag);
  assert.deepEqual(await header(),next);
  replace(old);
  assert.equal((await get('/book/layout')).headers.get('etag'),etag);
  assert.deepEqual(await header(),old);
  assert.equal(calls,0);
  assert.equal((await post({page:2})).status,202);
  await wait({ready:[1,2],revisions:{1:revision}});
  assert.equal(calls,1);
});

test('worker receives reviewed frames on stdin and only explicitly ordered text',async t=>{
  const {source,get,post,wait,dir,keyFile} = await setup(t,null,true,async()=>{});
  const worker = join(dir,'layout.py');
  const env = {PANEL_TRANSLATION_WORKER:worker,
    PANEL_TRANSLATION_PYTHON:process.platform==='win32'?'python':'python3'};
  for (const [name,value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(()=>{
      if (previous===undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    process.env[name] = value;
  }
  writeFileSync(worker,`
import json, os, sys
assert os.environ["PANEL_READING_LAYOUT"] == "stdin"
with open(sys.argv[2], "w") as out:
    json.dump([os.environ["PANEL_NODE"], json.load(sys.stdin)], out)
`);
  writeFileSync(keyFile,'mock');
  const frames = [[0,0,5000,10000],[5000,0,10000,10000]];
  const panels = [{x:0,y:0,w:.5,h:1},{x:.5,y:0,w:.5,h:1}];
  const dialogues = [{x:.2,y:.6,w:.1,h:.1},{x:.5,y:.1,w:.1,h:.1}];
  const pages = {};
  for (const n of [1,2,3]) {
    writeFileSync(source(n),picture(n));
    pages[n] = {source:sha(picture(n)),frames,dialogues,options:{ordered:n!==2}};
  }
  pages[3].source = sha(picture(4));
  const location = join(dir,'cache','reviewed','book');
  mkdirSync(location,{recursive:true});
  writeFileSync(join(location,'manifest.json'),JSON.stringify({id:'book',pages}));
  assert.equal((await post({pages:[1,2,3],intent:'reading'})).status,200);
  await wait({ready:[1,2,3]});
  const layout = async n=>(await get('/book/'+n+'.jpg')).json();
  assert.deepEqual(await layout(1),[process.execPath,{panels,dialogues}]);
  assert.deepEqual(await layout(2),[process.execPath,{panels}]);
  assert.deepEqual(await layout(3),[process.execPath,{}]);
});

test('a reviewed overview has zero stops, optional flags and no dependency on a JPEG',async t=>{
  const book = await setup(t,null,false,async()=>{throw Error();});
  for (const n of [1,2,3]) writeFileSync(book.source(n),picture(n));
  const {manifest,row} = publish(book,1,picture(11));
  const options = {cover:false,ordered:false,editorial:false};
  const frames = [[0,0,10000,10000]];
  const pages = {
    1:{...row,frames:[],options},
    2:{source:sha(picture(2)),frames:[],options:{}},
    3:{source:sha(picture(3)),frames,options:{cover:true}}
  };
  writeFileSync(manifest,JSON.stringify({id:'book',pages}));
  const response = await book.get('/book/layout');
  assert.deepEqual((await response.json()).pages,{
    1:[row.source,[],[],options],2:[pages[2].source,[],[]],3:[pages[3].source,frames,[],pages[3].options]
  });
  pages[1].options = {ordered:true};
  writeFileSync(manifest,JSON.stringify({id:'book',pages}));
  assert.notEqual((await book.get('/book/layout')).headers.get('etag'),response.headers.get('etag'));
  writeFileSync(book.source(2),picture(8));
  assert.deepEqual(Object.keys((await (await book.get('/book/layout')).json()).pages),['1','3']);
  assert.equal((await book.get('/book/1.jpg')).status,200);
});

test('bad editorial frames never invalidate an existing translation or leak arbitrary fields',async t=>{
  const book = await setup(t,null,false,async()=>{throw Error();});
  writeFileSync(book.source(1),picture(1));
  const {manifest,row} = publish(book,1,picture(11));
  const full = [0,0,10000,10000];
  const invalid = [[null],[[0,0,0,10000]],[[0,0,1.1,10000]],[[0,0,10000,10001]],
    [[0,0,1,1,0,0,2,0,1,1]],[[...full,0,0,1,1,2,2]],[[...full,0,0,1,0,1,1,2]],
    [[...full,...Array(130).fill(1)]],Array(129).fill(full)].map(frames=>({frames}));
  invalid.push({frames:[],dialogues:[{x:.1,y:.3,w:.1,h:.2}]});
  for (const options of [null,[],{unknown:true},{ordered:1},{editorial:'false'},{cover:null}]) {
    invalid.push({frames:[full],options});
  }
  for (const patch of invalid) {
    writeFileSync(manifest,JSON.stringify({id:'book',pages:{1:{...row,...patch}}}));
    assert.deepEqual((await (await book.get('/book/layout')).json()).pages,{});
    assert.equal((await book.get('/book/1.jpg')).status,200);
  }
});

test('a reviewed page allows keyless preparation of other pages without offering paid translation',async t=>{
  const panels = [], detected = [];
  const book = await setup(t,null,false,async(input,out)=>{
    detected.push(readFileSync(input)[2]);
    saveGeometry(input,out,[]);
  },undefined,async({page})=>panels.push(page));
  writeFileSync(book.source(1),picture(1));
  writeFileSync(book.source(2),picture(2));
  publish(book,1,picture(11));
  const state = await book.get();
  assert.equal(state.status,200);
  assert.equal(state.headers.get('x-panel-translation'),'disabled');
  assert.deepEqual((await state.json()).ready,[1]);
  const prepare = {first:1,last:2,current:2};
  assert.equal((await book.post({intent:'reading',pages:[2],prepare})).status,503);
  const response = await book.post({intent:'reading',pages:[],prepare});
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{ready:[],pending:[],failed:[]});
  await t.waitFor(()=>assert.deepEqual(detected,[2]));
  assert.deepEqual(panels,[2]);
});

test('reviewed pages, metadata and revisions remain available without a key or a worker',async t=>{
  let calls = 0;
  const book = await setup(t,null,false,async()=>{calls++;});
  const {source,get,geometry,post,restart} = book;
  const box = {x:.1,y:.3,w:.1,h:.2,bubble:{x:.08,y:.19,w:.15,h:.4}};
  writeFileSync(source(1),picture(1));
  writeFileSync(source(3),picture(1));
  const {revision} = publish(book,1,picture(11),[{...box,text:'private'}]);
  const status = {ready:[1],failed:[],pending:[],revisions:{1:revision}};
  const batch = await get('?ids=book,other');
  assert.equal(batch.headers.get('x-panel-translation'),'disabled');
  assert.deepEqual((await batch.json()).book,status);
  assert.deepEqual(await (await get()).json(),status);
  assert.deepEqual(await (await post({pages:[1],intent:'reading'})).json(),status);
  assert.deepEqual(await (await geometry(1)).json(),{dialogues:[box]});
  for (const response of [await post({page:1,retry:true}),await get('/book/1.jpg?revision='+revision)]) {
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.deepEqual(JSON.parse(response.headers.get('x-panel-dialogues')),[box]);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),picture(11));
  }
  assert.equal((await get('/book/1.jpg?revision='+sha('wrong'))).status,404);
  assert.equal((await post({page:3})).status,503);
  await restart();
  assert.deepEqual(await (await get()).json(),status);
  assert.equal(calls,0);
});

test('reviewed files shadow a paid result without mutating it and invalidate on changes',async t=>{
  let calls = 0;
  const book = await setup(t,async(_,out)=>{calls++;writeFileSync(out,'old');});
  const {source,get,post,wait,geometry} = book;
  writeFileSync(source(1),picture(1));
  await post({page:1});
  await wait({ready:[1]});
  const first = publish(book,1,picture(11));
  await wait({ready:[1],revisions:{1:first.revision}});
  const {revision,output,manifest,row} = publish(book,1,picture(12));
  await wait({ready:[1],revisions:{1:revision}});
  assert.deepEqual(await (await geometry(1)).json(),{dialogues:[]});
  assert.deepEqual(await (await post({pages:[1,2],intent:'smart'})).json(),
    {ready:[1],pending:[2],failed:[],revisions:{1:revision}});
  const old = {ready:[1,2]};
  await wait({...old,revisions:{1:revision}});
  writeFileSync(output,picture(13));
  await wait(old);
  assert.equal(await (await get('/book/1.jpg')).text(),'old');
  writeFileSync(output,picture(12));
  await wait({...old,revisions:{1:revision}});
  writeFileSync(source(1),picture(2));
  await wait({ready:[2]});
  assert.equal((await get('/book/1.jpg')).status,404);
  writeFileSync(source(1),picture(1));
  await wait({...old,revisions:{1:revision}});
  for (const invalid of ['{',JSON.stringify({id:'other',pages:{1:row}}),
    JSON.stringify({id:'book',pages:{1:{...row,revision:'../invalid'}}}),
    JSON.stringify({id:'book',pages:{1:{...row,dialogues:[{x:0,y:0,w:4,h:1}]}}})]) {
    writeFileSync(manifest,invalid);
    await wait({ready:[2]});
  }
  assert.equal(calls,2);
});

test('publication also protects queued translations accepted before the editorial release',async t=>{
  const first = Promise.withResolvers(), release = Promise.withResolvers();
  let calls = 0;
  const book = await setup(t,async(_,out)=>{
    calls++;
    first.resolve();
    await release.promise;
    writeFileSync(out,'paid');
  });
  writeFileSync(book.source(2),picture(2));
  await book.post({pages:[1,2],intent:'reading'});
  await first.promise;
  let revision;
  try { ({revision} = publish(book,2,picture(12))); }
  finally { release.resolve(); }
  await book.wait({ready:[1,2],revisions:{2:revision}});
  await book.post({page:3});
  await book.wait({ready:[1,2,3],revisions:{2:revision}});
  assert.equal(calls,1);
});

test('manual refinement reuses the CPU slot, publishes a revision and preserves it on failure',async t=>{
  const dir = mkdtempSync(join(tmpdir(),'panel-refine-'));
  const id = 'book', input = join(dir,id,'1.jpg');
  mkdirSync(join(dir,id));
  writeFileSync(input,'source');
  const hash = data=>createHash('sha256').update(data).digest('hex');
  const page = {id,page:1,sha256:hash('source')};
  const box = {x:.1,y:.3,w:.4,h:.2};
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const calls = [];
  let failure;
  const api = require('./translation.cjs')(join(dir,'index.json'),()=>new Map([[id,1]]),{
    dir:join(dir,'cache'),
    async run(source,out,signal,detailed=false) {
      calls.push(detailed);
      if (!detailed) {
        started.resolve();
        await release.promise;
        saveGeometry(source,out.replace(/\.jpg$/,'.geometry.json'),[]);
        writeFileSync(out,'old');
        return;
      }
      writeFileSync(out.replace(/\.jpg$/,'.geometry.json'),JSON.stringify({
        sha256:page.sha256,recognized:1,dialogues:[{...box,text:'private'}]
      }));
      writeFileSync(out+'.dialogues.json',JSON.stringify({sha256:hash('new'),translated:1,dialogues:[box]}));
      writeFileSync(out,'new');
      if (failure) throw Error(failure);
    },
    async detect(source,out,signal,detailed) {
      assert.equal(detailed,true);
      saveGeometry(source,out,[]);
    }
  });
  t.after(()=>{api.close();rmSync(dir,{recursive:true,force:true});});
  const request = async (url,body)=>{
    const res = {
      setHeader(){},writeHead(status){this.status=status;return this;},
      end(data){this.data=Buffer.isBuffer(data)?data.toString():JSON.parse(data);}
    };
    await api.handle({method:body?'POST':'GET',url:'/api/translation'+url},res,body);
    return res.data;
  };
  await request('',{id,page:1});
  await started.promise;
  const one = api.refine(page), two = api.refine(page);
  assert.equal(one,two);
  assert.deepEqual(calls,[false]);
  release.resolve();
  const result = await one;
  assert.deepEqual(result.before,{dialogues:[],revision:hash('old')});
  assert.deepEqual(result.after,{dialogues:[box],revision:hash('new'),recognized:1,translated:1});
  assert.deepEqual(calls,[false,true]);
  assert.deepEqual((await request('/book')).revisions,{1:hash('new')});
  assert.equal(await request('/book/1.jpg?revision='+hash('new')),'new');
  assert.deepEqual(await request('/dialogues',{id,page:1}),{dialogues:[box]});
  failure = 'sensitive details';
  const failed = await api.refine(page);
  assert.equal(failed.error,'processing');
  assert.equal(failed.after.revision,null);
  assert.equal(await request('/book/1.jpg'),'new');
  await request('',{id,paused:true});
  const paused = await api.refine(page);
  assert.equal(paused.error,'paused');
  assert.deepEqual(paused.after.dialogues,[]);
  assert.deepEqual(await request('/dialogues',{id,page:1}),{dialogues:[]});
  await assert.rejects(api.refine({...page,sha256:hash('stale')}));
  assert.deepEqual(calls,[false,true,true]);
});

test('standalone detection is keyless, coalesced and cached by original content only',async t=>{
  const box = {x:.2,y:.2,w:.1,h:.1,bubble:{x:.1,y:.1,w:.4,h:.3}};
  let calls = 0;
  const {geometry,ready,restart,source,post} = await setup(t,null,false,async(input,out)=>{
    calls++;
    await pause(20);
    saveGeometry(input,out,[{...box,text:'private',bubble:{...box.bubble,secret:'private'}}]);
  });
  assert.equal((await post({page:1})).status,503);
  assert.equal((await geometry(1,{},{'X-Panel':'0'})).status,403);
  assert.equal((await geometry(1,{},{Origin:'https://other.invalid'})).status,403);
  for (const n of [0,5,'1',null]) assert.equal((await geometry(n)).status,400);
  assert.equal((await geometry(1,{id:'../bad'})).status,400);
  assert.equal((await geometry(1,{intent:'reading'})).status,400);
  assert.equal((await geometry(4)).status,404);
  assert.equal(calls,0);
  assert.equal((await geometry(1)).status,202);
  for (const response of await Promise.all([ready(1),ready(1),ready(3)])) {
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{dialogues:[box]});
  }
  await restart();
  assert.deepEqual(await (await ready(1)).json(),{dialogues:[box]});
  assert.equal(calls,1);
  writeFileSync(source(1),'replacement');
  assert.equal((await ready(1)).status,200);
  assert.equal(calls,2);
});

test('detection shares the translation CPU slot and consumes its result before rendering',async t=>{
  const started = Promise.withResolvers(),release = Promise.withResolvers();
  let calls=0;
  const {geometry,ready,post,wait} = await setup(t,async(input,out)=>{
    saveGeometry(input,out.replace(/\.jpg$/,'.geometry.json'),[]);
    started.resolve();
    await release.promise;
    writeFileSync(out,'result');
  },false,async(input,out)=>{calls++;saveGeometry(input,out,[]);});
  await post({page:1});
  await started.promise;
  try {
    assert.deepEqual(await (await geometry(1)).json(),{dialogues:[]});
    assert.equal((await geometry(2)).status,202);
    await pause(20);
    assert.equal(calls,0);
  } finally {release.resolve();}
  assert.deepEqual(await (await ready(2)).json(),{dialogues:[]});
  assert.equal(calls,1);
  await wait({ready:[1]});
});

test('invalid detector output does not leak or cause repeated worker launches',async t=>{
  let calls=0;
  const {ready,geometry} = await setup(t,null,false,async(input,out)=>{
    calls++;
    saveGeometry(input,out,[{x:0,y:0,w:1,h:1,bubble:{x:.5,y:0,w:1,h:1}}]);
  });
  assert.equal((await ready(1)).status,503);
  assert.deepEqual(await (await geometry(1)).json(),{status:'failed'});
  assert.equal(calls,1);
});

test('shutdown cancels standalone detection and does not enqueue a paid retry',async t=>{
  const started = Promise.withResolvers(), aborted = Promise.withResolvers();
  let paid=0;
  const {geometry,restart,wait} = await setup(t,async()=>{paid++;},false,async(_,__,signal)=>{
    started.resolve();
    await new Promise((_,reject)=>signal.addEventListener('abort',()=>{
      aborted.resolve();
      reject(Error('cancelled'));
    }));
  });
  assert.equal((await geometry(1)).status,202);
  await started.promise;
  await restart();
  await aborted.promise;
  await wait({});
  assert.equal(paid,0);
});

test('a configured secret must exist, becomes live on push and rotation unlocks explicit retries',async t=>{
  let calls=0;
  const {post,get,wait,keyFile} = await setup(t,async(_,out)=>{
    if (++calls===1) throw Error('auth');
    writeFileSync(out,'result');
  },true);
  assert.equal((await get()).status,503);
  assert.deepEqual(await (await post({page:1})).json(),{status:'disabled'});
  writeFileSync(keyFile,'');
  assert.equal((await post({page:1})).status,503);
  writeFileSync(keyFile,'fixture');
  await wait({});
  assert.equal(calls,0);
  await post({page:1});
  await wait({failed:[1]});
  assert.equal((await post({page:1,retry:true})).status,503);
  writeFileSync(keyFile,'rotated-fixture');
  await wait({failed:[1]});
  assert.equal(calls,1);
  await post({page:1,retry:true});
  await wait({ready:[1]});
  rmSync(keyFile);
  assert.equal((await post({page:2})).status,503);
  assert.equal((await get()).status,503);
  assert.equal(await (await get('/book/1.jpg')).text(),'result');
  const cached = await get('?ids=book');
  assert.equal(cached.headers.get('x-panel-translation'),'disabled');
  assert.deepEqual((await cached.json()).book.ready,[1]);
  assert.equal(calls,2);
});

test('only repaired ready images advertise a valid digest and allow a versioned GET',async t=>{
  let output;
  const {post,get,wait} = await setup(t,async(_,out)=>{output=out;writeFileSync(out,'old');});
  await post({page:1});
  await wait({ready:[1]});
  writeFileSync(output+'.sha256','invalid');
  await wait({ready:[1]});
  const hash = require('node:crypto').createHash('sha256').update('fixed').digest('hex');
  writeFileSync(output,'fixed');
  writeFileSync(output+'.sha256',hash+'\n');
  assert.deepEqual((await (await get('?ids=book')).json()).book.revisions,{1:hash});
  assert.equal(await (await get('/book/1.jpg?revision='+hash)).text(),'fixed');
  assert.equal((await get('/book/1.jpg?revision=bad')).status,404);
});

test('one JPEG disappearing after a ready poll is a GET miss, not a storage outage or paid retry',async t=>{
  const outputs = [];
  const {post,get,wait} = await setup(t,async(_,out)=>{
    outputs.push(out);
    writeFileSync(out,'result');
  });
  await post({pages:[1,2],intent:'reading'});
  await wait({ready:[1,2]});
  const status = async()=>(await (await get('?ids=book')).json()).book;
  assert.deepEqual((await status()).ready,[1,2]);
  rmSync(outputs[0]);
  assert.equal((await get('/book/1.jpg')).status,404);
  assert.equal(await (await get('/book/2.jpg')).text(),'result');
  assert.deepEqual(await status(),{ready:[2],pending:[],failed:[1],failureReasons:{1:'missing'}});
  assert.equal((await post({page:1})).status,503);
  const fs = require('node:fs/promises');
  t.mock.method(fs,'lstat',async()=>{throw Object.assign(Error(),{code:'ENOENT'});});
  assert.equal((await get('/book/1.jpg')).status,503);
  fs.lstat.mock.restore();
  t.mock.method(fs,'readFile',async path=>{throw Object.assign(Error(),{path,code:'EIO'});});
  assert.equal((await get('/book/2.jpg')).status,503);
  assert.equal(outputs.length,2);
});

test('translation serves only valid geometry matching the exact JPEG, even after restart',async t=>{
  let output;
  const {post,get,wait,restart} = await setup(t,async(_,out)=>{output=out;writeFileSync(out,'result');});
  await post({page:1});
  await wait({ready:[1]});
  const marker = output+'.dialogues.json';
  const box = {x:.1,y:.3,w:.4,h:.2};
  const sha256 = require('node:crypto').createHash('sha256').update('result').digest('hex');
  const metadata = JSON.stringify({sha256,dialogues:[{...box,text:'private'}]});
  const header = 'x-panel-dialogues';
  writeFileSync(marker,metadata);
  await restart();
  for (const response of [await get('/book/1.jpg'),await post({page:1})]) {
    assert.deepEqual(JSON.parse(response.headers.get(header)),[box]);
    assert.equal(await response.text(),'result');
  }
  const rich = {...box,bubble:{x:0,y:.2,w:.7,h:.4}};
  writeFileSync(marker,JSON.stringify({sha256,dialogues:[rich]}));
  assert.deepEqual(JSON.parse((await get('/book/1.jpg')).headers.get(header)),[rich]);
  writeFileSync(marker,JSON.stringify({sha256,dialogues:Array(50).fill(rich)}));
  assert.deepEqual(JSON.parse((await get('/book/1.jpg')).headers.get(header)),Array(50).fill(box));
  for (const invalid of ['{',' '.repeat(4097),JSON.stringify({sha256,dialogues:[{...box,w:1}]})]) {
    writeFileSync(marker,invalid);
    const response = await get('/book/1.jpg');
    assert.equal(response.headers.get(header),null);
    assert.equal(await response.text(),'result');
  }
  writeFileSync(marker,metadata);
  writeFileSync(output,'repaired');
  const repaired = await get('/book/1.jpg');
  assert.equal(repaired.headers.get(header),null);
  assert.equal(await repaired.text(),'repaired');
});

test('translation is opt-in and disabled by default',async t=>{
  const {post,get} = await setup(t);
  assert.equal((await get()).status,503);
  assert.deepEqual(await (await post({page:1})).json(),{status:'disabled'});
});

test('multi-book status validates IDs and reads only requested books without queueing',async t=>{
  let calls = 0;
  const {post,get,wait,source} = await setup(t,async(_,out)=>{calls++;writeFileSync(out,'result');});
  for (const q of ['?ids=', '?ids=book,book','?ids=book,unknown','?ids=book&ids=other','?ids=..']) {
    assert.equal((await get(q)).status,400);
  }
  const blank = {ready:[],pending:[],failed:[]};
  assert.deepEqual(await (await get('?ids=other')).json(),{other:blank});
  assert.equal(calls,0);
  await post({page:1});
  await wait({ready:[1]});
  const response = await get('?ids=book%2Cother');
  assert.equal(response.headers.get('x-panel-translation'),'enabled');
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{book:{...blank,ready:[1]},other:blank});
  writeFileSync(source(1),'replaced');
  assert.deepEqual(await (await get('?ids=book')).json(),{book:blank});
  assert.equal(calls,1);
});

for (const priority of [{page:3},{pages:[3,2],priority:3,intent:'reading'}]) {
  test('reader promotes a pending page without duplicating or cancelling work '+JSON.stringify(priority),async t=>{
    const started = Promise.withResolvers(),release = Promise.withResolvers(),order=[];
    const {post,wait,source} = await setup(t,async(input,out)=>{
      order.push(input);
      if (order.length===1) { started.resolve();await release.promise; }
      writeFileSync(out,'result');
    });
    writeFileSync(source(3),'third distinct page');
    await post({pages:[1,2,3],intent:'smart'});
    await started.promise;
    try {
      await post(priority);
      await post({pages:[2,3],intent:'smart'});
      assert.deepEqual(order,[source(1)]);
    } finally { release.resolve(); }
    await wait({ready:[1,2,3]});
    assert.deepEqual(order,[source(1),source(3),source(2)]);
  });
}

test('read-only probes and invalid requests never start translation',async t=>{
  let calls=0;
  const {post,get,wait} = await setup(t,async()=>{calls++;});
  assert.equal((await get('/book/1.jpg')).status,404);
  assert.equal((await get('/book/1.jpg?ignored')).status,404);
  assert.equal((await post({page:1},{Origin:'https://other.invalid'})).status,403);
  assert.equal((await post({page:1},{'X-Panel':'0'})).status,403);
  for (const invalid of [{id:'../test',page:1},{page:0},{page:5},{pages:[]},{pages:[1,1]},
    {pages:[1]},{pages:[1],intent:'manual'},{pages:[1],intent:'smart',retry:true},
    {pages:[1],intent:'smart',priority:1},{pages:[1],intent:'reading',priority:2},
    {pages:[1,'2']},{page:1,pages:[2]},{pages:null},{page:1,retry:'yes'}]) {
    assert.equal((await post(invalid)).status,400);
  }
  assert.equal((await post({pages:[1,4],intent:'smart'})).status,404);
  await wait({});
  assert.equal(calls,0);
});

test('concurrent requests, overlapping pages and identical copies share durable results',async t=>{
  let calls=0,active=0,peak=0;
  const {post,get,wait,restart,source} = await setup(t,async(_,out)=>{
    peak=Math.max(peak,++active);
    calls++;
    await pause(20);
    writeFileSync(out,'result');
    active--;
  });
  const first = await post({pages:[1,2,3],intent:'smart'});
  assert.deepEqual(await first.json(),{pending:[1,2,3],ready:[],failed:[]});
  await Promise.all([post({page:1}),post({pages:[2,3],intent:'smart'}),post({page:1})]);
  await wait({ready:[1,2,3]});
  assert.equal(calls,2);
  assert.equal(peak,1);
  await restart();
  const ready = await get('/book/1.jpg');
  assert.equal(ready.headers.get('content-type'),'image/jpeg');
  assert.equal(ready.headers.get('cache-control'),'no-store');
  assert.equal(await ready.text(),'result');
  assert.equal(await (await post({page:1})).text(),'result');
  assert.equal(calls,2);
  writeFileSync(source(1),'replacement');
  assert.equal((await get('/book/1.jpg')).status,404);
  assert.equal((await post({page:1})).status,202);
  await wait({ready:[1,2,3]});
  assert.equal(calls,3);
});

test('a book pause survives restart, drains the current page and lets other books run',async t=>{
  const started = Promise.withResolvers(),release = Promise.withResolvers(),calls=[];
  const {post,get,restart,source,wait,ready,dir} = await setup(t,async(input,out)=>{
    calls.push(input);
    started.resolve();
    await release.promise;
    writeFileSync(out,'result');
  },false,async(input,out)=>saveGeometry(input,out,[]));
  const other = join(dir,'other');
  mkdirSync(other);
  writeFileSync(join(other,'1.jpg'),'other');
  await post({pages:[1,2],intent:'smart'});
  await started.promise;
  try {
    await post({page:2});
    const paused = {paused:true,pending:[1,2],ready:[],failed:[]};
    assert.deepEqual(await (await post({paused:true})).json(),paused);
    assert.deepEqual(await (await post({paused:true})).json(),paused);
    for (const body of [{page:2,retry:true},{pages:[3],intent:'smart'},
      {pages:[2],priority:2,intent:'reading'}]) {
      const response = await post(body);
      assert.equal(response.status,409);
      assert.deepEqual(await response.json(),{status:'paused',paused:true});
    }
    await post({id:'other',pages:[1],intent:'smart'});
  } finally {release.resolve();}
  assert.equal((await ready(2)).status,200);
  for (let i=0;i<100;i++) {
    if ((await (await get('/other')).json()).ready.length) break;
    await pause(15);
  }
  assert.equal(await (await get('/other/1.jpg')).text(),'result');
  assert.deepEqual(calls,[source(1),join(other,'1.jpg')]);
  await restart();
  const paused = {paused:true,pending:[2],ready:[1],failed:[]};
  assert.deepEqual(await (await get()).json(),paused);
  assert.deepEqual((await (await get('?ids=book,other')).json()).book,paused);
  assert.equal(await (await get('/book/1.jpg')).text(),'result');
  for (const body of [{paused:0},{paused:'false'},{paused:false,page:3},{paused:false,retry:true}]) {
    assert.equal((await post(body)).status,400);
  }
  assert.deepEqual(await (await get()).json(),paused);
  assert.deepEqual(await (await post({paused:false})).json(),{pending:[2],ready:[1],failed:[]});
  await wait({ready:[1,2]});
  assert.deepEqual(calls,[source(1),join(other,'1.jpg'),source(2)]);
});

test('restart resumes queued work but never repeats an interrupted charge',async t=>{
  const started = Promise.withResolvers();
  let calls = 0;
  const {post,wait,restart} = await setup(t,async(_,out,signal)=>{
    if (++calls===1) {
      started.resolve();
      await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('mock secret'))));
    } else writeFileSync(out,'ready');
  });
  await post({pages:[1,2],intent:'smart'});
  await started.promise;
  await restart();
  await wait({ready:[2],failed:[1]});
  assert.deepEqual(await (await post({page:1})).json(),{status:'failed',error:'interrupted'});
  assert.equal(calls,2);
  await post({page:1,retry:true});
  await wait({ready:[1,2]});
  assert.equal(calls,3);
});

test('download reports allowlist provider failures, keep old page errors and never replay a charge',async t=>{
  for (const reason of ['network','rate_limit','temporary','bad_response','unavailable','private diagnostic']) {
    let calls = 0, cooldown;
    const book = await setup(t,async()=>{calls++;throw Error(reason);},false,undefined,
      (resume,ms)=>{cooldown=ms;return resume;});
    await book.post({page:1});
    await book.wait({failed:[1]});
    const safe = reason==='private diagnostic' ? 'processing' : reason;
    const expected = {ready:[],pending:[],failed:[1],failureReasons:{1:safe}};
    const status = async()=>(await (await book.get('?ids=book')).json()).book;
    assert.deepEqual(await status(),expected);
    assert.equal(cooldown,safe==='processing' ? undefined : 30000);
    await book.restart();
    assert.deepEqual(await status(),expected);
    assert.deepEqual(await (await book.post({page:1})).json(),
      {status:'failed',error:safe==='processing' ? 'processing' : 'unavailable'});
    assert.equal(calls,1);
  }
});

test('a reviewed release during retry shadows failures without unlocking other copies of the original',async t=>{
  const timer = Promise.withResolvers(), published = Promise.withResolvers();
  let calls = 0;
  const book = await setup(t,async()=>{calls++;throw Error('network');},false,undefined,
    resume=>{timer.resolve(resume);return resume;});
  const {source,get,post,wait} = book;
  for (const n of [1,3]) writeFileSync(source(n),picture(1));
  await post({page:1});
  await wait({failed:[1]});
  const resume = await timer.promise;
  await post({page:1,retry:true});
  const fs = require('node:fs/promises');
  const read = fs.readFile;
  t.mock.method(fs,'readFile',async(path,...args)=>{
    const data = await read(path,...args);
    if (path===source(1)) published.resolve(publish(book,1,picture(11)));
    return data;
  });
  resume();
  const {revision} = await published.promise;
  await post({page:3});
  await wait({ready:[1],failed:[3],revisions:{1:revision}});
  const report = (await (await get('?ids=book')).json()).book;
  assert.deepEqual(report.failureReasons,{3:'network'});
  const image = await post({page:1,retry:true});
  assert.equal(sha(Buffer.from(await image.arrayBuffer())),revision);
  assert.equal(calls,1);
});

test('an explicit retry consumes its permission before starting and never repeats after restart',async t=>{
  const started = Promise.withResolvers();
  let calls = 0;
  const {post,wait,restart} = await setup(t,async(_,out,signal)=>{
    if (++calls===1) throw Error('processing');
    started.resolve();
    await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('interrupted'))));
  });
  await post({page:1});
  await wait({failed:[1]});
  await post({page:1,retry:true});
  await started.promise;
  await restart();
  await wait({failed:[1]});
  assert.deepEqual(await (await post({page:1})).json(),{status:'failed',error:'interrupted'});
  assert.equal(calls,2);
});

test('provider outage pauses only translations and never replays a claimed page',async t=>{
  const timer = Promise.withResolvers(),calls=[];
  const {post,get,wait,ready,restart,source} = await setup(t,async(input,out)=>{
    calls.push(input);
    if (calls.length===1) throw Error('unavailable');
    writeFileSync(out,'result');
  },false,async(input,out)=>saveGeometry(input,out,[]),(resume,ms)=>{
    timer.resolve({resume,ms});
    return resume;
  });
  await post({pages:[1,2,3],intent:'smart'});
  const {resume,ms} = await timer.promise;
  assert.equal(ms,30000);
  await post({pages:[1,2,3],priority:2,intent:'reading'});
  assert.equal((await ready(2)).status,200);
  assert.deepEqual(await (await get()).json(),{ready:[],failed:[1],pending:[2,3]});
  assert.deepEqual(calls,[source(1)]);
  resume();
  // Page 3 has the same source hash as page 1. Its paid call is still guarded.
  await wait({ready:[2],failed:[1,3]});
  await restart();
  assert.deepEqual(await (await post({page:1})).json(),{status:'failed',error:'unavailable'});
  assert.deepEqual(calls,[source(1),source(2)]);
  await post({page:1,retry:true});
  await wait({ready:[1,2],failed:[3]});
  assert.deepEqual(calls,[source(1),source(2),source(1)]);
});

test('consecutive outages use capped backoff and success resets the delay',async t=>{
  let timer=Promise.withResolvers(),calls=0;
  const {post,source,wait} = await setup(t,async(_,out)=>{
    if (++calls===7) writeFileSync(out,'result');
    else throw Error('unavailable');
  },false,undefined,(resume,ms)=>{
    timer.resolve({resume,ms});
    return resume;
  });
  for (const seconds of [30,60,120,240,300,300,30]) {
    writeFileSync(source(1),'distinct page '+calls);
    if (calls===6) await post({pages:[2,1],intent:'smart'});
    else await post({page:1});
    const {resume,ms} = await timer.promise;
    assert.equal(ms,seconds*1000);
    timer=Promise.withResolvers();
    resume();
  }
  await wait({ready:[2],failed:[1]});
  assert.equal(calls,8);
});

for (const error of ['quota','auth']) {
  test(error+' stops pending work and blocks new charges until restart',async t=>{
    let calls=0;
    const {post,wait,restart} = await setup(t,async(_,out)=>{
      if (++calls===1) throw Error(error);
      writeFileSync(out,'ready');
    });
    await post({pages:[1,2],intent:'smart'});
    await wait({failed:[1,2]});
    assert.equal((await post({page:3})).status,503);
    assert.equal(calls,1);
    await restart();
    assert.deepEqual(await (await post({page:1})).json(),{status:'failed',error});
    assert.equal(calls,1);
    await post({pages:[1,2],intent:'reading',retry:true});
    await wait({ready:[1,2]});
    assert.equal(calls,3);
  });
}
