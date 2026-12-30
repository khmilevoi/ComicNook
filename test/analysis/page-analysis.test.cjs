const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {mkdtempSync,mkdirSync,writeFileSync,rmSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {DatabaseSync} = require('node:sqlite');
const {setTimeout:wait} = require('node:timers/promises');
const server = require('../../sync/server.cjs');

const original = Buffer.from([255,216,1,2,3,255,217]);
const digest = data=>createHash('sha256').update(data).digest('hex');
const sha256 = digest(original);
const full = {x:0,y:0,w:1,h:1};
const panels = [{...full,w:.4},{...full,x:.4,w:.6}];
const dialogues = [{x:.1,y:.3,w:.1,h:.2,bubble:{x:.08,y:.19,w:.15,h:.4}}];
const reader = {mode:'panels',step:1,russian:false,reviewed:false,panels:[full],dialogues:[]};
const body = {id:'sample',page:1,reader};

async function setup(t,gate,layoutFailure=false) {
  const dir = mkdtempSync(join(tmpdir(),'panel-analysis-'));
  const catalog = join(dir,'index.json'), path = join(dir,'progress.sqlite');
  mkdirSync(join(dir,'sample'));
  writeFileSync(join(dir,'sample','1.jpg'),original);
  writeFileSync(catalog,JSON.stringify([{id:'sample',title:'Test',pages:2}]));
  const calls = [], layouts = [];
  const geometry = {
    prepare(bytes,signal,detailed) {
      calls.push(['panels',detailed]);
      if (layoutFailure) throw Error('private worker diagnostics');
      return {base:'A',choices:{A:[[0,0,400,1000],[400,0,1000,1000]]},proposals:[],raw:panels};
    },
    apply:()=>panels
  };
  const translation = {dir:join(dir,'ru'),async run(input,output,signal,detailed,layout) {
    calls.push(['translate',detailed]);
    layouts.push(layout);
    await gate;
    writeFileSync(output,Buffer.concat([original,Buffer.from([calls.length])]));
    writeFileSync(output.replace(/\.jpg$/,'.geometry.json'),JSON.stringify({sha256,dialogues}));
  }};
  const host = server(path,catalog,translation,{keyFile:'',geometry});
  await new Promise(resolve=>host.listen(0,'127.0.0.1',resolve));
  const db = new DatabaseSync(path);
  t.after(async()=>{
    db.close();
    await new Promise(resolve=>host.close(resolve));
    rmSync(dir,{recursive:true,force:true});
  });
  const url = 'http://127.0.0.1:'+host.address().port+'/api/';
  const post = (data,endpoint='analysis',headers={})=>fetch(url+endpoint,{method:'POST',
    headers:{'X-Panel':'1','Content-Type':'application/json',...headers},body:JSON.stringify(data)});
  async function submit(data=body) {
    const response = await post(data);
    assert.equal(response.status,202);
    return (await response.json()).request;
  }
  async function result(token) {
    for (let i=0;i<100;i++) {
      const response = await fetch(url+'analysis/'+token);
      if (response.status===200) return response.json();
      assert.equal(response.status,202);
      await wait(10);
    }
    assert.fail('Manual job did not finish');
  }
  const rows = ()=>db.prepare('SELECT * FROM page_analysis_requests ORDER BY rowid').all();
  const cache = (hash,frames)=>db.prepare('INSERT OR REPLACE INTO jev_cache(hash,panels) VALUES (?,?)')
    .run('jev-1.16.0:layout-3:'+hash,JSON.stringify(frames));
  return {post,submit,result,rows,calls,layouts,cache,url,dir};
}

test('manual analysis of a reviewed translation preserves it without using either provider',async t=>{
  const {submit,result,rows,calls,dir} = await setup(t,null);
  const location = join(dir,'ru','reviewed','sample');
  mkdirSync(location,{recursive:true});
  const revision = sha256;
  writeFileSync(join(location,revision+'.jpg'),original);
  writeFileSync(join(location,'manifest.json'),JSON.stringify({
    id:'sample',pages:{1:{source:sha256,revision,dialogues}}
  }));
  const report = await result(await submit());
  assert.equal(report.status,'reviewed');
  assert.equal(report.revision,revision);
  assert.deepEqual(report.dialogues,dialogues);
  assert.equal(rows()[0].layout_json,null);
  assert.deepEqual(calls,[]);
});

test('layout-only pages bypass Jev and can still be translated on request',async t=>{
  const {post,submit,result,calls,dir,layouts,cache} = await setup(t,null);
  cache(sha256,panels);
  const location = join(dir,'ru','reviewed','sample');
  mkdirSync(location,{recursive:true});
  const frames = [[0,0,10000,10000,0,0,10000,0,9000,10000,0,10000]];
  const authored = [{x:.5,y:.6,w:.2,h:.1}];
  writeFileSync(join(location,'manifest.json'),JSON.stringify({
    id:'sample',pages:{1:{source:sha256,frames,dialogues:authored}}
  }));
  const page = {id:'sample',page:1};
  const response = await post(page,'jev/panels',{'X-Panel-SHA256':sha256});
  const expected = [{...full,polygon:[[0,0],[1,0],[.9,1],[0,1]]}];
  assert.deepEqual(await response.json(),{sha256,version:'jev-1.16.0:layout-3',panels:expected,editorial:true});
  assert.equal((await post(page,'jev/panels',{'X-Panel-SHA256':'a'.repeat(64)})).status,409);
  assert.deepEqual(calls,[]);
  const report = await result(await submit());
  assert.deepEqual(report.panels,expected);
  assert.deepEqual(report.dialogues,authored);
  assert.ok(report.revision);
  assert.deepEqual(calls,[['translate',true]]);
  assert.deepEqual(layouts,[{panels:expected,dialogues:authored}]);
});

test('one manual job per pending page, then an independent comparison for every repeat',async t=>{
  const gate = Promise.withResolvers();
  const {post,submit,result,rows,calls,url,layouts} = await setup(t,gate.promise);
  const sync = await post({changes:[]},'progress');
  assert.equal(sync.headers.get('X-Panel-Analysis'),'1');
  assert.deepEqual(rows(),[]);
  let token;
  try {
    token = await submit({...body,reader:{...reader,note:'discard'}});
    assert.equal(await submit(),token);
    assert.equal(rows()[0].status,'pending');
    assert.equal((await fetch(url+'analysis/'+token)).status,202);
  } finally { gate.resolve(); }
  const first = await result(token);
  assert.equal(first.status,'ready');
  assert.deepEqual(first.panels,panels);
  assert.deepEqual(first.dialogues,dialogues);
  assert.equal(first.sha256,sha256);
  assert.equal(digest(new Uint8Array(await (await fetch(url+'translation/sample/1.jpg?revision='+first.revision)).arrayBuffer())),first.revision);
  assert.deepEqual((await result(await submit())).status,'ready');
  const [a,b] = rows();
  assert.equal(rows().length,2);
  assert.deepEqual(JSON.parse(a.reader_json),reader);
  assert.equal(a.source_sha256,sha256);
  assert.equal(a.book_id,'sample');
  assert.equal(a.page,1);
  assert.ok(a.finished_at>=a.requested_at);
  assert.deepEqual(JSON.parse(b.layout_json).before,panels);
  assert.deepEqual(JSON.parse(b.translation_json).before,{dialogues,revision:first.revision});
  assert.equal(calls.length,4);
  assert.ok(calls.every(([,detailed])=>detailed));
  assert.deepEqual(layouts,[{panels},{panels}]);
});

test('failed layout uses only matching cached or reader frames and still translates without them',async t=>{
  const {submit,result,rows,layouts,cache} = await setup(t,null,true);
  cache('b'.repeat(64),panels);
  const report = await result(await submit());
  assert.equal(report.status,'partial');
  assert.deepEqual(report.dialogues,dialogues);
  assert.ok(report.revision);
  assert.deepEqual(JSON.parse(rows()[0].layout_json),{error:'failed'});
  assert.deepEqual(layouts,[{}]);
  await result(await submit({...body,sha256}));
  assert.deepEqual(layouts[1],{panels:[full]});
  cache(sha256,panels);
  await result(await submit({...body,sha256}));
  assert.deepEqual(layouts[2],{panels});
});

test('queued translations read cached frames without starting a layout request',async t=>{
  const {post,calls,layouts,cache,url} = await setup(t,null);
  cache(sha256,panels);
  assert.equal((await post({id:'sample',page:1},'translation')).status,202);
  let status;
  for (let i=0;i<100;i++) {
    status = await (await fetch(url+'translation/sample')).json();
    if (!status.pending.length) break;
    await wait(10);
  }
  assert.deepEqual(status.ready,[1]);
  assert.deepEqual(calls,[['translate',false]]);
  assert.deepEqual(layouts,[{panels}]);
});

test('closing an analysis during layout never starts the translation stage',async t=>{
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const {dir} = await setup(t,null);
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  let calls = 0;
  const analysis = require('../../sync/analysis.cjs')(db,join(dir,'index.json'),()=>new Map([['sample',2]]),
    {detailed(){ started.resolve(); return release.promise; }},
    {refine(){ calls++; return {}; }});
  const response = {writeHead(code) { assert.equal(code,202);return this; },end(){}};
  analysis.submit(response,body);
  await started.promise;
  analysis.close();
  release.resolve({panels});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,0);
});

test('analysis rejects forged requests, invalid bounds and pages, never charges on missing or changed files',async t=>{
  const {post,submit,result,rows,calls} = await setup(t);
  assert.equal((await post(body,'analysis',{Origin:'https://example.org'})).status,403);
  assert.equal((await post({...body,page:3})).status,400);
  assert.equal((await post({...body,reader:{...reader,panels:[{...full,w:7}]}})).status,400);
  assert.equal((await post({...body,id:'../sample'})).status,400);
  assert.deepEqual(rows(),[]);
  assert.equal((await result(await submit({...body,page:2}))).status,'failed');
  assert.equal((await result(await submit({...body,sha256:'f'.repeat(64)}))).status,'changed');
  assert.deepEqual(rows().map(row=>row.status),['failed','changed']);
  assert.deepEqual(calls,[]);
});
