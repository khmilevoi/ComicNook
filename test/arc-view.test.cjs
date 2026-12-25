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
  make,icon:name => name,window:{smartIsRead:book => book.finished}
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
