import { mountArcOptions } from './arc-options.tsx';
import { $, make } from '../shared/dom.js';
import { byName, render, resetFilters, state } from '../app/app.js';
import { bestCopy, chooseCopy, editionSlots, libraryIssues, mediaType } from '../books/editions.js';
import { shelfCover, shelfRecord, searchMatcher } from '../library/shelf.js';
import { arcCatalog, arcTree } from './arcs.js';
import { routeEdition, routeByKey } from './book-arcs.js';
import { profile, guideConfig } from '../app/profile.js';

// Keep navigation on this device. Searching should never lose a reader's place.
let view = {id:'catalog',flat:false};
const returnPositions = new Map();
let currentOrder;
const activeIssueQueues = new Map();
function activeQueueForIssue(book) {
  return activeIssueQueues.get(String(book.id));
}

function arcOptions(key,title,books,active,previous) {
  const dialog = make('dialog','arcOptions');
  dialog.setAttribute('aria-labelledby','arcOptionsTitle');
  function choose(mode) {
    dialog.close();
    PanelArcs.start(key,mode);
    if (previous) PanelArcs.stop(previous.key);
    if (!active) PanelArcs.resume(key);
  }
  const available = books.filter(book => bestCopy(book.id)).length;
  const unmount = mountArcOptions(dialog,{
    title, available, total:books.length, activeMode:active?.mode,
    onChoose:choose,
    onClose:() => dialog.close(),
    onStop:() => { dialog.close(); PanelArcs.stop(key); }
  });
  dialog.onclose = () => {
    unmount();
    dialog.remove();
  };
  document.body.append(dialog);
  dialog.showModal();
}

function arcProgress(books,continueReading = false,queue) {
  if (!books.length) return null;
  const read = books.filter(window.smartIsRead).length;
  const complete = read === books.length;
  const issue = queue?.books[queue.cursor];
  const copy = issue && bestCopy(issue.id);
  const pages = copy ? copy.last - copy.page + 1 : 0;
  // An unvisited issue also starts at offset 1. Only a saved bookmark counts.
  const page = pages && queue.bookmarked && !window.smartIsRead(issue) ? queue.offset : 0;
  const byPage = books.length === 1 && pages > 0;
  let total = books.length;
  let value = read;
  let count = read + ' из ' + total;
  if (byPage) {
    total = pages;
    value = complete ? pages : page;
    count = value + ' из ' + pages + ' стр.';
  } else if (page) {
    // Keep the same weight for every issue, including ones unavailable locally.
    value += page / pages;
    if (!read) count = 'Выпуск ' + (queue.cursor + 1) + ' из ' + total;
  }
  const rounded = Math.round(value * 100 / total);
  const percent = complete ? 100 : Math.min(99,Math.max(value > 0 ? 1 : 0,rounded));
  const caption = count + ' · ' + percent + '%';
  return {
    max:total, value, complete,
    label:byPage ? 'Прочитано страниц' : 'Прогресс чтения арки',
    valueText:page ? caption : count,
    caption:caption + (continueReading ? ' · Продолжить' : '')
  };
}

function activeTracks(queues) {
  return queues.map(queue => {
    const {key,title,books,cursor,done,next,mode,offset} = queue;
    const issue = books[cursor] || books[books.length-1];
    const copy = bestCopy(issue.id);
    const showPage = offset > 1 && (books.length > 1 || window.smartIsRead(issue));
    return {
      id:key, title, done,
      cover:shelfCover(issue,copy),
      subtitle:done ? 'Завершено' : issue.title + (showPage ? ' · Стр. ' + offset : ''),
      progress:arcProgress(books,!done,queue),
      mode:books.some(book => bestCopy(book.id)) ? mode === 'all' ? 'Целиком' : 'По пять' : 'Онлайн',
      onResume:() => PanelArcs.resume(key),
      onSettings:() => arcOptions(key,title,books,queue),
      next:done && next && !queues.some(q => q.key === next.key) ? {
        title:next.title, onStart:() => arcOptions(next.key,next.title,next.books,null,queue)
      } : undefined
    };
  });
}
function resetArcs() {
  view = {id:'catalog',flat:false};
  returnPositions.clear();
}
function arcReadingOrder() {
  return currentOrder;
}
function arcPath(node,id) {
  if (node.id === id) return [node];
  for (const child of [...node.children,...(node.related || [])]) {
    const tail = arcPath(child,id);
    if (tail) return [node,...tail];
  }
}
function navigate(id,flat = false,back = false) {
  const saved = back && returnPositions.get(id);
  if (!back && id !== view.id) {
    returnPositions.set(view.id,{top:window.scrollY,card:id});
  }
  if (id !== view.id) resetFilters(false);
  view = {id,flat};
  render();
  if (saved) {
    const card = Array.from($('#shelf').querySelectorAll('.arcCard .book'))
      .find(button => button.dataset.arc === saved.card);
    if (card) {
      card.focus({preventScroll:true});
      window.scrollTo(0,saved.top);
      const bounds = card.getBoundingClientRect();
      if (bounds.bottom <= 0 || bounds.top >= window.innerHeight) card.scrollIntoView({block:'nearest'});
      return;
    }
  }
  const target = $('#arcView h2') || $('#shelf .book');
  target?.focus({preventScroll:true});
  window.scrollTo(0,0);
}

function arcCard(node,queues) {
  const first = node.books.find(book => !profile.skipCovers?.some(id =>
    book.id === 'local-'+id+'-1')) || node.books[0];
  const copy = bestCopy(first.id);
  const active = queues.find(queue => queue.key === (node.readingKey || node.id));
  return {
    id:node.id, title:node.title, caption:node.caption,
    cover:shelfCover(first,copy,true),
    progress:arcProgress(node.books,false,active),
    onOpen:() => navigate(node.id)
  };
}

function editionPicker(node,queues) {
  const other = queues.find(queue => routeByKey.get(queue.key)?.group === routeByKey.get(node.readingKey)?.group &&
    routeEdition(queue.key) !== node.readingKey);
  return {
    title:node.heading || 'Издание', note:node.note, otherTitle:other?.title,
    options:node.editions.map(edition => ({
      id:edition.id, label:edition.label || edition.title, selected:edition.id === node.readingKey,
      onSelect() {
        PanelArcs.selectEdition(edition.id);
        $('#arcView .arcEditions [aria-pressed=true]')?.focus({preventScroll:true});
      }
    }))
  };
}

function copyPicker(issue,book,slot) {
  return {
    title:issue.title,
    options:slot.copies.map(copy => ({
      id:copy.id, label:mediaType(copy.id), selected:copy === book,
      onSelect() {
        chooseCopy(copy);
        $('#arcView [data-copy="'+copy.id+'"]')?.focus({preventScroll:true});
      }
    }))
  };
}

function arcHeader(path,queues,showModes) {
  const node = path.at(-1);
  const key = node.readingKey || node.id;
  const active = queues.find(queue => queue.key === key);
  const label = node.editions?.find(edition => edition.id === key)?.title || node.title;
  const copies = [];
  if (!node.children.length || view.flat) {
    for (const issue of node.books) {
      const book = bestCopy(issue.id)?.book;
      const slot = editionSlots.get(book?.id);
      if (slot) copies.push(copyPicker(issue,book,slot));
    }
  }
  return {
    title:node.title, active:!!active, copies, flat:view.flat,
    path:path.slice(0,-1).map(({id,title}) => ({id,title,onBack:() => navigate(id,false,true)})),
    progress:arcProgress(node.books,false,active),
    onResume:active && !active.done ? () => PanelArcs.resume(key) : undefined,
    onSettings:() => arcOptions(key,label,node.books,active),
    editions:node.editions?.length ? editionPicker(node,queues) : undefined,
    onMode:showModes ? flat => navigate(node.id,flat) : undefined
  };
}

function matchingArcBooks(node, matches, parents = []) {
  const titles = [...parents, node.title];
  if (node.children.length) {
    return node.children.flatMap((child) => matchingArcBooks(child, matches, titles));
  }
  return node.books.filter((book) => matches(book, titles));
}
function renderArcs(source,name,query,group,savedOnly) {
  const queues = PanelArcs.queues();
  const filtered = !!query || savedOnly || group !== 'all';
  currentOrder = null;
  activeIssueQueues.clear();
  const catalog = name === 'catalog';
  const active = filtered || catalog ? [] : activeTracks(queues);
  let header = null;
  if (!name) return {books:source,active,header};
  const board = catalog ? libraryIssues().map(issue => shelfRecord(issue)) : source;
  const root = catalog ? arcCatalog(source,board,PanelArcs.selectedEdition) : null;
  const path = catalog ? arcPath(root,view.id) || [root] : [];
  const node = path.at(-1);
  const atRoot = node === root;
  const keys = path.map(item => item.readingKey || item.id);
  const local = !catalog || node.id.startsWith('local:');
  const edition = path.find(item => item.editions)?.readingKey;
  const relevant = queues.filter(queue => queue.key.startsWith(local ? 'local:' : guideConfig.key+':') &&
    (!edition || !routeEdition(queue.key) || routeEdition(queue.key) === edition));
  relevant.sort((a,b) => keys.indexOf(a.key) - keys.indexOf(b.key));
  for (const queue of relevant) {
    for (const issue of queue.books) activeIssueQueues.set(String(issue.id),queue);
  }
  if (!catalog) return {books:arcTree(source).books,active,header};
  const search = searchMatcher(query);
  const matches = (book,titles) => (group === 'all' || book[group]) && search(book,titles);
  if (!atRoot) {
    currentOrder = node.books;
    header = arcHeader(path,queues,node.children.length && !filtered);
    if (view.flat || filtered || !node.children.length) {
      return {active,header,books:matchingArcBooks(node,matches,path.slice(1,-1).map(item => item.title))};
    }
  }
  const folders = node.children.filter(child => !filtered ||
    [...(child.editions || [child]),...(child.related || [])].some(route =>
      matchingArcBooks(route,matches).length));
  if (state.order === 'name') folders.sort((a,b) => byName.compare(a.title,b.title));
  if (state.order === 'recent') {
    const recent = arc => Math.max(...arc.books.map(book => book.opened || 0));
    folders.sort((a,b) => recent(b)-recent(a));
  }
  if (state.order === 'new') folders.reverse();
  const card = folder => arcCard(folder,queues);
  const cards = {folders:folders.map(card),related:(node.related || []).map(card)};
  return {books:[],cards,active,header,count:atRoot ? folders.length : node.books.length};
}

export { activeQueueForIssue, renderArcs, resetArcs, arcReadingOrder };
