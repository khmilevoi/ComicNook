const test = require('node:test');
const assert = require('node:assert/strict');
const {join} = require('node:path');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const {create} = require('../../src/offline/offline.js');
const retry = require('../../src/offline/retry.js');

const source = readFileSync(join(__dirname,'..','..','src','offline','background-worker.js'),'utf8');
const scope = 'https://panel.test/';
const token = 'panel-books-123';
const book = {id:'book:1-4',bookId:'book',title:'Том 1',first:1,last:4};
function record(n,changes = {}) {
  const url = scope+'library/book/'+n+'.jpg';
  return {
    request:{url,method:'GET'},
    responseReady:Promise.resolve({url,status:200,blob:async () => new Blob(['jpeg'])}),
    ...changes
  };
}
async function setup(options = {},Channel = MessageChannel) {
  // Two independent contexts access the same durable state. The worker's
  // copy starts cold; no application page is needed for writing responses.
  const pages = new Map(), handlers = {}, messages = [], windows = [];
  let state = {items:[],sizes:new Map()};
  const start = async () => async change => {
    change?.(state,{put:(value,key) => pages.set(key,value),delete:key => pages.delete(key)});
    return structuredClone(state);
  };
  const client = create({start,...options});
  await client.beginBackground(book,null,token);
  const worker = create({start,decode:r => r.blob(),...options});
  let tabs = [{url:scope,id:'client',postMessage:msg => messages.push(msg)}];
  const self = {
    registration:{scope},PanelOffline:worker,addEventListener:(name,fn) => {handlers[name]=fn;},
    clients:{matchAll:async () => tabs,openWindow:async url => windows.push(url)}
  };
  runInNewContext(source,{self,URL,MessageChannel:Channel,setTimeout,clearTimeout});
  const dispatch = (type,event) => {
    let task;
    handlers[type]({type,...event,waitUntil:p => {task = p;}});
    return task;
  };
  const send = async (type,id = token) => {
    let result;
    await dispatch('message',{source:{id:'client'},data:{type,id},ports:[{postMessage:b => {result=b;}}]});
    return result;
  };
  const fetchEvent = (suffix,rows,id=token,failureReason='') => dispatch('backgroundfetch'+suffix,{
    registration:{id,failureReason,matchAll:async () => rows},
    updateUI:async () => { throw Error('OS dismissed its UI'); }
  });
  return {self,worker,client,pages,messages,windows,send,dispatch,fetchEvent,setTabs:value => {tabs=value;}};
}

test('фоновое чтение готовит вторую страницу заранее и пишет снимки в исходном порядке',async()=>{
  const first=Promise.withResolvers(), both=Promise.withResolvers(), seen=[];
  const {fetchEvent,pages}=await setup({decode:async(response,n)=>{
    seen.push(n);
    if (seen.length===2) both.resolve();
    if (n===1) await first.promise;
    return response.blob();
  }});
  const task=fetchEvent('success',[4,3,2,1].map(n=>record(n)));
  await both.promise;
  assert.deepEqual(seen.sort(),[1,2]);
  assert.equal(pages.size,0);
  first.resolve();
  await task;
  assert.deepEqual([...pages.keys()],['book/1','book/2','book/3','book/4']);
});

test('a closed page can finish in order with one physical fetch per shared page',async () => {
  const env = await setup({peers:key => key === 'book/4' ? ['book/1'] : []});
  const {client,pages,fetchEvent,send} = env;
  env.setTabs([]);
  const task = fetchEvent('success',[record(3),record(1),record(2)]);
  assert.equal(await send('panel:background:status'),true);
  await task;
  assert.equal(await send('panel:background:status'),false);
  await client.refresh();
  assert.deepEqual([...pages.keys()],['book/1','book/2','book/3']);
  const {items,used,background} = client.snapshot();
  assert.equal(background,null);
  assert.equal(items[0].status,'ready');
  assert.equal(items[0].done,4);
  assert.equal(items[0].reused,1);
  assert.equal(used,12);
});

for (const [suffix,phase] of [['abort','paused'],['fail','error'],['success','error']]) {
  test(suffix+' preserves valid records and skips malformed or unavailable responses',async () => {
    const {client,pages,messages,fetchEvent} = await setup();
    await fetchEvent(suffix,[
      record(1),record(2,{responseReady:Promise.resolve({blob:async () => {throw Error('damaged');}})}),
      record(3,{responseReady:Promise.reject(Error('not available'))}),record(4)
    ]);
    await client.refresh();
    assert.deepEqual([...pages.keys()],['book/1','book/4']);
    assert.equal(client.snapshot().items[0].status,phase);
    assert.equal(messages[0].phase,'processing');
    assert.equal(messages.at(-1).phase,phase);
    assert.equal(messages.at(-1).done,2);
    assert.equal(messages.at(-1).id,token);
  });
}

test('Chrome cancellation of a managed issue survives tab closure; Panel pause stays resumable',async()=>{
  for (const paused of [false,true]) {
    const {client,fetchEvent,setTabs} = await setup();
    await client.remove(book.id);
    const item = {...book,issueId:'1',smart:true};
    await client.beginBackground(item,null,token,undefined,undefined,()=>true);
    if (paused) await client.requestPause(token);
    setTabs([]);
    await fetchEvent('abort',[record(1)],token,'aborted');
    await client.refresh();
    const stopped = client.snapshot().items[0];
    assert.equal(stopped.done,1);
    assert.equal(stopped.status,paused ? 'paused' : 'error');
    assert.equal(!!stopped.cancelled,!paused);
    const resumed = await client.beginBackground(stopped,null,'panel-books-restarted');
    assert.deepEqual(resumed.numbers,[2,3,4]);
    assert.equal(client.snapshot().items[0].cancelled,undefined);
  }
});

test('foreign events, request rewrites and non-catalog paths cannot populate a book',async () => {
  const {fetchEvent,pages,messages} = await setup();
  await fetchEvent('success',[record(1)],'panel-books-old');
  await fetchEvent('success',[record(1)],'other-download');
  assert.equal(messages.length,0);
  await fetchEvent('success',[
    record(1,{request:{url:'https://other.test/library/book/1.jpg',method:'GET'}}),
    record(2,{request:{url:scope+'library/book/2.jpg',method:'POST'}}),
    record(3,{responseReady:record(1).responseReady}),
    record(4,{responseReady:Promise.resolve({redirected:true,blob:async () => new Blob(['jpeg'])})}),
    record(5)
  ]);
  assert.equal(pages.size,0);
  assert.equal(messages.at(-1).phase,'error');
});

test('a late event never finalizes a newer attempt',async () => {
  let markStarted,unblock;
  const started = new Promise(resolve => {markStarted=resolve;});
  const pending = new Promise(resolve => {unblock=resolve;});
  const {client,fetchEvent,pages,messages} = await setup({
    decode:async response => { markStarted(); await pending; return response.blob(); }
  });
  const old = fetchEvent('success',[record(1),record(2)]);
  await started;
  await client.finishBackground(token);
  await client.beginBackground(book,null,'panel-books-new');
  unblock();
  await old;
  assert.equal(pages.size,0);
  assert.equal(client.background().token,'panel-books-new');
  assert.ok(messages.every(msg => msg.phase === 'processing'));
});

test('quota stops processing and preserves the previous checkpoint',async () => {
  const {client,fetchEvent,pages} = await setup({maxBytes:5});
  await fetchEvent('fail',[1,2,3].map(n => record(n)),token,'fetch-error');
  await client.refresh();
  assert.equal(pages.size,1);
  assert.equal(client.snapshot().items[0].status,'error');
});

test('network loss checkpoints complete pages and schedules sync with no open tabs',async () => {
  const {client,self,fetchEvent,pages,setTabs} = await setup();
  setTabs([]);
  let scheduled;
  self.PanelRetry = {schedule:async (registration,data) => {
    assert.equal(registration,self.registration);
    scheduled = data;
  }};
  await fetchEvent('fail',[record(1),record(2,{responseReady:Promise.reject(Error('offline'))}),
    record(3)],token,'fetch-error');
  await client.refresh();
  assert.deepEqual([...pages.keys()],['book/1','book/3']);
  assert.equal(scheduled.background,null);
  assert.equal(scheduled.items[0].status,'waiting');
  assert.equal(scheduled.items[0].done,2);
  assert.ok(scheduled.items[0].retry.token);
  assert.deepEqual(scheduled.items[0].retry,client.snapshot().items[0].retry);
});

test('one-off sync restarts only the missing pages with Panel closed',async t => {
  const {client,self,dispatch,fetchEvent,pages,setTabs} = await setup();
  setTabs([]);
  let tag,request;
  self.PanelRetry = retry;
  self.crypto = {randomUUID:() => 'reconnected'};
  self.registration.sync = {register:async value => {tag=value;}};
  self.registration.backgroundFetch = {fetch:async (id,urls) => {request={id,urls};return {id};}};
  await fetchEvent('fail',[record(2),record(4)],token,'fetch-error');
  assert.equal(tag,retry.tag);
  const later = Date.now()+60000;
  t.mock.method(Date,'now',() => later);
  self.fetch = async () => {throw TypeError('offline');};
  await assert.rejects(dispatch('sync',{tag}),/unreachable/);
  assert.equal(request,undefined);
  await client.refresh();
  assert.equal(client.snapshot().items[0].status,'waiting');
  assert.equal(client.snapshot().items[0].done,2);
  self.fetch = async () => Response.json([{id:'book',pages:4}]);
  await dispatch('sync',{tag});
  assert.notEqual(request.id,token);
  assert.deepEqual(request.urls,[scope+'library/book/1.jpg',scope+'library/book/3.jpg']);
  await fetchEvent('success',[record(1),record(3)],request.id);
  await client.refresh();
  assert.equal(client.snapshot().items[0].status,'ready');
  assert.equal(pages.size,4);
});

test('Chrome reports a dropped TCP connection as bad-status plus an error response',async () => {
  const {client,fetchEvent,messages} = await setup();
  const responseReady = Promise.resolve({
    status:0,type:'error',url:scope+'library/book/2.jpg',redirected:false
  });
  await fetchEvent('fail',[record(1),record(2,{responseReady})],token,'bad-status');
  await client.refresh();
  const item = client.snapshot().items[0];
  assert.equal(item.done,1);
  assert.equal(item.status,'waiting');
  assert.ok(item.retry.token);
  assert.equal(messages.at(-1).phase,'waiting');
});

for (const [failure,status,phase] of [
  ['bad-status',503,'waiting'],['bad-status',404,'error'],['bad-status',null,'error'],
  ['bad-status',500,'waiting'],['bad-status',502,'waiting'],['bad-status',504,'waiting'],
  ['bad-status',501,'error'],['bad-status',505,'error'],
  ['fetch-error',403,'error'],['quota-exceeded',null,'error'],
  ['download-total-exceeded',null,'error'],['aborted',null,'paused'],['',null,'waiting']
]) {
  test('native failure '+failure+' / '+status+' ends in '+phase,async () => {
    const {client,fetchEvent,messages} = await setup();
    const responseReady = status ? Promise.resolve({status}) : Promise.reject(Error('unavailable'));
    await fetchEvent('fail',[record(1),record(2,{responseReady})],token,failure);
    await client.refresh();
    const item = client.snapshot().items[0];
    assert.equal(item.status,phase);
    assert.equal(!!item.retry,phase === 'waiting');
    assert.equal(messages.at(-1).phase,phase);
    assert.equal(item.done,1);
  });
}

test('sync runs only for our tag and forwards a transient failure to Chrome',async () => {
  // Keep the tab reply asynchronous without racing a busy host's event loop.
  class ReplyChannel {
    port1 = {close(){}};
    port2 = {
      postMessage:data => queueMicrotask(() => this.port1.onmessage({data})),
      close(){}
    };
  }
  const {self,dispatch,setTabs,worker,messages} = await setup({},ReplyChannel);
  let calls = 0;
  self.PanelRetry = {tag:'retry-panel',sync:async (scope,panel,notify) => {
    calls++;
    assert.equal(scope,self);
    assert.equal(panel,worker);
    await notify(token,'waiting',0,4);
    throw Error('unreachable');
  }};
  setTabs([]);
  assert.equal(dispatch('sync',{tag:'unrelated'}),undefined);
  await assert.rejects(dispatch('sync',{tag:'retry-panel'}),/unreachable/);
  setTabs([{url:scope,postMessage(){throw Error('old client');}}]);
  await assert.rejects(dispatch('sync',{tag:'retry-panel'}),/Incompatible/);
  setTabs([{url:scope,postMessage:(msg,ports) => {
    if (!ports) return messages.push(msg);
    ports[0].postMessage(true);
    ports[0].close();
  }}]);
  await assert.rejects(dispatch('sync',{tag:'retry-panel'}),/unreachable/);
  assert.equal(calls,2);
  assert.equal(messages.at(-1).phase,'waiting');
});

test('a background click focuses a client, or opens the downloads deep link',async () => {
  const {setTabs,fetchEvent,messages,windows} = await setup();
  setTabs([{url:scope,focus:async () => {},postMessage:m => messages.push(m)}]);
  await fetchEvent('click',[]);
  assert.equal(messages[0].type,'panel:downloads:open');
  assert.equal(windows.length,0);
  setTabs([]);
  await fetchEvent('click',[]);
  assert.deepEqual(windows,[scope+'#downloads']);
});

test('a silent tab fails the capability probe at 500 ms',async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const {setTabs,send} = await setup();
  const requested = Promise.withResolvers();
  setTabs([{url:scope,id:'silent',postMessage:(_msg,[port]) => {
    port.close();
    requested.resolve();
  }}]);
  const result = send('panel:background:available');
  await requested.promise;
  t.mock.timers.tick(499);
  const pending = Symbol();
  assert.equal(await Promise.race([result,new Promise(resolve => setImmediate(resolve,pending))]),pending);
  t.mock.timers.tick(1);
  assert.equal(await result,false);
});

test('the capability probe requires compatible clients',async () => {
  const {setTabs,send} = await setup();
  const ask = () => send('panel:background:available');
  assert.equal(await ask(),true);
  setTabs([{url:scope,id:'other',postMessage:(msg,[port]) => {
    port.postMessage(msg.type === 'panel:background:client');
    port.close();
  }}]);
  assert.equal(await ask(),true);
  setTabs([{url:scope,id:'old',postMessage(){throw Error('old client');}}]);
  assert.equal(await ask(),false);
});
