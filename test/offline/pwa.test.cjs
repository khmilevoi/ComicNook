// Run after npm run build. Exercise the generated worker without a live Pi.
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');

test('built Panel installs its manifest, full-size icons, shell and catalog only',async () => {
  const read = name => readFileSync(join(__dirname,'..','..','public',name));
  const html = read('index.html').toString();
  const worker = read('sw.js').toString();
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.match(html,/<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(html,/\.register\(['"`]sw\.js['"`]/);
  assert.doesNotMatch(html+worker,/__PANEL_\w+__|\/\* (?:PANEL_ASSETS|APP|SERIES|FONTS) \*\//);
  assert.match(worker,/panel-shell-[a-f0-9]{16}['"`]/);
  assert.ok(manifest.name && manifest.short_name);
  assert.equal(manifest.display,'standalone');
  assert.equal(manifest.scope,'/');
  assert.equal(manifest.start_url,'/');
  const icons = manifest.icons.map(({src,type,purpose,sizes}) => {
    assert.match(src,/^[\w-]+\.png$/);
    assert.equal(type,'image/png');
    const png = read(src);
    assert.equal(png.toString('hex',0,8),'89504e470d0a1a0a');
    assert.equal(png.toString('ascii',12,16),'IHDR');
    assert.equal(sizes,png.readUInt32BE(16)+'x'+png.readUInt32BE(20));
    return purpose+' '+sizes;
  });
  assert.deepEqual(icons.sort(),['any 192x192','any 512x512','maskable 512x512']);

  const scope = 'https://panel.test/';
  const handlers = {}, requested = [], cached = [];
  runInNewContext(worker,{
    URL,self:{registration:{scope},skipWaiting(){},addEventListener:(key,fn) => {handlers[key]=fn;}},
    caches:{open:async () => ({put:async url => cached.push(url)})},
    fetch:async url => {
      requested.push(url);
      if (url === scope+'library/index.json') return Response.json([{id:'book',title:'Book',pages:1}]);
      if (url === scope) return new Response(html,{headers:{'Content-Type':'text/html'}});
      return new Response(read(new URL(url).pathname.slice(1)));
    }
  });
  let done;
  handlers.install({waitUntil:promise => { done = promise; }});
  await done;
  const paths = ['', 'library/index.json','manifest.webmanifest',...manifest.icons.map(icon => icon.src)];
  const expected = paths.map(path => scope+path).sort();
  assert.deepEqual(requested.sort(),expected);
  assert.deepEqual(cached.sort(),expected);
});
