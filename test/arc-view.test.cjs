const {scriptSource} = require('../tools/script-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');

function make(tag,className,textContent) {
  return {
    tag,className,textContent,children:[],
    append(...nodes) { this.children.push(...nodes); },
    prepend(...nodes) { this.children.unshift(...nodes); },
    setAttribute(name,value) { this[name] = value; }
  };
}

const arcProgress = runInNewContext(scriptSource('arc-view') + '\narcProgress;',{
  make,icon:name => name,window:{smartIsRead:book => book.finished},
  bestCopy:id => id === 'chapter' ? {page:17,last:40} : null
});

test('a standalone arc counts pages relative to the start of the issue',() => {
  const books = [{id:'chapter'}];
  const queue = {books,cursor:0,bookmarked:true,offset:19,page:35};
  const [bar,label] = arcProgress(books,true,queue).children;
  assert.equal(bar.max,24);
  assert.equal(bar.value,19);
  assert.equal(bar['aria-label'],'Прочитано страниц');
  assert.equal(bar['aria-valuetext'],'19 из 24 стр. · 79%');
  assert.equal(label.textContent,'19 из 24 стр. · 79% · Продолжить');
  books[0].finished = true;
  const [done,caption] = arcProgress(books,false,queue).children;
  assert.equal(done.value,24);
  assert.equal(caption.textContent,'24 из 24 стр. · 100%');
  assert.equal(caption.children[0],'done');
});

test('only a real bookmark contributes the first page, even in a long arc',() => {
  const books = [{id:'chapter'},...Array.from({length:102},() => ({}))];
  const queue = {books,cursor:0,offset:1,bookmarked:false};
  assert.equal(arcProgress(books,false,queue).children[1].textContent,'0 из 103 · 0%');
  queue.bookmarked = true;
  const [bar,label] = arcProgress(books,false,queue).children;
  assert.equal(bar.max,103);
  assert.equal(bar.value,1/24);
  assert.equal(label.textContent,'Выпуск 1 из 103 · 1%');
});

test('partial issues add to finished issues without double counting a reread',() => {
  const books = [{finished:true},{id:'chapter'},{}];
  const queue = {books,cursor:1,offset:12,bookmarked:true};
  const [bar,label] = arcProgress(books,false,queue).children;
  assert.equal(bar.value,1.5);
  assert.equal(label.textContent,'1 из 3 · 50%');
  books[1].finished = true;
  assert.equal(arcProgress(books,false,queue).children[0].value,2);
  queue.cursor = 2;
  assert.equal(arcProgress(books,false,queue).children[1].textContent,'2 из 3 · 67%');
});

test('arc progress counts finished issues across gaps and updates after completion',() => {
  const books = [{finished:true},{finished:false,read:true},{finished:true}];
  const [bar,label] = arcProgress(books,true).children;
  assert.equal(bar.tag,'progress');
  assert.equal(bar.max,3);
  assert.equal(bar.value,2);
  assert.equal(bar['aria-valuetext'],'2 из 3');
  assert.equal(label.textContent,'2 из 3 · 67% · Продолжить');
  books[1].finished = true;
  const completed = arcProgress(books).children[1];
  assert.equal(completed.textContent,'3 из 3 · 100%');
  assert.equal(completed.children[0],'done');
});

test('arc progress omits empty lists and reserves 100% for completion',() => {
  assert.equal(arcProgress([]).children.length,0);
  const books = Array.from({length:201},(_,i) => ({finished:i > 0}));
  assert.equal(arcProgress(books).children[1].textContent,'200 из 201 · 99%');
});
