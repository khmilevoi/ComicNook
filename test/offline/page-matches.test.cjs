const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {createPanelMatches} = require('../../src/offline/matches.js');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');

const records = [{id:'first',pages:7},{id:'second',pages:11}];
const raw = Buffer.from(JSON.stringify(records));
const data = {
  catalog:createHash('sha256').update(raw).digest('hex'),
  exact:[['first/1','first/7','second/2']],
  visual:[['first/4','second/6']]
};

test('the offline map is bidirectional and can be restricted to exact copies',async () => {
  const index = createPanelMatches(data);
  assert.deepEqual(index.peers('first/4'),[]);
  assert.ok(await index.connect(raw,records));
  assert.deepEqual(index.peers('second/6'),['first/4']);
  assert.deepEqual(index.peers('first/4',false),[]);
  assert.deepEqual(index.peers('first/1',false),['first/7','second/2']);
  assert.deepEqual(index.peers('first/3'),[]);
  assert.equal(await index.connect(Buffer.from('[]'),[]),false);
  assert.deepEqual(index.peers('second/2'),[]);
});

test('ambiguous and out-of-bounds aliases disable new reuse',async () => {
  for (const invalid of ['first/7','other/1','first/0','first/8','second/01','second/6']) {
    const index = createPanelMatches({...data,visual:[[invalid,'second/6']]});
    assert.equal(await index.connect(raw,records),false);
    assert.deepEqual(index.peers('first/1'),[]);
  }
});

test('the public build contains no local maps, annotations or library profile', () => {
  const read = file => readFileSync(join(__dirname,'..','..','public',file),'utf8');
  const html = read('index.html');
  assert.match(html,/id="libraryProfile">{}<\/script>/);
  for (const output of [html,read('sw.js')]) {
    assert.ok(output.includes(JSON.stringify({catalog:'',exact:[],visual:[]})));
    assert.ok(!output.includes('/* MATCH_DATA */'));
  }
});

test('maps and sizes are optional and must match the selected catalog', t => {
  const {readMaps,readProfile} = require('../../tools/library-profile.mjs');
  const {mkdtempSync,writeFileSync,rmSync} = require('node:fs');
  const dir = mkdtempSync(join(require('node:os').tmpdir(),'panel-map-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const save = (name,value) => writeFileSync(join(dir,name+'.json'),JSON.stringify(value));
  assert.deepEqual(readProfile(),{});
  assert.throws(() => readProfile(dir),{code:'ENOENT'});
  save('profile',{coverPages:{sample:-1}});
  assert.throws(() => readProfile(dir));
  save('profile',{coverPages:{sample:2}});
  assert.deepEqual(readProfile(dir).coverPages,{sample:2});
  const sizes = {catalog:data.catalog,sizes:{first:[5,6]}};
  save('page-matches',data);
  save('page-sizes',sizes);
  assert.deepEqual(readMaps(dir),{map:data,sizes});
  save('page-sizes',{...sizes,catalog:'0'.repeat(64)});
  assert.throws(() => readMaps(dir),/Invalid offline page map/);
});
