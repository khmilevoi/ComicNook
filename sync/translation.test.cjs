const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync,mkdirSync,writeFileSync,rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {setTimeout:pause} = require('node:timers/promises');
const server = require('./server.cjs');

async function setup(t,run,withKeyFile=false) {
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
    api = server(':memory:',catalog,{dir:run?join(dir,'cache'):null,run,keyFile});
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
  return {get,post,restart,wait,source,keyFile};
}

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
