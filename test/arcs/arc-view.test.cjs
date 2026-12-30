const {scriptSource} = require('../../tools/script-source.cjs');
const {component, jsx} = require('../helpers/component.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');

const {ArcProgress} = component('arcs/arc-components', {'@reatom/jsx': jsx});
const progressModel = runInNewContext(scriptSource('arcs/arc-view') + '\narcProgress;',{
  window:{smartIsRead:book => book.finished},
  bestCopy:id => id === 'chapter' ? {page:17,last:40} : null
});

function arcProgress(...args) {
  const view = ArcProgress({progress: progressModel(...args)});
  assert.equal(view.type, 'span');
  assert.equal(view.props.class, 'arcProgress');
  if (!view.props.children) return null;
  const [bar, label] = view.props.children;
  assert.equal(bar.type, 'progress');
  assert.equal(label.type, 'small');
  const [icon, text] = label.props.children;
  if (icon) {
    assert.equal(icon.type, 'svg:svg');
    assert.equal(icon.props.children.type, 'svg:use');
  }
  return {bar:bar.props, text, icon:icon && icon.props.children.props.href};
}

test('a standalone arc counts pages relative to the start of the issue',() => {
  const books = [{id:'chapter'}];
  const queue = {books,cursor:0,bookmarked:true,offset:19,page:35};
  const {bar,text} = arcProgress(books,true,queue);
  assert.equal(bar.max,24);
  assert.equal(bar.value,19);
  assert.equal(bar['aria-label'],'Прочитано страниц');
  assert.equal(bar['aria-valuetext'],'19 из 24 стр. · 79%');
  assert.equal(text,'19 из 24 стр. · 79% · Продолжить');
  books[0].finished = true;
  const done = arcProgress(books,false,queue);
  assert.equal(done.bar.value,24);
  assert.equal(done.text,'24 из 24 стр. · 100%');
  assert.equal(done.icon,'#done');
});

test('only a real bookmark contributes the first page, even in a long arc',() => {
  const books = [{id:'chapter'},...Array.from({length:102},() => ({}))];
  const queue = {books,cursor:0,offset:1,bookmarked:false};
  assert.equal(arcProgress(books,false,queue).text,'0 из 103 · 0%');
  queue.bookmarked = true;
  const {bar,text} = arcProgress(books,false,queue);
  assert.equal(bar.max,103);
  assert.equal(bar.value,1/24);
  assert.equal(text,'Выпуск 1 из 103 · 1%');
});

test('partial issues add to finished issues without double counting a reread',() => {
  const books = [{finished:true},{id:'chapter'},{}];
  const queue = {books,cursor:1,offset:12,bookmarked:true};
  const {bar,text} = arcProgress(books,false,queue);
  assert.equal(bar.value,1.5);
  assert.equal(text,'1 из 3 · 50%');
  books[1].finished = true;
  assert.equal(arcProgress(books,false,queue).bar.value,2);
  queue.cursor = 2;
  assert.equal(arcProgress(books,false,queue).text,'2 из 3 · 67%');
});

test('arc progress counts finished issues across gaps and updates after completion',() => {
  const books = [{finished:true},{finished:false,read:true},{finished:true}];
  const {bar,text} = arcProgress(books,true);
  assert.equal(bar.max,3);
  assert.equal(bar.value,2);
  assert.equal(bar['aria-label'],'Прогресс чтения арки');
  assert.equal(bar['aria-valuetext'],'2 из 3');
  assert.equal(text,'2 из 3 · 67% · Продолжить');
  books[1].finished = true;
  const completed = arcProgress(books);
  assert.equal(completed.text,'3 из 3 · 100%');
  assert.equal(completed.icon,'#done');
});

test('arc progress omits empty lists and reserves 100% for completion',() => {
  assert.equal(arcProgress([]),null);
  const books = Array.from({length:201},(_,i) => ({finished:i > 0}));
  assert.equal(arcProgress(books).text,'200 из 201 · 99%');
});
