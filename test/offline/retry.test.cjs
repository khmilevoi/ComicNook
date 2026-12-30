const test = require('node:test');
const assert = require('node:assert/strict');
const retry = require('../../src/offline/retry.js');

const pending = (token,extra = {}) => ({id:'book:1-3',bookId:'book',last:3,status:'waiting',
  retry:{token,at:Date.now(),attempt:2},...extra});
const catalog = () => Response.json([{id:'book',pages:3}]);
const tick = () => new Promise(resolve => setTimeout(resolve,20));
function fixture(fetch,first = pending('a')) {
  const env = Object.assign(new EventTarget(),{
    document:new EventTarget(),navigator:{onLine:false,connection:new EventTarget()},
    location:{href:'https://test.local/#downloads'},fetch
  });
  let state = {items:[first]}, update;
  const store = {
    snapshot:() => state,
    subscribe(fn){ update = fn; fn(state); },
    async refresh(){ update(state); },
    set(items){ state = {items}; update(state); }
  };
  const started = [];
  retry.attach(env,store,async (item,existing,token) => {
    started.push(token);
    store.set([]);
  });
  function online() {
    env.navigator.onLine = true;
    env.dispatchEvent(new Event('online'));
  }
  return {env,store,started,online};
}

test('a live board is required even if mobile data is online, Wi-Fi change wakes the same retry',async t => {
  let reachable = false;
  const requests = [];
  const {online,env,store,started} = fixture(async (url,options) => {
    requests.push([url,options.cache]);
    return reachable ? catalog() : new Response('offline',{status:503});
  });
  t.after(() => store.set([]));
  online();
  await tick();
  assert.deepEqual(started,[]);
  assert.deepEqual(requests,[['https://test.local/library/index.json?panel-retry=1','no-store']]);
  reachable = true;
  env.navigator.connection.dispatchEvent(new Event('change'));
  env.document.dispatchEvent(new Event('visibilitychange'));
  await tick();
  assert.deepEqual(started,['a']);
  assert.equal(requests.length,2);
});

test('pause or deletion during a network probe wins over the online event',async () => {
  for (const items of [[],[pending('a',{status:'paused',retry:undefined})]]) {
    let finish;
    const {online,store,started} = fixture(() => new Promise(resolve => { finish = resolve; }));
    online();
    await tick();
    store.set(items);
    finish(catalog());
    await tick();
    assert.deepEqual(started,[]);
  }
});

test('reject captive portals, redirects and unrelated catalogs without starting a download',async () => {
  const env = {location:{href:'https://test.local/'}};
  for (const response of [new Response('<html>login</html>'),{status:200,redirected:true},
      Response.json([{id:'wrong',pages:3}]),Response.json([{id:'book',pages:2}])]) {
    assert.equal(await retry.probe({...env,fetch:async () => response},pending('a')),false);
  }
});

test('a one-off sync skips paused and arc-managed copies, foreground busy blocks a new transfer',async () => {
  const items = [pending('a',{status:'paused'}),pending('b',{arc:true}),pending('c',{smart:true})];
  const tags = [];
  const registration = {backgroundFetch:{fetch(){}},sync:{register:t => tags.push(t)}};
  await retry.schedule(registration,{items});
  items.push(pending('d'));
  await retry.schedule(registration,{items,active:'another'});
  assert.deepEqual(tags,[]);
  await retry.schedule(registration,{items});
  assert.deepEqual(tags,[retry.tag]);
  assert.ok(retry.delay(pending('a')) > 3000);
});
