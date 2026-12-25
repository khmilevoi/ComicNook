import { readingOrder } from './order.js';
import { SERIES } from './issues.js';
import { bestCopy, chapterURL, chaptersByBook, editionActions, marvelURL, showContents, volumeFor } from './editions.js';
import { clearSavedFilter, localBooksForShelf, rememberIssue, savedOnly, shelfArt, showResume, volumeFocus, volumeSummary } from './shelf.js';
import { activeQueueForIssue, renderArcs, resetArcs } from './arc-view.js';

import { $, $$, coverStatus, icon, make } from './dom.js';

const key = 'panel-library-v1';
const localTab = '@local';
let localBooks = [];
function cleanMarks(raw = {}) {
  const marks = {};
  for (const [id, value] of Object.entries(raw || {})) {
    if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(id) || !value) continue;
    marks[id] = {fav:value.fav === true, read:value.read === true,
      page:Math.max(1,parseInt(value.page,10)||1),opened:Number(value.opened)||0};
  }
  return marks;
}
function restoreLocal() {
  for (const b of localBooks) {
    Object.assign(b,{page:1,opened:0,read:false,fav:false},state.marks?.[b.id]);
    b.page = Math.min(b.page,b.pages);
  }
}
const defaults = readingOrder(SERIES);
const original = new Map(defaults.map((book, index) => [String(book.id), {...book, position:index+1}]));
const russian = [
  [/^new avengers/i,'новые мстители'], [/^avengers/i,'мстители'], [/^infinity/i,'бесконечность'],
  [/secret wars/i,'секретные войны тайные войны'], [/battleworld/i,'батлворлд баттлворлд мир битв']
];
const validID = id => /^[1-9]\d{0,11}$/.test(id);
function issueID(text) {
  const value = text.trim();
  if (validID(value)) return value;
  const match = /^(?:https?:\/\/)?(?:www\.)?marvelcomicsapp\.com\/(?:issues|viewer)\/([1-9]\d{0,11})\/?(?:[?#].*)?$/i.exec(value);
  return match?.[1] || '';
}
function safeImage(src) {
  if (!src) return '';
  if (/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(src)) return src;
  try {
    const url = new URL(src);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {}
  return '';
}
function validate(data) {
  if (!Array.isArray(data.books) || data.books.length > 3000) throw Error();
  const ids = new Set();
  const books = data.books.map(item => {
    const id = String(item.id);
    if (!validID(id) || ids.has(id) || typeof item.title !== 'string' || !item.title.trim() ||
        item.title.length > 120 || (item.cover && !safeImage(item.cover))) throw Error();
    ids.add(id);
    return {...original.get(id), id, title:item.title, cover:safeImage(item.cover),
      fav:item.fav === true, read:item.read === true, opened:Number(item.opened)||0};
  });
  return {books, marks:cleanMarks(data.marks ?? state.marks),
    issueMarks:cleanMarks(data.issueMarks ?? state.issueMarks),
    arcShelf:true, shelfMode:data.arcShelf && data.shelfMode === 'volumes' ? 'volumes' : 'issues',
    view:data.view === 'list' ? 'list':'grid',
    order:[...$('#order').options].some(opt => opt.value === data.order) ? data.order : 'default'};
}
let state = {books:[...original.values()], shelfMode:'issues', view:'list', order:'default'};
function storageWarning(message) {
  $('#storageNote').textContent = message;
  $('#storageNote').hidden = !message;
}
try {
  const saved = localStorage.getItem(key);
  if (saved) state = validate(JSON.parse(saved));
  else localStorage.setItem(key, JSON.stringify(state));
} catch {
  storageWarning('В этом режиме изменения могут не сохраниться. Используй «Добавить → Экспорт» для резервной копии.');
}
let progressSync = null;
function setProgressSync(sync) { progressSync = sync; }
function selectLocal() { series = localTab; }
function setLocalBooks(books) { localBooks = books; }
function persist(push = true) {
  if (localBooks.length) {
    state.marks = {...state.marks,...Object.fromEntries(localBooks.map(({id,page,opened,read,fav}) =>
      [id,{page,opened,read,fav}]))};
  }
  try {
    localStorage.setItem(key, JSON.stringify(state));
    storageWarning('');
  } catch {
    storageWarning('Изменения доступны только в этой вкладке. Сохрани копию через «Добавить → Экспорт».');
  }
  if (push && progressSync) progressSync();
  window.PanelSmart?.refresh();
}
let timer;
function notify(message) {
  const toast = $('#toast');
  toast.hidden = false;
  toast.textContent = message;
  clearTimeout(timer);
  timer = setTimeout(() => toast.hidden = true, 2800);
}
function artwork(book) {
  const frame = make('span','cover');
  const fallback = () => {
    const poster = make('span','poster');
    poster.setAttribute('aria-hidden','true');
    poster.style.setProperty('--tone', ['#143995','#ce321b','#6b2574','#006d68'][(Number(book.id)||0)%4]);
    poster.append(make('small','','PANEL'), make('strong','',book.title), make('small','','ID ' + book.id));
    frame.querySelector('img')?.remove();
    frame.prepend(poster);
  };
  if (!book.cover) fallback();
  else {
    const img = make('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.onerror = fallback;
    img.src = book.cover;
    frame.append(img);
  }
  return frame;
}
function showIssueProgress(link,image,book,copy,queue) {
  if (book.read) return;
  // An arc can keep its own place even after another issue in this volume was opened.
  const page = queue
    ? queue.bookmarked && String(queue.books[queue.cursor].id) === String(book.id) && queue.page
    : copy.book.opened && copy.book.page;
  if (!page || page < copy.page || page >= copy.last) return;
  const current = page - copy.page + 1;
  const total = copy.last - copy.page + 1;
  const badge = make('span','issueProgress');
  badge.setAttribute('aria-hidden','true');
  badge.append(make('span','','Читаю · '),current + '/' + total);
  badge.style.setProperty('--completed',100 * current / total + '%');
  image.append(badge);
  link.setAttribute('aria-label',link.getAttribute('aria-label') + ' · Читаю · Страница ' + current + ' из ' + total);
}
function card(book) {
  const article = make('article');
  const copy = !book.local && bestCopy(book.id);
  const queue = copy && activeQueueForIssue(book);
  const localIssue = series === localTab && copy;
  const volume = book.local && volumeFor.get(book.id);
  const link = make(volume ? 'button' : 'a','book');
  if (volume) {
    link.setAttribute('aria-haspopup','dialog');
    link.setAttribute('aria-label','Оглавление · ' + book.title);
    link.onclick = () => showContents(book,volumeFocus.get(book.id));
  } else {
    link.href = book.local ? '#read/' + book.id : copy ? chapterURL(copy) : marvelURL(book.id);
    link.setAttribute('aria-label','Читать ' + book.title + (copy ? ' на плате' : ''));
  }
  if (copy) article.dataset.issue = book.id;
  if (!book.local) link.addEventListener('click', event => {
    if (queue && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      window.PanelArcs.open(queue.key,book.id);
      return;
    }
    book.opened = Date.now();
    rememberIssue(book);
    persist();
  });
  const image = localIssue ? shelfArt(book,copy) : artwork(book);
  if (book.local || copy) {
    const source = copy?.book || book;
    article.dataset.source = source.id;
    article.dataset.first = copy?.page || 1;
    article.dataset.last = copy?.last || source.pages;
  }
  if (copy && !localIssue) {
    image.append(coverStatus('onBoard','server','На плате'));
  }
  if (copy) showIssueProgress(link,image,book,copy,queue);
  if (book.local && book.opened) {
    const progress = make('span','progress');
    const fill = make('span');
    fill.style.width = 100 * book.page / book.pages + '%';
    progress.append(fill);
    image.append(progress);
  }
  if (book.fav || book.read) {
    const flags = make('span','flags');
    if (book.fav) flags.append(icon('heart','liked'));
    if (book.read) flags.append(icon('done'));
    image.append(flags);
  }
  const cap = make('div','caption');
  const detail = book.local ? volumeSummary(book,volume) : localIssue
    ? 'Стр. ' + copy.page + '–' + copy.last : book.chapter || 'ID ' + book.id;
  cap.append(make('h3','', book.title), make('span','meta',detail));
  link.append(image, cap);
  const more = make('button','more');
  more.setAttribute('aria-label','Действия · ' + book.title);
  more.setAttribute('aria-haspopup','dialog');
  more.append(icon('dots'));
  more.onclick = () => options(book);
  article.append(link, more);
  if (localIssue) {
    const open = make('button','contentsButton');
    open.append(icon('pages'),'В томе',icon('next'));
    open.setAttribute('aria-label','В томе · ' + copy.book.title + ' · ' + book.title);
    open.setAttribute('aria-haspopup','dialog');
    open.onclick = () => showContents(copy.book,book.id);
    article.append(open);
  }
  return article;
}

let group = 'all', series = '';
const doomTab = make('button');
doomTab.append(icon('bolt'),'Думсдей');
doomTab.dataset.series = '';
doomTab.onclick = () => { resetFilters(false); render(); window.PanelSmart?.refresh(); };
$('.series').append(doomTab);
const byName = new Intl.Collator('ru', {numeric:true,sensitivity:'base'});
function isMatch(book, text) {
  const aliases = russian.filter(([re]) => re.test(book.title)).map(([,word])=>word);
  const line = [book.title,book.id,book.chapter,book.year, ...aliases].join(' ').toLowerCase();
  return text.split(/\s+/).every(word => line.includes(word));
}
function resetFilters(resetPath = true) {
  if (resetPath) resetArcs();
  clearSavedFilter();
  group = 'all';
  series = '';
  $('#query').value = '';
  $('.series').scrollLeft = 0;
}
function render() {
  const query = $('#query').value.trim().toLowerCase();
  $('#clear').hidden = !$('#query').value;
  $('#order').value = state.order;
  $('#orderText').textContent = $('#order').selectedOptions[0].textContent;
  for (const [type,value] of [['filter',group],['view',state.view],['series',series]]) {
    for (const btn of $$('[data-' + type + ']')) btn.setAttribute('aria-pressed', btn.dataset[type] === value);
  }
  const onPi = series === localTab;
  $('#syncNow').hidden = !onPi || !progressSync;
  const issues = onPi && state.shelfMode === 'issues';
  const volumesView = onPi && !issues;
  $('#localShelf').hidden = !onPi;
  $('[data-filter="all"]').textContent = volumesView ? 'Все тома' : 'Все выпуски';
  $('#query').placeholder = onPi ? 'Поиск по названию или номеру' : 'Поиск по библиотеке';
  $('#shelf').setAttribute('aria-label',volumesView ? 'Тома' : 'Выпуски');
  const source = onPi ? localBooksForShelf(query,issues) : state.books;
  const recent = onPi && !query && !savedOnly && group === 'all' && localBooks.filter(b =>
    b.opened && b.page < b.pages && !b.read &&
    (!window.PanelDownloads?.offline || window.PanelOffline?.has(b.id,b.page)))
    .sort((a,b) => b.opened - a.opened)[0];
  const recentIssue = recent && chaptersByBook.get(recent.id)?.find(({source}) =>
    recent.page >= source.page && recent.page <= source.last)?.issue;
  $('.resuming').hidden = !recent || !!recentIssue && window.PanelArcs.queues().some(arc =>
    !arc.done && arc.books.some(issue => String(issue.id) === String(recentIssue.id)));
  if (recent) showResume(recent);
  const filtered = onPi ? source : source.filter(b =>
    (group === 'all' || b[group]) && (!query || isMatch(b,query)));
  const {books,folders,count} = renderArcs(filtered, onPi ? (issues ? 'local' : '') : 'doom',
    !!query || savedOnly || group !== 'all');
  if (!onPi && state.order === 'default') books.sort((a,b) => (a.position ?? Infinity) - (b.position ?? Infinity));
  if (state.order === 'name') books.sort((a,b) => byName.compare(a.title,b.title));
  if (state.order === 'recent') books.sort((a,b) => (b.opened||0) - (a.opened||0));
  if (state.order === 'new') books.reverse();
  $('#total').textContent = count ?? books.length;
  const shelf = $('#shelf');
  shelf.classList.toggle('list', state.view === 'list');
  shelf.replaceChildren(...books.map(card));
  window.PanelDownloads?.markShelf();
  shelf.hidden = !books.length;
  $('.empty').hidden = !!books.length || folders;
  if (!books.length && !folders) {
    let title = 'Ничего не найдено', hint = 'Попробуй другое название или сбрось фильтры.';
    const emptyLibrary = !onPi && !source.length;
    if (emptyLibrary) {
      title = 'Библиотека пуста';
      hint = 'Добавь первый выпуск по ссылке Marvel или его ID.';
    } else if (!query && group === 'all' && onPi && savedOnly) {
      title = volumesView ? 'Нет скачанных томов' : 'Нет скачанных выпусков';
      hint = volumesView ? 'Отдельно скачанные главы ищи в разделе «Выпуски».' : 'Скачай выпуск через меню «…» или из оглавления тома.';
    } else if (!query && group !== 'all') {
      title = group === 'fav' ? 'Здесь пока нет избранного' : volumesView ? 'Нет прочитанных томов' : 'Нет прочитанных выпусков';
      hint = 'Нажми «…» рядом с названием и выбери нужную отметку.';
    }
    $('.empty h2').textContent = title;
    $('.empty p').textContent = hint;
    $('.empty button').textContent = emptyLibrary ? 'Добавить выпуск' : volumesView ? 'Показать все тома' : 'Показать все выпуски';
    $('.empty button').onclick = () => {resetFilters(); if (onPi) series = localTab; render(); if (emptyLibrary) edit();};
  }
}
window.addEventListener('panel:arcs', () => {
  if ($('#reader').hidden) render();
});
$$('[data-filter]').forEach(btn => btn.onclick = () => {group = btn.dataset.filter; render();});
$$('[data-view]').forEach(btn => btn.onclick = () => {state.view = btn.dataset.view; persist(); render();});
$('#order').onchange = e => {state.order = e.target.value; persist(); render();};
$('#query').oninput = render;
$('#clear').onclick = () => {$('#query').value = ''; render(); $('#query').focus();};
$('#find').onclick = () => {
  const open = $('.searchbox').classList.toggle('open');
  $('#find').setAttribute('aria-expanded', open);
  if (open) $('#query').focus();
  else {$('#query').value = ''; render();}
};
const readerSettings = $('#readerSettings');
const openReaderSettings = $('#openReaderSettings');
openReaderSettings.onclick = () => {
  $('#jumpForm').hidden = true;
  readerSettings.showModal();
  openReaderSettings.setAttribute('aria-expanded','true');
};
readerSettings.onclose = () => {
  openReaderSettings.setAttribute('aria-expanded','false');
  if (!$('#reader').hidden) openReaderSettings.focus({preventScroll:true});
};
window.addEventListener('hashchange',() => {
  if (readerSettings.open) readerSettings.close();
});
$$('.close,.closeDialog').forEach(button => button.onclick = () => button.closest('dialog').close());
$$('dialog').forEach(dialog => dialog.addEventListener('click', event => {
  if (event.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
}));
function update(dialog, message) {
  persist();
  dialog.close();
  render();
  notify(message);
}
function options(book) {
  const actions = $('#actions');
  $('.editTop .cover')?.remove();
  const source = !book.local && bestCopy(book.id);
  $('.editTop').prepend(source ? shelfArt(book,source) : artwork(book));
  $('#bookName').textContent = book.title;
  $('.editTop .meta').textContent = book.local ? 'На плате · ' + book.pages + ' стр.'
    : book.localIssue ? 'На плате · ' + bestCopy(book.id).book.title : [book.year, 'ID ' + book.id].filter(Boolean).join(' · ');
  $('#edit').hidden = $('#remove').hidden = !!(book.local || book.localIssue);
  editionActions(book, actions);
  $('#restartBook')?.remove();
  if (book.local && book.opened) {
    const restart = make('button','action');
    restart.id = 'restartBook';
    restart.append(icon('pages'),'Читать сначала');
    restart.onclick = () => {
      book.page = 1;
      book.read = false;
      persist();
      actions.close();
      location.hash = 'read/' + book.id;
    };
    actions.append(restart);
  }
  $('#favorite span').textContent = book.fav ? 'Убрать из избранного':'В избранное';
  $('#readIt span').textContent = book.read ? 'Снять отметку о прочтении':'Отметить прочитанным';
  $('#favorite').onclick = () => {
    book.fav = !book.fav;
    rememberIssue(book);
    update(actions, book.fav ? 'Выпуск в избранном':'Убрано из избранного');
  };
  $('#readIt').onclick = () => {
    book.read = !book.read;
    rememberIssue(book);
    update(actions, book.read ? 'Прочитано':'Отметка снята');
  };
  if (book.localIssue || book.local) {
    $('#edit').onclick = $('#remove').onclick = null;
    actions.showModal();
    return;
  }
  $('#edit').onclick = () => {actions.close(); edit(book);};
  $('#remove').onclick = () => {
    actions.close();
    $('#removeName').textContent = book.title;
    $('#confirmRemove').onclick = () => {
      state.books = state.books.filter(b => b.id !== book.id);
      update($('#confirm'),'Выпуск удалён из библиотеки');
    };
    $('#confirm').showModal();
  };
  actions.showModal();
}

let editing, fileCover, previewTimer;
const editor = $('#editor');
function showPreview(src) {
  $('.upload .cover')?.remove();
  if (src) {
    const preview = artwork({id:'1', title:'?' ,cover:src});
    $('.upload').prepend(preview);
  }
  $('#coverUrl').placeholder = fileCover ? 'Файл выбран' : 'https://…';
}
function edit(book = null) {
  editing = book;
  $('#form').reset();
  $('#error').textContent = '';
  $('#address').value = book?.id || '';
  $('#name').value = book?.title || '';
  $('#editTitle').textContent = book ? 'Изменить выпуск':'Добавить выпуск';
  $('#save').textContent = book ? 'Сохранить':'Добавить';
  $('.backup').hidden = !!book;
  fileCover = book?.cover?.startsWith('data:') ? book.cover : '';
  $('#coverUrl').value = fileCover ? '' : book?.cover || '';
  showPreview(book?.cover);
  $('#name').placeholder = 'Например, New Avengers #1';
  editor.showModal();
  $('#address').focus();
}
$('#add').onclick = () => edit();
$('#address').oninput = () => {
  $('#error').textContent = '';
  const book = original.get(issueID($('#address').value));
  if (!editing) {
    $('#name').placeholder = book?.title || 'Например, New Avengers #1';
    if (!fileCover && !$('#coverUrl').value) showPreview(book?.cover);
  }
};
$('#coverUrl').oninput = () => {
  clearTimeout(previewTimer);
  fileCover = '';
  previewTimer = setTimeout(() => showPreview(safeImage($('#coverUrl').value)), 450);
};
$('#pick').onclick = () => $('#file').click();
$('#file').onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = '';
  const formBook = editing;
  const url = URL.createObjectURL(file);
  $('#save').disabled = true;
  try {
    if (!['image/jpeg','image/webp','image/png'].includes(file.type) || file.size > 16000000) throw Error();
    const img = new Image();
    img.src = url;
    await img.decode();
    if (formBook !== editing || !editor.open) return;
    const canvas = document.createElement('canvas');
    const scale = Math.min(1,480/img.width,720/img.height);
    canvas.width = Math.max(1,Math.round(img.width*scale));
    canvas.height = Math.max(1,Math.round(img.height*scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    fileCover = canvas.toDataURL('image/jpeg',0.85);
    $('#coverUrl').value = '';
    $('#error').textContent = '';
    showPreview(fileCover);
  } catch {
    $('#error').textContent = 'Выбери изображение JPEG, PNG или WebP до 16 МБ.';
  } finally {
    URL.revokeObjectURL(url);
    $('#save').disabled = false;
  }
};
$('#form').onsubmit = event => {
  event.preventDefault();
  const id = issueID($('#address').value);
  if (!id) {
    $('#error').textContent = 'Введи числовой ID или ссылку marvelcomicsapp.com/issues/… либо /viewer/…';
    return;
  }
  const duplicate = state.books.find(b => b.id === id && b !== editing);
  if (duplicate) {
    $('#error').textContent = 'Уже в библиотеке — ' + duplicate.title;
    return;
  }
  const url = $('#coverUrl').value.trim();
  if (url && !safeImage(url).startsWith('https://')) {
    $('#error').textContent = 'Для обложки нужна ссылка https:// или файл с устройства.';
    return;
  }
  const known = original.get(id);
  if (!editing && state.books.length >= 3000) {
    $('#error').textContent = 'В библиотеке уже 3000 выпусков. Удали один из них перед добавлением.';
    return;
  }
  const title = $('#name').value.trim() || known?.title || 'Выпуск №' + id;
  const cover = fileCover || url || known?.cover || '';
  const book = {...known, id, title, cover};
  if (editing) {
    state.books[state.books.indexOf(editing)] = {...book, fav:editing.fav, read:editing.read, opened:editing.opened};
  } else {
    state.books.push(book);
    resetFilters();
    state.order = 'new';
  }
  update(editor, editing ? 'Изменения сохранены':'Выпуск добавлен');
  if (!editing) window.scrollTo(0,0);
};
$('#downloadData').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(state)], {type:'application/json'}));
  const link = make('a');
  link.href = url;
  link.download = 'panel-' + new Date().toISOString().slice(0,10) + '.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
$('#loadData').onclick = () => $('#importFile').click();
$('#importFile').onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = '';
  try {
    if (file.size > 16000000) throw Error();
    const data = validate(JSON.parse(await file.text()));
    if (!window.confirm('Заменить текущую библиотеку данными из файла? Выпусков в файле — ' + data.books.length + '.')) return;
    state = data;
    restoreLocal();
    resetFilters();
    if (localBooks.length) series = localTab;
    update(editor,'Библиотека загружена');
  } catch {
    $('#error').textContent = 'Не удалось прочитать файл. Выбери JSON из экспорта Panel.';
  }
};
window.addEventListener('pageshow', event => {
  if (event.persisted && state.order === 'recent') render();
});

export { artwork, byName, defaults, group, localBooks, localTab, notify, options, persist, progressSync, render, resetFilters, restoreLocal, russian, selectLocal, series, setLocalBooks, setProgressSync, state, validID };
