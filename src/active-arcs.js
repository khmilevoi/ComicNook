import { notify, state } from './app.js';
import { arcTree, extendedArc, invisiblesRoutes, readingTree } from './arcs.js';
import { wholeBookIds, invisibles, invisiblesEdition } from './book-arcs.js';
import { bestCopy, libraryIssues, marvelURL } from './editions.js';

// Store only the user's choices and relative page offsets. Rebuild membership
// from the complete catalog, even when the shelf is showing search results.
window.PanelArcs = (() => {
  const storage = 'panel-active-arcs-v1';
  const editionStorage = 'panel-invisibles-edition-v1';
  const validMode = mode => mode === 'all' || mode === 'smart';
  function suspendAlternatives(entries,key) {
    const edition = invisiblesEdition(key);
    if (!edition) return;
    for (const [other,item] of entries) {
      if (other !== key && (other === invisibles.extras || invisiblesEdition(other))) item.suspended = true;
      if (other === 'local:root') item.edition = edition;
    }
  }
  function load() {
    try {
      const entries = JSON.parse(localStorage.getItem(storage));
      const restored = new Map();
      for (const [key,item] of entries) {
        if (typeof key !== 'string' || !validMode(item?.mode)) continue;
        restored.set(key,item);
      }
      const current = [...restored].reverse().find(([key,item]) => !item.suspended && invisiblesEdition(key));
      if (current) suspendAlternatives(restored,current[0]);
      return restored;
    } catch { return new Map(); }
  }
  let active = load();
  function loadEdition() {
    try { return invisiblesEdition(localStorage.getItem(editionStorage)); } catch {}
  }
  let choice = loadEdition();
  function selectedEdition() {
    if (choice) return choice;
    for (const [key,item] of active) {
      if (!item.suspended && invisiblesEdition(key)) return invisiblesEdition(key);
    }
    return invisibles.key;
  }
  function selectEdition(key,signal = true) {
    if (!invisiblesEdition(key)) return;
    choice = invisiblesEdition(key);
    try { localStorage.setItem(editionStorage,choice); } catch {}
    if (signal) changed();
  }
  function changed() {
    window.dispatchEvent(new Event('panel:arcs'));
  }
  function save(signal = true) {
    try { localStorage.setItem(storage,JSON.stringify([...active])); }
    catch { notify('Не удалось сохранить позицию в арках на устройстве.'); }
    if (signal) changed();
  }
  window.addEventListener('storage',event => {
    if (event.key === editionStorage || event.key === null) {
      choice = loadEdition();
      if (event.key !== null) { changed(); return; }
    }
    if (event.key !== storage && event.key !== null) return;
    active = load();
    changed();
    window.PanelSmart?.refresh();
  });
  function catalog(name) {
    const board = arcTree(name === 'local' ? libraryIssues() : state.books);
    const oldRoot = active.get('local:root');
    const edition = oldRoot?.edition || (String(oldRoot?.id).startsWith('local-the-invisibles-deluxe-')
      ? invisibles.collected : undefined);
    const root = name === 'local' ? readingTree(board,edition) : board;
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
    if (name === 'local') {
      for (const route of invisiblesRoutes(board)) visit(route,null);
      // Прежняя очередь дополнений видна только тем, кто уже начал её.
      if (active.has(invisibles.extras)) {
        const books = [invisibles.preview,invisibles.secondPreview,invisibles.kingMob]
          .map(id => board.books.find(issue => issue.id === 'local-'+id+'-1')).filter(Boolean);
        if (books.length) nodes.set(invisibles.extras,{key:invisibles.extras,
          title:'The Invisibles · Дополнения',books,next:null});
      }
      const extended = extendedArc(board);
      if (extended) nodes.set('local:extended',{...extended,key:'local:extended',next:null});
    }
    if (root.books.length) visit(root,null);
    return nodes;
  }
  function queues() {
    const catalogs = new Map();
    const result = [];
    for (const [key,item] of active) {
      if (item.suspended) continue;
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
      const explicit = !done && cursor === anchor && Number.isSafeInteger(item.offset);
      const prior = !done && copy?.book.opened && wholeBookIds.has(copy.book.id) &&
        Number.isSafeInteger(copy.book.page);
      const bookmarked = explicit || !!prior;
      const saved = explicit ? item.offset : prior ? copy.book.page : 1;
      const offset = copy ? Math.min(Math.max(1,saved),copy.last-copy.page+1) : 1;
      result.push({...node,mode:item.mode,cursor,offset,page:copy ? copy.page+offset-1 : 0,
        bookmarked,done,next:done ? node.next : null});
    }
    return result;
  }
  function start(key,mode) {
    if (!validMode(mode) || !catalog(key.split(':')[0]).has(key)) return;
    const existing = active.get(key);
    const item = {...existing,mode,suspended:false};
    if (key === 'local:root') {
      const running = [...active].find(([id,entry]) => !entry.suspended && invisiblesEdition(id));
      item.edition = invisiblesEdition(running?.[0]) || existing?.edition || selectedEdition();
    }
    if (key === invisibles.collected && !existing && active.has(invisibles.deluxe)) {
      const old = active.get(invisibles.deluxe);
      Object.assign(item,{id:old.id,offset:old.offset,rereading:old.rereading});
    }
    suspendAlternatives(active,key);
    selectEdition(key,false);
    active.set(key,item);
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
  return {queues,start,stop,open,resume:key => open(key),record,selectedEdition,selectEdition};
})();
