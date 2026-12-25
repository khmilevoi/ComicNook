import { notify, state } from './app.js';
import { arcTree } from './arcs.js';
import { bestCopy, libraryIssues, marvelURL } from './editions.js';

// Store only the user's choices and relative page offsets. Rebuild membership
// from the complete catalog, even when the shelf is showing search results.
window.PanelArcs = (() => {
  const storage = 'panel-active-arcs-v1';
  const validMode = mode => mode === 'all' || mode === 'smart';
  function load() {
    try {
      const entries = JSON.parse(localStorage.getItem(storage));
      return new Map(entries.filter(([key,item]) =>
        typeof key === 'string' && validMode(item?.mode)));
    } catch { return new Map(); }
  }
  let active = load();
  function changed() {
    window.dispatchEvent(new Event('panel:arcs'));
  }
  function save(signal = true) {
    try { localStorage.setItem(storage,JSON.stringify([...active])); }
    catch { notify('Не удалось сохранить позицию в арках на устройстве.'); }
    if (signal) changed();
  }
  window.addEventListener('storage',event => {
    if (event.key !== storage && event.key !== null) return;
    active = load();
    changed();
    window.PanelSmart?.refresh();
  });
  function catalog(name) {
    const root = arcTree(name === 'local' ? libraryIssues() : state.books);
    const nodes = new Map();
    // At the last child, continue with the next sibling of its parent.
    function visit(node,next) {
      const key = name + ':' + node.id;
      const title = node === root ? (name === 'local' ? 'На плате' : 'Думсдей') : node.title;
      const entry = {key,title,books:node.books,next};
      nodes.set(key,entry);
      for (let i=node.children.length-1;i>=0;i--) {
        const child = visit(node.children[i],next);
        if (child.books.some(issue => !window.smartIsRead(issue))) {
          next = {key:child.key,title:child.title,books:child.books};
        }
      }
      return entry;
    }
    if (root.books.length) visit(root,null);
    return nodes;
  }
  function queues() {
    const catalogs = new Map();
    const result = [];
    for (const [key,item] of active) {
      const name = key.split(':')[0];
      if (!catalogs.has(name)) catalogs.set(name,catalog(name));
      const node = catalogs.get(name).get(key);
      if (!node) continue;
      const {books} = node;
      const anchor = books.findIndex(issue => issue.id === item.id);
      const unread = issue => !window.smartIsRead(issue);
      let cursor = anchor >= 0 && item.rereading === true ? anchor :
        books.findIndex((issue,i) => i >= anchor && unread(issue));
      if (cursor < 0 && anchor > 0) cursor = books.findIndex(unread);
      const done = cursor < 0;
      if (done) cursor = books.length-1;
      const copy = bestCopy(books[cursor].id);
      const bookmarked = !done && cursor === anchor && Number.isSafeInteger(item.offset);
      const saved = bookmarked ? item.offset : 1;
      const offset = copy ? Math.min(Math.max(1,saved),copy.last-copy.page+1) : 1;
      result.push({...node,mode:item.mode,cursor,offset,page:copy ? copy.page+offset-1 : 0,
        bookmarked,done,next:done ? node.next : null});
    }
    return result;
  }
  function start(key,mode) {
    if (!validMode(mode) || !catalog(key.split(':')[0]).has(key)) return;
    active.set(key,{...active.get(key),mode});
    save();
    window.PanelSmart?.resume();
  }
  function stop(key) {
    if (!active.delete(key)) return;
    save();
    window.PanelSmart?.refresh();
  }
  function open(key,id) {
    const queue = queues().find(item => item.key === key);
    if (!queue) return false;
    const issue = id == null ? queue.books[queue.cursor] : queue.books.find(b => b.id === id);
    if (!issue) return false;
    const source = bestCopy(issue.id);
    if (!source) {
      if (issue.localIssue) return false;
      location.href = marvelURL(issue.id);
      return true;
    }
    const page = issue === queue.books[queue.cursor] && !queue.done ? queue.page : source.page;
    window.dispatchEvent(new CustomEvent('panel:read-arc',{detail:{
      key,href:'#read/'+source.book.id+'/'+page
    }}));
    return true;
  }
  // Reader calls this only after the actual image loaded in an arc session.
  function record(key,issue,offset,finished) {
    const item = active.get(key);
    if (!item) return;
    const moved = item.id !== issue.id;
    if (moved && !catalog(key.split(':')[0]).get(key)?.books.some(b => b.id === issue.id)) return;
    // A page visited after completion is a new bookmark. Marking an issue
    // read later from the shelf should still advance a normal bookmark.
    const rereading = !finished && window.smartIsRead(issue);
    const changedPosition = moved || finished || rereading !== item.rereading;
    item.id = issue.id;
    item.offset = offset;
    item.rereading = rereading;
    save(changedPosition);
  }
  return {queues,start,stop,open,resume:key => open(key),record};
})();
