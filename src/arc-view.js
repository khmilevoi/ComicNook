import { mountArcOptions } from './arc-options.tsx';
import { $, icon, make } from './dom.js';
import { artwork, byName, render, resetFilters, state } from './app.js';
import { bestCopy, chooseCopy, editionSlots, libraryIssues, mediaType } from './editions.js';
import { shelfArt, shelfRecord, searchMatcher } from './shelf.js';
import { arcCatalog, arcTree } from './arcs.js';
import { invisibles, invisiblesEdition } from './book-arcs.js';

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
  const progress = make('span','arcProgress');
  if (!books.length) return progress;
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
  const bar = make('progress');
  bar.max = total;
  bar.value = value;
  bar.setAttribute('aria-label',byPage ? 'Прочитано страниц' : 'Прогресс чтения арки');
  bar.setAttribute('aria-valuetext',page ? count + ' · ' + percent + '%' : count);
  const label = make('small','',count + ' · ' + percent + '%' + (continueReading ? ' · Продолжить' : ''));
  if (complete) label.prepend(icon('done'));
  progress.append(bar,label);
  return progress;
}

function renderActiveArcs(queues,filtered) {
  const host = $('#activeArcs');
  host.hidden = filtered || !queues.length;
  if (host.hidden) return;
  const list = make('div','arcTracks');
  for (const queue of queues) {
    const {key,title,books,cursor,done,next,mode,offset} = queue;
    const issue = books[cursor] || books[books.length-1];
    const copy = bestCopy(issue.id);
    const row = make('div','arcTrack');
    const resume = make('button','arcResume');
    resume.append(copy ? shelfArt(issue,copy) : artwork(issue));
    const info = make('span','arcInfo');
    const showPage = offset > 1 && (books.length > 1 || window.smartIsRead(issue));
    const page = showPage ? ' · Стр. ' + offset : '';
    info.append(make('strong','',title),make('span','',done ? 'Завершено' : issue.title + page));
    info.append(arcProgress(books,!done,queue));
    resume.append(info);
    resume.onclick = () => PanelArcs.resume(key);
    resume.disabled = done;
    const settings = make('button','arcSettings');
    settings.setAttribute('aria-haspopup','dialog');
    settings.setAttribute('aria-label','Настройки арки «' + title + '»');
    settings.append(make('span','',books.some(book => bestCopy(book.id))
      ? mode === 'all' ? 'Целиком' : 'По пять' : 'Онлайн'),icon('dots'));
    settings.onclick = () => arcOptions(key,title,books,queue);
    row.append(resume,settings);
    if (done && next && !queues.some(q => q.key === next.key)) {
      const more = make('button','arcNext','Дальше · ' + next.title);
      more.append(icon('next'));
      more.onclick = () => arcOptions(next.key,next.title,next.books,null,queue);
      row.append(more);
    }
    list.append(row);
  }
  host.replaceChildren(make('h2','','Активные арки'),list);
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
  const article = make('article','arcCard');
  const button = make('button','book');
  button.dataset.arc = node.id;
  button.setAttribute('aria-label',node.title);
  button.onclick = () => navigate(node.id);
  const first = node.books.find(book => book.id !== 'local-'+invisibles.preview+'-1' &&
    book.id !== 'local-'+invisibles.secondPreview+'-1') || node.books[0];
  const copy = bestCopy(first.id);
  const cover = copy ? shelfArt(first,copy,true) : artwork(first);
  const info = make('span','caption');
  if (node.editions) info.append(make('small','arcFormat',
    node.readingKey === invisibles.collected ? 'Том 1 · Deluxe Edition' : 'Том 1 · Отдельные выпуски'));
  const active = queues.find(queue => queue.key === (node.readingKey || node.id));
  const progress = arcProgress(node.books,false,active);
  button.setAttribute('aria-description',progress.textContent);
  info.prepend(make('h3','',node.title));
  info.append(progress);
  button.append(cover,info,icon('next'));
  article.append(button);
  return article;
}

function editionPicker(node,queues) {
  const area = make('div','arcEditions');
  const options = make('div','arcModes');
  options.setAttribute('role','group');
  options.setAttribute('aria-label','Издание');
  for (const edition of node.editions) {
    const option = make('button','',edition.id === invisibles.key ? 'Отдельные выпуски' : 'Deluxe Edition');
    option.setAttribute('aria-pressed',String(edition.id === node.readingKey));
    option.onclick = () => {
      PanelArcs.selectEdition(edition.id);
      $('#arcView .arcEditions [aria-pressed=true]')?.focus({preventScroll:true});
    };
    options.append(option);
  }
  area.append(make('strong','','Издание первого тома'),options);
  const note = node.readingKey === invisibles.collected
    ? 'Deluxe Edition охватывает № 1–25 первого тома. King Mob in Hexy уже в первой книге. Тома 2 и 3 идут отдельными выпусками.'
    : 'Превью открывают первый и второй тома. King Mob in Hexy идёт между № 4 и № 5 первого тома.';
  area.append(make('p','arcEditionNote',note));
  const other = queues.find(queue => invisiblesEdition(queue.key) &&
    invisiblesEdition(queue.key) !== node.readingKey);
  if (other) area.append(make('p','arcEditionNotice',
    'Сейчас активна арка «'+other.title+'». При запуске этого издания прежняя очередь остановится, закладка сохранится.'));
  return area;
}

function copyPicker(issue,book,slot) {
  const area = make('div','arcEditions arcCopies');
  const options = make('div','arcModes');
  options.setAttribute('role','group');
  options.setAttribute('aria-label','Издание');
  for (const copy of slot.copies) {
    const button = make('button','',mediaType(copy.id));
    button.setAttribute('aria-pressed',String(copy === book));
    button.dataset.copy = copy.id;
    button.onclick = () => {
      chooseCopy(copy);
      $('#arcView [data-copy="'+copy.id+'"]')?.focus({preventScroll:true});
    };
    options.append(button);
  }
  area.append(make('strong','',issue.title),options);
  return area;
}

function arcHeader(host,path,queues,showModes) {
  const node = path.at(-1);
  const crumbs = make('nav','arcPath');
  crumbs.setAttribute('aria-label','Путь к арке');
  const back = make('button','arcBack','Назад');
  back.prepend(icon('next'));
  back.onclick = () => navigate(path.at(-2).id,false,true);
  crumbs.append(back);
  for (const ancestor of path.slice(0,-1)) {
    const up = make('button','',ancestor.title);
    up.onclick = () => navigate(ancestor.id,false,true);
    crumbs.append(up,icon('next'));
  }
  crumbs.lastChild.remove();
  const heading = make('div','arcHeading');
  const info = make('div','arcDetail');
  const title = make('h2','',node.title);
  title.tabIndex = -1;
  const key = node.readingKey || node.id;
  const active = queues.find(queue => queue.key === key);
  info.append(title,arcProgress(node.books,false,active));
  const actions = make('div','arcActions');
  if (active && !active.done) {
    const resume = make('button','arcStart','Продолжить');
    resume.prepend(icon('pages'));
    resume.onclick = () => PanelArcs.resume(key);
    actions.append(resume);
  }
  const start = make('button',active ? 'arcManage' : 'arcStart',active ? 'Настройки арки' : 'Начать арку');
  start.prepend(icon(active ? 'dots' : 'pages'));
  start.setAttribute('aria-haspopup','dialog');
  const label = node.editions?.find(edition => edition.id === key)?.title || node.title;
  start.onclick = () => arcOptions(key,label,node.books,active);
  actions.append(start);
  heading.append(info,actions);
  host.append(crumbs,heading);
  if (node.editions?.length) host.append(editionPicker(node,queues));
  if (!node.children.length || view.flat) {
    for (const issue of node.books) {
      const book = bestCopy(issue.id)?.book;
      const slot = editionSlots.get(book?.id);
      if (slot) host.append(copyPicker(issue,book,slot));
    }
  }
  if (!showModes) return;
  const modes = make('div','arcModes');
  modes.setAttribute('role','group');
  modes.setAttribute('aria-label','Показать выпуски');
  for (const [flat,label] of [[false,'Под-арки'],[true,'Все подряд']]) {
    const button = make('button','',label);
    button.setAttribute('aria-pressed',String(flat === view.flat));
    button.onclick = () => navigate(node.id,flat);
    modes.append(button);
  }
  host.append(modes);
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
  const host = $('#arcView');
  host.replaceChildren();
  host.hidden = true;
  currentOrder = null;
  activeIssueQueues.clear();
  const catalog = name === 'catalog';
  renderActiveArcs(queues,filtered || catalog);
  if (!name) return {books:source};
  const board = catalog ? libraryIssues().map(issue => shelfRecord(issue)) : source;
  const root = catalog ? arcCatalog(source,board,PanelArcs.selectedEdition()) : null;
  const path = catalog ? arcPath(root,view.id) || [root] : [];
  const node = path.at(-1);
  const atRoot = node === root;
  const keys = path.map(item => item.readingKey || item.id);
  const local = !catalog || node.id.startsWith('local:');
  const edition = path.find(item => item.editions)?.readingKey;
  const relevant = queues.filter(queue => queue.key.startsWith(local ? 'local:' : 'doom:') &&
    (!edition || !invisiblesEdition(queue.key) || invisiblesEdition(queue.key) === edition));
  relevant.sort((a,b) => keys.indexOf(a.key) - keys.indexOf(b.key));
  for (const queue of relevant) {
    for (const issue of queue.books) activeIssueQueues.set(String(issue.id),queue);
  }
  if (!catalog) return {books:arcTree(source).books};
  const search = searchMatcher(query);
  const matches = (book,titles) => (group === 'all' || book[group]) && search(book,titles);
  if (!atRoot) {
    host.hidden = false;
    currentOrder = node.books;
    arcHeader(host,path,queues,node.children.length && !filtered);
    if (view.flat || filtered || !node.children.length) {
      return {books:matchingArcBooks(node,matches,path.slice(1,-1).map(item => item.title))};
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
  const cards = folders.map(card);
  if (node.related?.length) {
    cards.push(make('h3','arcDivider','Читать отдельно'),...node.related.map(card));
  }
  return {books:[],cards,count:atRoot ? folders.length : node.books.length};
}

export { activeQueueForIssue, renderArcs, resetArcs, arcReadingOrder };
