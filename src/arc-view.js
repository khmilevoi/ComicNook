import { $, icon, make } from './dom.js';
import { artwork, render } from './app.js';
import { bestCopy } from './editions.js';
import { shelfArt } from './shelf.js';
import { arcTree } from './arcs.js';

// Keep navigation on this device. Searching should never lose a reader's place.
const arcViews = new Map();
const activeIssueQueues = new Map();
function activeQueueForIssue(book) {
  return activeIssueQueues.get(String(book.id));
}

function arcOptions(key,title,books,active,previous) {
  const dialog = make('dialog','arcOptions');
  const heading = make('h2','',title);
  heading.id = 'arcOptionsTitle';
  dialog.setAttribute('aria-labelledby',heading.id);
  const top = make('div','row');
  const close = make('button','close');
  close.setAttribute('aria-label','Закрыть');
  close.append(icon('cross'));
  close.onclick = () => dialog.close();
  top.append(heading,close);
  dialog.append(top);
  function choose(mode) {
    dialog.close();
    PanelArcs.start(key,mode);
    if (previous) PanelArcs.stop(previous.key);
    if (!active) PanelArcs.resume(key);
  }
  const available = books.filter(book => bestCopy(book.id)).length;
  if (available) {
    dialog.append(make('p','',available === books.length
      ? 'Как скачивать выпуски этой арки?' : 'На плате доступно ' + available + ' из ' + books.length + '. Остальные открываются онлайн.'));
    for (const [mode,label,hint] of [
      ['smart','По три выпуска','Скачивать новые выпуски и удалять прочитанные автокопии. Если перевод включён, новые выпуски расходуют лимит DeepL.'],
      ['all','Всю арку','Скачать все доступные выпуски и сохранить их после чтения.']
    ]) {
      const option = make('button','arcOption');
      const text = make('span');
      text.append(make('strong','',label),make('small','',hint));
      option.append(text,icon(active?.mode === mode ? 'done' : 'next'));
      if (active?.mode === mode) option.setAttribute('aria-current','true');
      option.onclick = () => choose(mode);
      dialog.append(option);
    }
  } else if (!active) {
    dialog.append(make('p','','Выпуски этой арки открываются онлайн. Скачивание недоступно.'));
    const start = make('button','primary','Начать чтение');
    start.onclick = () => choose('smart');
    dialog.append(start);
  }
  if (active) {
    const stop = make('button','secondary','Убрать из активных');
    stop.onclick = () => { dialog.close(); PanelArcs.stop(key); };
    dialog.append(stop);
  }
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function arcProgress(books,continueReading = false) {
  const progress = make('span','arcProgress');
  const total = books.length;
  if (!total) return progress;
  const read = books.filter(window.smartIsRead).length;
  const percent = read === total ? 100 : Math.min(99,Math.round(read * 100 / total));
  const count = read + ' из ' + total;
  const bar = make('progress');
  bar.max = total;
  bar.value = read;
  bar.setAttribute('aria-label','Прочитано выпусков');
  bar.setAttribute('aria-valuetext',count);
  const label = make('small','',count + ' · ' + percent + '%' + (continueReading ? ' · Продолжить' : ''));
  if (read === total) label.prepend(icon('done'));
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
    const page = offset > 1 ? ' · Стр. ' + offset : '';
    info.append(make('strong','',title),make('span','',done ? 'Завершено' : issue.title + page));
    info.append(arcProgress(books,!done));
    resume.append(info);
    resume.onclick = () => PanelArcs.resume(key);
    resume.disabled = done;
    const settings = make('button','arcSettings');
    settings.setAttribute('aria-haspopup','dialog');
    settings.setAttribute('aria-label','Настройки арки «' + title + '»');
    settings.append(make('span','',books.some(book => bestCopy(book.id))
      ? mode === 'all' ? 'Целиком' : 'По три' : 'Онлайн'),icon('dots'));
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
  arcViews.clear();
  for (const name of ['doom','local']) {
    try { localStorage.removeItem('panel-arcs-' + name); } catch {}
  }
}
function arcPath(node,id) {
  if (node.id === id) return [node];
  for (const child of node.children) {
    const tail = arcPath(child,id);
    if (tail) return [node,...tail];
  }
}
function renderArcs(source,name,filtered) {
  const queues = PanelArcs.queues();
  renderActiveArcs(queues,filtered);
  activeIssueQueues.clear();
  const host = $('#arcView');
  host.hidden = !name || !source.length;
  if (host.hidden) return {books:source,count:source.length,folders:false};

  const root = arcTree(source);
  const key = 'panel-arcs-' + name;
  if (!arcViews.has(key)) {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(key)); } catch {}
    arcViews.set(key,{id:saved?.id || root.id,flat:saved?.flat === true});
  }
  const current = arcViews.get(key);
  // Filters apply across the collection. Restore the original arc on clearing.
  const view = filtered ? (current.results ??= {id:root.id,flat:true}) : current;
  if (!filtered) delete current.results;
  const path = arcPath(root,view.id) || [root];
  const node = path[path.length-1];
  const parent = path[path.length-2];
  // When parent and child overlap, update only the most specific open route.
  const keys = path.map(item => name + ':' + item.id);
  const relevant = queues.filter(queue => queue.key.startsWith(name + ':'));
  relevant.sort((a,b) => keys.indexOf(a.key) - keys.indexOf(b.key));
  for (const queue of relevant) {
    for (const issue of queue.books) activeIssueQueues.set(String(issue.id),queue);
  }
  function navigate(id,flat = false) {
    Object.assign(view,{id,flat});
    if (!filtered) {
      try { localStorage.setItem(key,JSON.stringify(view)); } catch {}
    }
    render();
    const target = host.querySelector('h2') || host.querySelector('[aria-pressed=true]');
    target?.focus({preventScroll:true});
    if (host.getBoundingClientRect().top < 0) host.scrollIntoView({block:'start'});
  }
  const modes = make('div','arcModes');
  modes.setAttribute('role','group');
  modes.setAttribute('aria-label','Показать выпуски');
  for (const [flat,label] of [[false,'По аркам'],[true,'Все подряд']]) {
    const button = make('button','',label);
    button.setAttribute('aria-pressed',String(flat === view.flat));
    button.onclick = () => navigate(node.id,flat);
    modes.append(button);
  }
  host.replaceChildren(modes);
  function addStart(item,title) {
    const arcKey = name + ':' + item.id;
    const active = relevant.find(queue => queue.key === arcKey);
    const start = make('button','arcStart',active ? 'Настройки арки' : 'Начать арку');
    start.prepend(icon(active ? 'dots' : 'pages'));
    start.setAttribute('aria-haspopup','dialog');
    start.onclick = () => arcOptions(arcKey,title,item.books,active);
    host.append(arcProgress(item.books),start);
  }
  if (view.flat && !filtered) addStart(root,name === 'local' ? 'На плате' : 'Думсдей');
  if (view.flat) return {books:root.books.slice(),count:root.books.length,folders:false};

  if (parent) {
    const crumbs = make('nav','arcPath');
    crumbs.setAttribute('aria-label','Путь к арке');
    for (const ancestor of path.slice(0,-1)) {
      const up = make('button','',ancestor.title);
      up.onclick = () => navigate(ancestor.id);
      crumbs.append(up,icon('next'));
    }
    const heading = make('div','arcHeading');
    const title = make('h2','',node.title);
    title.tabIndex = -1;
    heading.append(title);
    if (parent.children.length > 1) {
      const picker = make('label','arcSwitch','Другие арки');
      const select = make('select');
      select.setAttribute('aria-label','Перейти в соседнюю арку');
      for (const sibling of parent.children) {
        const option = make('option','',sibling.title);
        option.value = sibling.id;
        option.selected = sibling === node;
        select.append(option);
      }
      select.onchange = () => navigate(select.value);
      picker.append(icon('chevron'),select);
      heading.append(picker);
    }
    host.append(crumbs,heading);
    if (!filtered) addStart(node,node.title);
  }

  const folders = !!node.children.length;
  if (folders) {
    const rows = make('ol','arcRows');
    for (const child of node.children) {
      const row = make('li');
      const button = make('button');
      button.append(make('span','arcName',child.title),arcProgress(child.books),icon('next'));
      button.onclick = () => navigate(child.id);
      row.append(button);
      rows.append(row);
    }
    host.append(rows);
  }
  return {books:folders ? [] : node.books.slice(),count:node.books.length,folders};
}

export { activeQueueForIssue, renderArcs, resetArcs };
