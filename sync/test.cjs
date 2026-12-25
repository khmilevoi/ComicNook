const test = require('node:test');
const assert = require('node:assert/strict');
const server = require('./server.cjs');
const {create} = require('./client.js');

test('only exact LAN Host and Origin pairs may sync, regardless of forwarding headers',async t=>{
  const s = server(':memory:',null);
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  t.after(()=>s.close());
  function status(host,origin) {
    return new Promise((resolve,reject)=>{
      const req = require('node:http').request({
        host:'127.0.0.1',port:s.address().port,path:'/api/progress',method:'POST',
        headers:{Host:host,...(origin === undefined ? {} : {Origin:origin}),
          'X-Panel':'1','Content-Type':'application/json','X-Forwarded-Proto':'https',
          'X-Forwarded-Host':'panel.lan.example.com'}
      },res=>{res.resume();resolve(res.statusCode);});
      req.on('error',reject);
      req.end('{"changes":[]}');
    });
  }
  const secure = 'panel.lan.example.com';
  for (const host of ['192.168.50.10:8731','panelhost.local:8731','panelhost:8731',secure]) {
    const tls = host === secure;
    assert.equal(await status(host,(tls?'https://':'http://')+host),200);
    assert.equal(await status(host,(tls?'http://':'https://')+host),403);
    assert.equal(await status(host,'null'),403);
    assert.equal(await status(host,''),403);
  }
  for (const host of ['invalid.local:8731',secure+'.other',secure+':443','panelhost','localhost:8787']) {
    assert.equal(await status(host),403);
    assert.equal(await status(host,'https://'+host),403);
  }
  assert.equal(await status(secure,'http://192.168.50.10:8731'),403);
  assert.equal(await status('panelhost:8731','https://'+secure),403);
});

test('two devices, offline restart, stale writes and intentional reset',async t=>{
  const s = server(':memory:',null);
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  t.after(()=>s.close());
  const url = 'http://127.0.0.1:'+s.address().port;
  const send = (path,options)=>fetch(url+path,options);
  const a = {id:'book',page:12,pages:50,opened:100,read:false,fav:true};
  const b = {...a,page:4,opened:90,fav:false};
  const mem = new Map();
  function device(book,request=send){
    return create([book],()=>{},{
      getItem:()=>mem.get(book), setItem:(k,v)=>mem.set(book,v)
    },request);
  }
  const A=device(a), B=device(b);
  await A(); await B();
  assert.deepEqual(b,a);
  b.page=18;
  await assert.rejects(device(b,async()=>{throw Error('offline')})());
  a.page=28; a.fav=false;
  await A(); await device(b)();
  assert.deepEqual(b,a);
  b.page=1;
  await device(b)(); await A();
  assert.equal(a.page,1);
  a.page=7;
  await device(a,async(...args)=>{a.page=9;return send(...args)})();
  assert.equal(a.page,9);
  await device(a)(); await device(b)();
  assert.equal(b.page,9);
  assert.equal((await send('/api/progress',{method:'POST'})).status,403);
  assert.equal((await send('/api/progress',{method:'POST',headers:{'X-Panel':'1','Content-Type':'application/json'},body:JSON.stringify({changes:[['book','page',0,1]]})})).status,400);
});

const {mkdtempSync,writeFileSync,renameSync,unlinkSync,rmdirSync,existsSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');

async function serve(path,catalog,run) {
  const s = server(path,catalog);
  await new Promise((resolve,reject) => s.once('error',reject).listen(0,'127.0.0.1',resolve));
  const url = 'http://127.0.0.1:'+s.address().port+'/api/progress';
  const post = async (changes = [],status = 200,headers = {}) => {
    const res = await fetch(url,{
      method:'POST',headers:{'X-Panel':'1','Content-Type':'application/json',...headers},
      body:JSON.stringify({changes})
    });
    assert.equal(res.status,status);
    if (status !== 200) return;
    assert.equal(res.headers.get('cache-control'),'no-store');
    return Object.fromEntries(await res.json());
  };
  try { await run(post,(path,options)=>fetch(new URL(path,url),options)); }
  finally { await new Promise(resolve => s.close(resolve)); }
}

function temporaryLibrary(t) {
  const dir = mkdtempSync(join(tmpdir(),'panel-sync-test-'));
  const catalog = join(dir,'index.json');
  const db = join(dir,'test.sqlite');
  const next = join(dir,'next.json');
  t.after(() => {
    for (const path of [db,db+'-journal',catalog,next]) if (existsSync(path)) unlinkSync(path);
    rmdirSync(dir);
  });
  const publish = rows => {
    writeFileSync(next,typeof rows === 'string' ? rows : JSON.stringify(rows));
    renameSync(next,catalog);
  };
  return {db,catalog,publish};
}

test('reopen SQLite after shutdown, keep field revisions and allow an intentional rewind',async t=>{
  const {db,catalog,publish} = temporaryLibrary(t);
  publish([{id:'book',title:'Book',pages:50}]);
  await serve(db,catalog,async post=>{
    await post([['book','page',29,0],['book','fav',true,0]]);
  });
  await serve(db,catalog,async post=>{
    assert.deepEqual((await post()).book,{page:[29,1],fav:[true,1]});
    const result = await post([['book','page',1,1],['book','fav',false,1]]);
    assert.deepEqual(result.book,{page:[1,2],fav:[false,2]});
  });
});

test('two clients race on page, flags merge independently and retries are idempotent',async()=>{
  await serve(':memory:',null,async post=>{
    await post([['book','page',12,0],['book','read',true,0]]);
    await Promise.all([
      post([['book','page',17,1],['book','fav',true,0]]),
      post([['book','page',31,1],['book','read',false,1]])
    ]);
    const {book} = await post();
    assert.equal(book.page[0],31);
    assert.deepEqual(book.fav,[true,1]);
    assert.deepEqual(book.read,[false,2]);
    assert.deepEqual((await post([['book','page',17,1],['book','fav',false,0]])).book,book);
    const reset = [['book','page',1,book.page[1]],['book','fav',false,1]];
    const revised = (await post(reset)).book;
    assert.deepEqual(revised.page,[1,book.page[1]+1]);
    assert.deepEqual(revised.fav,[false,2]);
    assert.deepEqual((await post(reset)).book,revised);
  });
});

test('conflicting page revisions keep the most recently viewed page in either delivery order',async()=>{
  await serve(':memory:',null,async post=>{
    for (const id of ['forward','reverse']) {
      await post([[id,'page',10,0],[id,'opened',100,0]]);
      const older = [[id,'page',32,1],[id,'opened',200,1]];
      const newer = [[id,'opened',300,1],[id,'page',25,1]];
      const [first,second] = id === 'forward' ? [older,newer] : [newer,older];
      await post(first);
      await post(second);
      const saved = (await post())[id];
      assert.equal(saved.page[0],25);
      assert.equal(saved.opened[0],300);
    }
  });
});

test('conflicting pages fall back to the higher page when timestamps tie or are missing',async()=>{
  await serve(':memory:',null,async post=>{
    await post([['book','page',20,0],['book','opened',100,0]]);
    for (const opened of [[['book','opened',100,0]],[]]) {
      assert.equal((await post([['book','page',10,0],...opened])).book.page[0],20);
    }
    assert.equal((await post([['book','page',30,0],['book','opened',100,0]])).book.page[0],30);
  });
});

test('a fast clock is capped at receipt and an older clock cannot reorder opened',async()=>{
  await serve(':memory:',null,async post=>{
    const start = Date.now();
    const first = await post([['book','opened',Number.MAX_SAFE_INTEGER,0]]);
    const [opened,rev] = first.book.opened;
    assert.ok(opened >= start && opened <= Date.now());
    assert.equal(rev,1);
    const slow = await post([['book','opened',1,rev],['book','page',3,0]]);
    assert.deepEqual(slow.book,{opened:[opened,1],page:[3,1]});
  });
});

test('catalog updates are atomic, invalid batches and broken files never mutate progress',async t=>{
  const {catalog,publish} = temporaryLibrary(t);
  const a = {id:'book',title:'First',pages:7};
  const b = {id:'second',title:'Second',pages:12};
  await serve(':memory:',catalog,async post=>{
    await post([],503);
    publish([a]);
    await post([['book','page',7,0]]);
    await post([['book','fav',true,0],['book','page',8,1]],400);
    await post([['second','page',11,0]],400);
    for (const broken of ['{',[],[a,a],[{...a,pages:0}],[{...a,id:'../bad'}],[{...a,title:null}]]) {
      publish(broken);
      await post([['book','page',2,1]],503);
    }
    publish([a,b]);
    assert.deepEqual(await post([['second','page',12,0]]),{
      book:{page:[7,1]},second:{page:[12,1]}
    });
    publish([b]);
    assert.deepEqual(await post(),{second:{page:[12,1]}});
    publish([a,b]);
    assert.deepEqual((await post()).book.page,[7,1]);
    publish([{...a,pages:4},b]);
    assert.equal((await post()).book,undefined);
    assert.deepEqual((await post([['book','page',4,0]])).book.page,[4,2]);
  });
});

test('reject invalid fields, duplicate writes, malformed IDs and wrong headers',async()=>{
  await serve(':memory:',null,async post=>{
    for (const row of [['../book','page',1,0],['book','read',1,0],['book','page',1.5,0],
        ['book','opened',-1,0],['book','page',1,-1],['book','x',true,0]]) {
      await post([row],400);
    }
    await post([['book','page',1,0],['book','page',2,1]],400);
    await post([],403,{Origin:'https://other.invalid'});
    await post([],403,{'Content-Type':'text/plain'});
    await post(['я'.repeat(524288)],413);
    assert.deepEqual(await post(),{});
  });
});

function memoryStorage() {
  const values = new Map();
  return {getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
}

const freshBook = () => ({id:'book',pages:80,page:1,opened:0,read:false,fav:false});

test('a later visit to the same page survives a remote advance, including page one',async()=>{
  await serve(':memory:',null,async (post,send)=>{
    const book = {...freshBook(),opened:100};
    const flush = create([book],()=>{},memoryStorage(),send);
    await post([['book','page',20,0],['book','opened',80,0]]);
    await flush();
    assert.equal(book.page,1);
    assert.deepEqual((await post()).book.page,[1,2]);
    book.page = 12;
    book.opened = 110;
    await flush();
    await post([['book','page',34,3],['book','opened',120,3]]);
    book.opened = 130;
    await flush();
    assert.equal(book.page,12);
    assert.deepEqual((await post()).book.page,[12,5]);
  });
});

test('passive sync and flag edits never republish a stale position',async()=>{
  await serve(':memory:',null,async (post,send)=>{
    const book = freshBook();
    const requests = [];
    const flush = create([book],()=>{},memoryStorage(),(path,options)=>{
      requests.push(JSON.parse(options.body).changes);
      return send(path,options);
    });
    await post([['book','page',30,0],['book','opened',80,0]]);
    await flush();
    await flush();
    await post([['book','page',12,1],['book','opened',90,1]]);
    book.fav = true;
    await flush();
    assert.deepEqual(requests,[[],[],[['book','fav',true,0]]]);
    assert.equal(book.page,12);
    assert.equal(book.opened,90);
  });
});

test('a queued local edit while a response is pending uses the acknowledged revision',async()=>{
  await serve(':memory:',null,async (post,send)=>{
    const book = {...freshBook(),page:37};
    const requests = [];
    const arrived = Promise.withResolvers();
    const release = Promise.withResolvers();
    const flush = create([book],()=>{},memoryStorage(),async (path,options)=>{
      requests.push(JSON.parse(options.body).changes);
      const response = await send(path,options);
      if (requests.length === 1) {
        arrived.resolve();
        await release.promise;
      }
      return response;
    });
    const first = flush();
    await Promise.race([arrived.promise,first]);
    book.page = 3;
    book.fav = true;
    const queued = flush();
    release.resolve();
    await Promise.all([first,queued]);
    assert.deepEqual(requests,[
      [['book','page',37,0]],
      [['book','page',3,1],['book','fav',true,0]]
    ]);
    assert.deepEqual((await post()).book,{page:[3,2],fav:[true,1]});
    assert.equal(book.page,3);
  });
});

test('an empty replacement database is reseeded once from surviving local progress',async()=>{
  const book = {...freshBook(),page:40,opened:510,read:true,fav:true};
  const storage = memoryStorage();
  let request;
  const flush = create([book],()=>{},storage,(...args)=>request(...args));
  await serve(':memory:',null,async (post,send)=>{
    request = send;
    await flush();
    assert.equal((await post()).book.page[0],40);
  });
  await serve(':memory:',null,async (post,send)=>{
    let calls = 0;
    request = (...args) => { calls++; return send(...args); };
    assert.deepEqual(await post(),{});
    await flush();
    assert.equal(calls,2);
    assert.deepEqual((await post()).book,{page:[40,1],opened:[510,1],read:[true,1],fav:[true,1]});
    await flush();
    assert.equal(calls,3);
  });
});

test('clearing just the library leaves revisions but must not publish default values',async()=>{
  await serve(':memory:',null,async (post,send)=>{
    const storage = memoryStorage();
    const saved = {...freshBook(),page:35,opened:99,read:true,fav:true};
    await create([saved],()=>{},storage,send)();
    const previous = await post();
    const restored = freshBook();
    let saves = 0;
    await create([restored],()=>{saves++;},storage,(path,options)=>{
      assert.deepEqual(JSON.parse(options.body).changes,[]);
      return send(path,options);
    },{})();
    assert.equal(saves,1);
    assert.deepEqual(restored,saved);
    assert.deepEqual(await post(),previous);
  });
});
