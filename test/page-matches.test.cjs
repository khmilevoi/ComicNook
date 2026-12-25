const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {createPanelMatches} = require('../src/matches.js');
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

test('the deployed map includes the reviewed New Avengers pair and excludes differing pages',() => {
  const map = require('../src/page-matches.json');
  const keys = [...map.exact,...map.visual].flat();
  assert.equal(new Set(keys).size,keys.length);
  const avengers = 'new-avengers-vol-1/';
  const hickman = 'hickman-avengers-1/';
  const checked = map.visual.filter(group => group.some(k => k.startsWith(avengers)) &&
    group.some(k => k.startsWith(hickman)));
  assert.equal(checked.length,123);
  assert.ok(checked.some(group => group.includes(avengers+'60') && group.includes(hickman+'129')));
  for (const id of [avengers+'29',hickman+'98',avengers+'136',hickman+'249',avengers+'53',hickman+'122']) {
    assert.ok(!keys.includes(id),id);
  }
  const html = readFileSync(join(__dirname,'..','public','index.html'),'utf8');
  assert.ok(html.includes(JSON.stringify(map)));
  assert.ok(!html.includes('/* MATCH_DATA */'));
});
