const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');
const {scriptSource} = require('../tools/script-source.cjs');

function element() {
  return {
    children: [],
    setAttribute(key,value) { this[key] = value; },
    removeAttribute(key) { delete this[key]; },
    append(child) {
      this.children.push(child);
      child.remove = () => this.children.splice(this.children.indexOf(child),1);
    },
    querySelector(selector) {
      return this.children.find(child => child.className.split(' ').includes(selector.slice(1)));
    }
  };
}

test('download refreshes preserve the board icon and never duplicate the download icon',() => {
  const {coverStatus,setDownloaded} = runInNewContext(scriptSource('dom') +
    '\n({coverStatus,setDownloaded})',{document:{createElement:element,createElementNS:element}});
  const cover = element(), link = element();
  const card = {querySelector:selector => ({'.cover':cover,'.book':link})[selector]};
  const board = coverStatus('onBoard','server','На плате');
  cover.append(board);
  setDownloaded(card,false);
  setDownloaded(card,true);
  setDownloaded(card,true);
  assert.deepEqual(cover.children.map(tag => tag['aria-label']),['На плате','Скачано']);
  assert.deepEqual(cover.children.map(tag => tag.children[0].children[0].href),['#server','#download']);
  assert.equal(link['aria-description'],'Скачано');
  setDownloaded(card,false);
  assert.deepEqual(cover.children,[board]);
  assert.equal(link['aria-description'],undefined);
});
