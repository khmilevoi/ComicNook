const {scriptSource} = require('../tools/script-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');
const source = ['issues','order','book-arcs','arcs','active-arcs'].map(name =>
  scriptSource(name)).join('\n;\n');

function library(data = new Map(), read = new Set()) {
  const events = [];
  const window = new EventTarget();
  window.addEventListener('panel:read-arc',event => events.push(event.detail));
  window.smartIsRead = issue => read.has(issue.id);
  const copy = {book:{id:'shared-volume'},page:17,last:40};
  const defaults = runInNewContext(source + `
    const defaults = readingOrder(SERIES);
    const state = {books:[...defaults].reverse()};
    const libraryIssues = () => defaults;
    defaults;
  `,{window,Event,CustomEvent,bestCopy:() => copy,
    localStorage:{getItem:key => data.get(key),setItem:(key,value) => data.set(key,value)}});
  return {api:window.PanelArcs,events,defaults,data,read,copy};
}

test('parallel and overlapping arcs keep separate positions across reloads and edition changes',() => {
  const {api,defaults,data} = library();
  api.start('doom:opening','all');
  api.start('local:incursions','smart');
  api.start('local:world','smart');
  api.record('doom:opening',defaults[1],3,false);
  api.record('local:incursions',defaults[1],8,false);
  api.record('local:world',defaults[1],5,false); // Unrelated issue
  const {api:restored,events,copy} = library(data);
  copy.page = 22;
  const [parent,child,parallel] = restored.queues();
  assert.equal(parent.books[1].id,defaults[1].id);
  assert.equal(parent.cursor,1);
  assert.equal(child.cursor,1);
  assert.equal(parallel.offset,1);
  restored.resume(parent.key);
  restored.resume(child.key);
  assert.equal(events[0].href,'#read/shared-volume/24');
  assert.equal(events[1].href,'#read/shared-volume/29');
  assert.equal(restored.open(parallel.key,defaults[1].id),false);
  restored.start(child.key,'all');
  restored.stop(parent.key);
  assert.equal(restored.queues()[0].offset,8);
  assert.equal(restored.queues()[0].mode,'all');
  assert.equal(restored.queues().length,2);
});

test('rewinding from the last page restores the earlier position after reload',() => {
  const {api,defaults,data,read} = library();
  const key = 'doom:opening';
  api.start(key,'all');
  read.add(defaults[0].id);
  api.record(key,defaults[0],24,true);
  assert.equal(api.queues()[0].cursor,1);
  api.record(key,defaults[0],20,false);
  const restored = library(data,read);
  restored.api.resume(key);
  assert.equal(restored.events[0].href,'#read/shared-volume/36');
});

test('completion offers the next unread sibling or continues above the last child',() => {
  const {api,read} = library();
  api.start('local:incursions','smart');
  api.start('local:opening','smart');
  const [first,parent] = api.queues();
  read.add(first.books[0].id);
  assert.equal(api.queues()[0].cursor,1);
  first.books.forEach(issue => read.add(issue.id));
  assert.equal(api.queues()[0].done,true);
  assert.equal(api.queues()[0].next.key,'local:world');
  parent.books.forEach(issue => read.add(issue.id));
  assert.equal(api.queues()[0].next.key,'local:countdown');
  assert.equal(api.queues()[1].next.key,'local:countdown');
  assert.equal(api.queues().length,2);
});

test('empty or invalid selections are ignored and missed issues are still reachable',() => {
  const {api,read,defaults} = library();
  api.start('doom:missing','smart');
  api.start('doom:opening','bad');
  assert.equal(api.queues().length,0);
  api.start('doom:root','all');
  api.record('doom:root',defaults.at(-1),1,true);
  read.add(defaults.at(-1).id);
  assert.equal(api.queues()[0].cursor,0);
  defaults.forEach(issue => read.add(issue.id));
  assert.equal(api.queues()[0].done,true);
  assert.equal(api.queues()[0].next,null);
});
