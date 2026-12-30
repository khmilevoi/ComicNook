const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync,mkdirSync,writeFileSync,rmSync,symlinkSync,renameSync,lstatSync,statSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {DatabaseSync} = require('node:sqlite');
const {createHash} = require('node:crypto');
const {EventEmitter,getEventListeners} = require('node:events');
const server = require('../../sync/server.cjs');
const createJev = require('../../sync/jev.cjs');
const {apply} = require('../../sync/jev-layout.cjs');

const full = {x:0,y:0,w:1,h:1};
const split = [{...full,w:.5},{...full,x:.5,w:.5}];
const jpg = Buffer.from([255,216,1,2,3]);
const digest = page=>createHash('sha256').update(jpg).update(Buffer.from([page])).digest('hex');
const layout = (page,panels)=>({panels,version:'jev-1.16.0:layout-3',sha256:digest(page)});
const background = {'X-Panel-Background':'1'};
function example() {
  return {jpeg:jpg,overlay:jpg,raw:[full],choices:{A:[[0,0,1000,1000]],B:[[0,0,500,1000],[500,0,1000,1000]]},
    alternates:{B:{raw:split,overlay:jpg,proposals:[]}},
    base:'A',proposals:[{name:'A',kind:'split',axis:'x',jpeg:jpg,remove:[0],insert:split}]};
}
function answer(input,label,confidence=.95,tokens=123) {
  const answers={};
  for (const [name,{type,criteria}] of Object.entries(input.questions)) {
    if (type==='noul') {
      const suitable=name==='usable' || name.startsWith('fit');
      answers[name]={type,noul:name==='multiple' ? .5 : suitable ? .99 : .01};
      continue;
    }
    assert.equal(type,'choice');
    const choice=name==='count' ? 'two' : label || (name==='layout'?'A':'yes');
    const probabilities=Object.fromEntries(Object.keys(criteria).map(k=>[k,k===choice ? 1:0]));
    answers[name]={type,choice,confidence:name==='count' ? .4 : confidence,probabilities};
  }
  return Response.json({model:input.model,usage:{input_tokens:tokens},answers});
}

// Если проверка протокола отклонила запрос раньше нужного этапа,
// тест должен завершиться с ошибкой, а не ждать вызова имитации.
function reached(stage,request) {
  return Promise.race([stage.promise,request.then(()=>assert.fail('Jev request finished too soon'))]);
}

async function setup(t,config={}) {
  const dir=mkdtempSync(join(tmpdir(),'panel-jev-'));
  const catalog=join(dir,'index.json'),db=join(dir,'progress.sqlite'),keyFile=join(dir,'test-key');
  const book=join(dir,'book');
  mkdirSync(book);
  const pages=config.pages ?? 3;
  for (let p=1;p<=pages+1;p++) writeFileSync(join(book,p+'.jpg'),Buffer.concat([jpg,Buffer.from([p])]));
  writeFileSync(catalog,JSON.stringify([{id:'book',title:'Test',pages}]));
  writeFileSync(keyFile,'synthetic-only');
  const calls=[];
  const opts={keyFile,geometry:{prepare:example,apply},...config,
    request:async(url,options)=>{
      assert.equal(url,'https://api.typesafe.ai/v1/systemone');
      assert.equal(options.redirect,'error');
      assert.equal(options.headers.Authorization,'Bearer synthetic-only');
      assert.equal(options.headers['TypeSafe-Danger-Zone-Images'],'true');
      assert.doesNotMatch(options.body,/synthetic-only|book|\.jpg/);
      const data=JSON.parse(options.body);
      calls.push(data);
      return config.reply ? config.reply(data,calls.length) : answer(data);
    }};
  let s;
  async function restart() {
    if (s) await new Promise(resolve=>s.close(resolve));
    s=server(db,catalog,{dir:''},opts);
    await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  }
  t.after(async()=>{
    await new Promise(resolve=>s.close(resolve));
    connection.close();
    rmSync(dir,{recursive:true,force:true});
  });
  await restart();
  function post(body={id:'book',page:1},headers={}) {
    return fetch('http://127.0.0.1:'+s.address().port+'/api/jev/panels',{
      method:'POST',headers:{'X-Panel':'1','Content-Type':'application/json',...headers},
      body:JSON.stringify(body)
    });
  }
  function usage() {
    const conn=new DatabaseSync(db,{readOnly:true});
    try {return conn.prepare('SELECT tokens FROM jev_usage ORDER BY month').all().map(row=>row.tokens);}
    finally {conn.close();}
  }
  const connection=new DatabaseSync(db);
  const jev=createJev(connection,catalog,()=>new Map([['book',pages]]),opts);
  const detailed=(page=1,sha256=digest(page))=>jev.detailed({id:'book',page,sha256});
  function cache(page,version,choice,panels) {
    connection.prepare('INSERT INTO jev_cache(hash,choice,panels) VALUES (?,?,?)')
      .run('jev-1.16.0:layout-'+version+':'+digest(page),choice,panels ? JSON.stringify(panels) : null);
  }
  return {post,restart,usage,calls,dir,book,catalog,keyFile,detailed,cache,jev};
}

test('Jev v3 ignores final layouts from both older protocols and reuses only the new result',async t=>{
  let prepared=0;
  const {post,restart,usage,calls,cache}=await setup(t,{geometry:{apply,prepare(){
    prepared++;
    return {...example(),compatibleWithLayout1:true};
  }}});
  cache(1,1,'A',[full]);
  cache(2,2,'A',[full]);
  assert.deepEqual(await (await post(undefined,background)).json(),layout(1,split));
  await restart();
  assert.deepEqual(await (await post()).json(),layout(1,split));
  assert.equal(prepared,1);
  assert.deepEqual(usage(),[246]);
  assert.equal(calls.length,2);
  assert.deepEqual(await (await post({id:'book',page:2})).json(),layout(2,split));
  assert.deepEqual(usage(),[492]);
  assert.equal(calls.length,4);
});

test('incomplete v1 and v2 decisions never skip the new overview, regardless of detector flags',async t=>{
  const flags=[false,undefined,true];
  const {post,calls,cache}=await setup(t,{geometry:{apply,prepare(){
    return {...example(),compatibleWithLayout1:flags.shift()};
  }}});
  for (const page of [1,2,3]) {
    if (page!==2) cache(page,1,'B',null);
    if (page!==1) cache(page,2,'B',null);
    assert.deepEqual(await (await post({id:'book',page})).json(),layout(page,split));
  }
  assert.equal(calls.length,6);
});

test('a concurrent detailed result takes precedence over obsolete v1 and v2 layouts',async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const {post,detailed,calls,cache}=await setup(t,{geometry:{apply,async prepare(bytes,signal,manual){
    if (!manual) {
      started.resolve();
      await release.promise;
    }
    return {...example(),compatibleWithLayout1:true};
  }}});
  cache(1,1,'A',[full]);
  cache(1,2,'A',[full]);
  const pending=post();
  try {
    await reached(started,pending);
    assert.deepEqual((await detailed()).panels,split);
  } finally { release.resolve(); }
  assert.deepEqual(await (await pending).json(),layout(1,split));
  assert.equal(calls.length,2);
});

test('Jev accepts only existing physical catalog pages on the same origin',async t=>{
  const {post,calls,book,catalog,dir}=await setup(t);
  for (const body of [null,{id:'../secret',page:1},{id:'book',page:0},{id:'book',page:1.5},
    {id:'book',page:1,url:'https://example.org'},{id:'book',page:1,bytes:'abc'}]) {
    assert.equal((await post(body)).status,400);
  }
  assert.equal((await post(undefined,{Origin:'https://example.org'})).status,403);
  assert.equal((await post(undefined,{'X-Panel':'0'})).status,403);
  assert.equal((await post({a:'x'.repeat(1024)})).status,413);
  assert.equal((await post({id:'book',page:4})).status,404);
  assert.equal((await post({id:'other',page:1})).status,404);
  renameSync(join(book,'2.jpg'),join(book,'deleted.jpg'));
  const missing=await post({id:'book',page:2},background);
  assert.equal(missing.status,404);
  assert.equal(missing.headers.get('X-Panel-Missing'),'1');
  renameSync(book,join(dir,'elsewhere'));
  try {
    symlinkSync(join(dir,'elsewhere'),book,'junction');
  } catch (error) {
    if (process.platform!=='win32' || error.code!=='EPERM') throw error;
    // В изолированной Windows нельзя создавать junction. Проверяем на
    // реальном каталоге-ссылке pnpm, не меняя содержимое зависимостей.
    const dependency='typescript';
    const root=require.resolve.paths(dependency).find(path=>
      lstatSync(join(path,dependency),{throwIfNoEntry:false})?.isSymbolicLink());
    assert.ok(root && statSync(join(root,dependency)).isDirectory());
    await assert.rejects(createJev.source(root,dependency,1), /Jev unavailable/);
    // Тот же запрет на не-каталог проверяем и через HTTP.
    writeFileSync(book,'not a directory');
  }
  assert.equal((await post()).status,503);
  writeFileSync(catalog,'bad');
  assert.equal((await post()).status,503);
  assert.equal(calls.length,0);
});

test('Jev coalesces work, stores normalized panels by image hash and checks fresh catalog and key',async t=>{
  let prepared=0;
  const {post,calls,book,catalog,restart,usage,keyFile}=await setup(t,{geometry:{apply,async prepare(){
    prepared++;
    await new Promise(resolve=>setTimeout(resolve,30));
    return example();
  }}});
  const pages=await Promise.all([post(),post()]);
  for (const response of pages) assert.deepEqual(await response.json(),layout(1,split));
  assert.equal(prepared,1);
  assert.equal(calls.length,2);
  const {questions}=calls[0];
  assert.deepEqual(Object.keys(questions).sort(),
    ['count','extra','fitB','inset','layout','missing','multiple','tilted','usable']);
  for (const name of ['extra','fitB','inset','missing','multiple','tilted','usable'])
    assert.equal(questions[name].type,'noul');
  assert.equal(questions.layout.type,'choice');
  assert.equal(questions.count.type,'choice');
  assert.deepEqual(Object.keys(questions.count.criteria).sort(),
    ['five','four','many','one','six','three','two']);
  const ref=calls[1].questions.A.instructions.crop;
  assert.equal(calls[1].assets[ref].data_base64,jpg.toString('base64'));
  await restart();
  assert.equal((await post()).status,200);
  assert.equal(calls.length,2);
  writeFileSync(join(book,'1.jpg'),jpg);
  assert.equal((await post()).status,200);
  assert.equal(calls.length,4);
  assert.deepEqual(usage(),[492]);
  writeFileSync(keyFile,'');
  assert.equal((await post()).status,503);
  writeFileSync(keyFile,'synthetic-only');
  writeFileSync(catalog,JSON.stringify([{id:'other',title:'Changed',pages:1}]));
  assert.equal((await post()).status,404);
  assert.equal(calls.length,4);
});

test('Jev skips forced choices and irrelevant crop calls and respects native confidence',async t=>{
  let n=0;
  const {post,calls}=await setup(t,{geometry:{apply,prepare(){
    const page=example();
    if (++n<=2) {
      delete page.choices.B;
      delete page.alternates.B;
    }
    if (n===1) page.proposals=[];
    return page;
  }},reply:data=>answer(data,data.questions.layout?'B':'yes',.79)});
  for (const page of [1,2,3]) {
    const response=await post({id:'book',page});
    assert.deepEqual(await response.json(),layout(page,[full]));
    assert.equal(calls.length,2*(page-1));
  }
  assert.ok(calls[0].questions.multiple && !calls[0].questions.layout);
  assert.ok(calls[2].questions.layout);
});

test('Jev reserves before each call, persists UTC limits and resumes only the missing stage',async t=>{
  let now=Date.parse('2026-03-31T23:59:00Z');
  const {post,calls,usage,restart}=await setup(t,{monthlyUSD:'0.002753',now:()=>now});
  const limited=await post(undefined,background);
  assert.equal(limited.status,503);
  assert.equal(limited.headers.get('Retry-After'),'60');
  assert.equal(calls.length,1);
  assert.deepEqual(usage(),[123]);
  await restart();
  assert.equal((await post()).status,503);
  assert.equal(calls.length,1);
  now+=60000;
  assert.deepEqual(await (await post()).json(),layout(1,split));
  assert.equal(calls.length,2);
  assert.deepEqual(usage(),[123,123]);
});

test('Jev retains uncertain charges, redacts errors, backs off and rejects invalid model data',async t=>{
  let time=0;
  const {post,calls,usage}=await setup(t,{now:()=>time,reply:(data,n)=>{
    if (n===1) throw Error('private');
    if (n===2) return answer(data,'Z');
    if (n===3) return answer(data,'A',.95,65537);
    return new Response('private',{status:429});
  }});
  for (let n=1;n<=4;n++) {
    const response=await post();
    assert.equal(response.status,503);
    assert.equal(await response.text(),'');
    const cooled=await post();
    assert.equal(cooled.status,429);
    assert.equal(cooled.headers.get('Retry-After'),'60');
    assert.equal(calls.length,n);
    assert.deepEqual(usage(),[65536*n]);
    time+=60001;
  }
});

test('Jev disabled without configured key',async t=>{
  const {post,calls,detailed}=await setup(t,{keyFile:''});
  const response=await post();
  assert.equal(response.status,503);
  assert.equal(response.headers.get('Retry-After'),'3600');
  const local=await detailed();
  assert.equal(local.mode,'local');
  assert.deepEqual(local.panels,[full]);
  assert.equal(local.before,null);
  assert.equal(calls.length,0);
});

test('detailed review bypasses cache, checks the selected geometry and records no images',async t=>{
  const modes=[];
  const {post,calls,detailed,usage}=await setup(t,{
    geometry:{apply,prepare(bytes,signal,deep){
      modes.push(deep);
      const page=example();
      if (deep) page.alternates={B:{raw:split,overlay:jpg,proposals:[
        {name:'A',kind:'merge',axis:'x',jpeg:jpg,remove:[0,1],insert:[full]}
      ]}};
      return page;
    }},
    reply:(input,n)=>answer(input,n===3 ? 'B' : n===4 ? 'no' : undefined)
  });
  assert.deepEqual(await (await post()).json(),layout(1,split));
  await assert.rejects(detailed(1,digest(2)));
  await assert.rejects(detailed(4));
  const detail=await detailed();
  assert.deepEqual(modes,[false,true]);
  assert.deepEqual(detail.before,split);
  assert.deepEqual(detail.panels,[full]);
  assert.equal(detail.mode,'jev');
  assert.equal(detail.choice,'B');
  assert.equal(detail.boundaries[0].answer.choice,'no');
  assert.doesNotMatch(JSON.stringify(detail),/jpeg|base64|synthetic-only|Buffer/);
  assert.deepEqual(await (await post()).json(),layout(1,[full]));
  assert.deepEqual(usage(),[492]);
  assert.equal(calls.length,4);
});

test('a late ordinary response cannot replace a completed manual review',async t=>{
  const block=Promise.withResolvers(),started=Promise.withResolvers();
  const {post,detailed,calls}=await setup(t,{async reply(input,n){
    if (n===1) {
      started.resolve();
      await block.promise;
    }
    return answer(input,input.questions.layout ? 'A' : n===3 ? 'no' : 'yes');
  }});
  const pending=post();
  try {
    await reached(started,pending);
    assert.deepEqual((await detailed()).panels,[full]);
  } finally { block.resolve(); }
  assert.deepEqual(await (await pending).json(),layout(1,[full]));
  assert.deepEqual(await (await post()).json(),layout(1,[full]));
  assert.equal(calls.length,3);
});

test('one manual review can run beside a download and reader',async t=>{
  const block=Promise.withResolvers(),started=Promise.withResolvers(),both=Promise.withResolvers();
  const {jev,detailed,calls}=await setup(t,{async reply(input,n){
    if (n===1) started.resolve();
    if (n===2) both.resolve();
    if (n<3) await block.promise;
    return answer(input,'B');
  }});
  const ordinary=page=>jev({
    once(){},writeHead(status){ assert.equal(status,200); return this; },end(){}
  },{id:'book',page},page===1 ? {'x-panel-background':'1'} : {});
  const download=ordinary(1);
  let reader;
  try {
    await reached(started,download);
    reader=ordinary(2);
    await reached(both,reader);
    assert.deepEqual((await detailed(3)).panels,split);
  } finally { block.resolve(); }
  await Promise.all([download,reader]);
  assert.equal(calls.length,3);
});

test('a failed manual crop pass preserves the previous result and charges only reserved calls',async t=>{
  const {post,detailed,calls,usage}=await setup(t,{reply:(input,n)=>{
    if (n===4) throw Error('private');
    return answer(input);
  }});
  assert.deepEqual(await (await post()).json(),layout(1,split));
  await assert.rejects(detailed());
  assert.deepEqual(await (await post()).json(),layout(1,split));
  assert.equal(calls.length,4);
  assert.deepEqual(usage(),[3*123+65536]);
});

test('downloaded JPEG must match before charging or using the cache, aliases share one result',async t=>{
  const {post,book,calls,usage}=await setup(t);
  const headers={...background,'X-Panel-SHA256':digest(1)};
  const second={id:'book',page:2};
  assert.equal((await post(second,{...headers,'X-Panel-SHA256':'bad'})).status,400);
  assert.equal((await post(second,headers)).status,409);
  assert.deepEqual(usage(),[]);
  assert.deepEqual(await (await post(undefined,headers)).json(),layout(1,split));
  writeFileSync(join(book,'2.jpg'),Buffer.concat([jpg,Buffer.from([1])]));
  assert.equal((await post(second,{...headers,'X-Panel-SHA256':digest(2)})).status,409);
  assert.deepEqual(await (await post(second,headers)).json(),layout(1,split));
  assert.equal(calls.length,2);
  assert.deepEqual(usage(),[246]);
});

for (const readerFirst of [true,false]) {
  test('two background pages plus a reader, reader starts '+(readerFirst ? 'first' : 'last'),async t=>{
    const block=Promise.withResolvers();
    const started=Array.from({length:3},()=>Promise.withResolvers());
    const {post,calls,usage}=await setup(t,{pages:5,async reply(input,n){
      if (n>1) {
        started[n-2]?.resolve();
        await block.promise;
      }
      return answer(input,'B');
    }});
    const send=(page,headers)=>post({id:'book',page},headers);
    assert.equal((await send(4)).status,200);
    const jobs=[];
    try {
      for (const page of readerFirst ? [3,1,2] : [1,2,3]) {
        if (page===3 && !readerFirst) {
          const busy=await send(5,background);
          assert.equal(busy.status,429);
          assert.equal(busy.headers.get('Retry-After'),'1');
        }
        const job=send(page,page===3 ? {} : background);
        await reached(started[jobs.length],job);
        jobs.push(job);
      }
      assert.deepEqual(usage(),[123+3*65536]);
      assert.equal((await send(5)).status,429);
      assert.equal((await send(5,background)).status,429);
      assert.equal((await send(4)).status,200);
      assert.equal((await send(4,background)).status,200);
      assert.equal(calls.length,4);
    } finally { block.resolve(); }
    for (const response of await Promise.all(jobs)) assert.equal(response.status,200);
    assert.equal(calls.length,4);
    assert.deepEqual(usage(),[4*123]);
  });
}

test('server background shares an active reader by JPEG and finishes after disconnect',async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const {jev,post,book,calls,usage}=await setup(t,{async reply(input,n){
    if (n===1) {
      started.resolve();
      await release.promise;
    }
    return answer(input);
  }});
  const response=new EventEmitter();
  const reader=jev(response,{id:'book',page:1},{});
  await reached(started,reader);
  writeFileSync(join(book,'2.jpg'),Buffer.concat([jpg,Buffer.from([1])]));
  const signal=new AbortController().signal;
  const job=jev.background({id:'book',page:2},signal);
  try {
    await t.waitFor(()=>assert.equal(getEventListeners(signal,'abort').length,1));
    response.emit('close');
    assert.deepEqual(await jev.background({id:'book',page:3}),{status:200,data:layout(3,split)});
  } finally { release.resolve(); }
  await reader;
  assert.deepEqual(await job,{status:200,data:layout(1,split)});
  assert.equal(getEventListeners(signal,'abort').length,0);
  assert.deepEqual(await (await post()).json(),layout(1,split));
  assert.equal(calls.length,4);
  assert.deepEqual(usage(),[492]);
});

test('a concurrent token reservation defers the crop without repeating the overview',async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  // Два резерва помещаются, но после списания 123 токенов до возврата первого
  // резерва на повторное резервирование для проверки границы не хватает пяти.
  const {jev,calls,usage}=await setup(t,{monthlyUSD:'0.00551',async reply(input,n){
    if (n===1) {
      started.resolve();
      await release.promise;
      return answer(input,'B');
    }
    return answer(input);
  }});
  const first=jev.background({id:'book',page:1});
  const second={id:'book',page:2};
  try {
    await reached(started,first);
    assert.deepEqual(await jev.background(second),{status:429,seconds:1});
    assert.deepEqual(usage(),[65536+123]);
    assert.equal(calls.length,2);
  } finally { release.resolve(); }
  assert.deepEqual(await first,{status:200,data:layout(1,split)});
  assert.deepEqual(await jev.background(second),{status:200,data:layout(2,split)});
  assert.equal(calls.length,3);
  assert.deepEqual(Object.keys(calls[2].questions),['A']);
  assert.deepEqual(usage(),[369]);
});

test('server background respects editorial layout, cancellation and unavailable sources',async t=>{
  const {jev,calls,keyFile}=await setup(t,{pageLayout:async(id,page)=>page===1 && layout(1,[full])});
  const second={id:'book',page:2};
  assert.deepEqual(await jev.background(second,AbortSignal.abort()),{status:499});
  assert.deepEqual(await jev.background({id:'book',page:4}),{status:404,missing:true});
  writeFileSync(keyFile,'');
  assert.deepEqual(await jev.background(second),{status:503,disabled:true,seconds:3600});
  assert.deepEqual(await jev.background({id:'book',page:1}),
    {status:200,data:{...layout(1,[full]),editorial:true}});
  assert.equal(calls.length,0);
});

test('server background distinguishes a UTC budget pause from an uncertain charge',async t=>{
  let now=Date.parse('2026-03-31T23:59:00Z');
  const {jev,calls,usage}=await setup(t,{monthlyUSD:'0.002753',now:()=>now,reply(input,n){
    if (n===2) throw Error('private');
    return answer(input);
  }});
  const page={id:'book',page:1};
  assert.deepEqual(await jev.background(page),{status:503,limited:true,seconds:60});
  assert.deepEqual(usage(),[123]);
  now+=60000;
  assert.deepEqual(await jev.background(page),{status:503});
  assert.deepEqual(await jev.background({id:'book',page:2}),{status:429,seconds:60});
  assert.deepEqual(usage(),[123,65536]);
  assert.equal(calls.length,2);
  assert.deepEqual(Object.keys(calls[1].questions),['A']);
});
