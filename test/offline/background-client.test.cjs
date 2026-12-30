const test = require('node:test');
const assert = require('node:assert/strict');
const {create,transferBytes} = require('../../src/offline/background.js');
const index = {catalog:'sample',sizes:{book:[42,50,62,70]}};
const item = {id:'book:1-4',bookId:'book',first:1,last:4,title:'Том 1',reuse:true};

function fixture({fallback,failed}={}) {
  const calls = [];
  let background;
  const store = {
    snapshot:()=>({background}),
    async beginBackground(data,existing,token) {
      calls.push('reserve');
      return background = {...data,token,numbers:[2,4]};
    },
    async finishBackground(token) {
      if (background?.token !== token) return false;
      calls.push('release');
      background = null;
      return true;
    },
    async remove(){ background = null; calls.push('remove'); },
    async refresh(){},
    async download(data) {
      assert.equal(data.reuse,true);
      assert.ok(!background);
      calls.push('foreground');
    }
  };
  const registration = Object.assign(new EventTarget(),{
    id:'panel-books-123',downloaded:40,downloadTotal:120,
    async abort(){ calls.push('abort'); return true; }
  });
  const browser = {
    async get(token){ return token === registration.id ? registration : undefined; },
    async fetch(token,urls,options){
      calls.push('register');
      assert.equal(token,registration.id);
      assert.equal(options.downloadTotal,120);
      assert.deepEqual(urls,['https://test.local/library/book/2.jpg','https://test.local/library/book/4.jpg']);
      if (failed) throw new Error('registration rejected');
      return registration;
    }
  };
  const env = {
    crypto:{randomUUID:()=> '123'}, location:{href:'https://test.local/#read/book/1'},
    PanelMatches:{catalog:'sample'},dispatchEvent(){},document:{hidden:true},
    navigator:{serviceWorker:{
      async getRegistration(){return {backgroundFetch:browser};},
      controller:{postMessage(message,[port]) {
        port.postMessage(!fallback && message.type === 'panel:background:available');
        port.close();
      }}
    }}
  };
  return {calls,client:create(store,index,env),store,env};
}

test('only missing originals contribute to the byte total for the matching catalog',()=>{
  assert.equal(transferBytes(index,'sample',{bookId:'book',numbers:[1,3]}),104);
  assert.equal(transferBytes(index,'new',{bookId:'book',numbers:[1,3]}),0);
  assert.equal(transferBytes(index,'sample',{bookId:'book',numbers:[5]}),0);
});
test('a background transfer uses one browser registration and hands paused records to the worker',async()=>{
  const {client,calls,store} = fixture();
  await client.start(item);
  assert.equal(client.meter.phase,'network');
  assert.equal(client.meter.downloaded,40);
  await assert.rejects(client.start(item));
  await client.stop(item.id);
  assert.deepEqual(calls,['reserve','register','abort']);
  assert.equal(store.snapshot().background.id,item.id);
});
test('deleting first invalidates the token, then cancels the browser transfer',async()=>{
  const {client,calls} = fixture();
  await client.start(item);
  await client.stop(item.id,true);
  assert.deepEqual(calls,['reserve','register','remove','abort']);
});
test('a reopened tab can remove local data even when Chrome cannot access the registration',async()=>{
  const {client,calls,store,env} = fixture();
  await client.start(item);
  env.navigator.serviceWorker.getRegistration = async () => { throw Error('unavailable'); };
  await assert.rejects(create(store,index,env).stop(item.id,true),/Chrome/);
  assert.equal(store.snapshot().background,null);
  assert.deepEqual(calls,['reserve','register','remove']);
});
test('old workers and rejected registrations fall back without an abandoned reservation',async()=>{
  for (const failed of [false,true]) {
    const {client,calls} = fixture({failed,fallback:!failed});
    await client.start(item);
    assert.deepEqual(calls,failed ? ['reserve','register','release','foreground'] : ['foreground']);
  }
});

test('only one registration can be pending and pausing before Chrome responds cannot restart it',async()=>{
  const {client,calls,store,env} = fixture();
  const bg = (await env.navigator.serviceWorker.getRegistration()).backgroundFetch;
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const register = bg.fetch;
  let allowed = true;
  bg.get = async()=>undefined;
  bg.fetch = async(...args)=>{
    entered.resolve();
    await release.promise;
    return register(...args);
  };
  const pending = client.start(item,undefined,undefined,undefined,()=>allowed);
  await assert.rejects(client.start(item));
  await entered.promise;
  allowed = false;
  await client.stop(item.id);
  release.resolve();
  await pending;
  assert.equal(store.snapshot().background,null);
  assert.deepEqual(calls,['reserve','release','register','abort']);
});
