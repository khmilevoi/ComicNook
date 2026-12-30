import { renderConfirmRemoval } from './confirm-removal.tsx';
import { renderEditor } from './editor.tsx';
import { renderBookActions } from './book-actions.tsx';
import { profile } from './profile.js';
import { issueOnlyIds } from './book-arcs.js';
import { bestCopy, chaptersByBook, editionActions } from './editions.js';
import { bookCard, clearSavedFilter, localBooksForShelf, rememberIssue, resumeModel, savedOnly, shelfCover, toggleSavedFilter } from './shelf.js';
import { renderArcs, resetArcs } from './arc-view.js';
import { mountLibrary, orders, syncLabels } from './library.tsx';
import { $, $$, make, closeOnBackdrop } from './dom.js';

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
const defaults = profile.defaults || [];
const original = new Map(defaults.map((book, index) => [String(book.id), {...book, position:index+1}]));
const russian = profile.synonyms || [];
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
    order:typeof data.order === 'string' && Object.hasOwn(orders,data.order) ? data.order : 'default'};
}
let state = {books:[...original.values()], shelfMode:'issues', view:'list', order:'default'};
let group = 'all', series = '', search = '';
const byName = new Intl.Collator('ru', {numeric:true,sensitivity:'base'});
const library = mountLibrary($('#reader'),$('#libraryProfile'),{
  onAdd:() => edit(),
  onSearch(value) { search = value; render(); },
  onFilter(value) { group = value; render(); },
  onView(value) { state.view = value; persist(); render(); },
  onOrder(value) { state.order = value; persist(); render(); },
  onCollection(local) {
    resetFilters(!local);
    if (local) series = localTab;
    render();
    window.PanelSmart?.refresh();
  },
  onMode(mode) {
    state.shelfMode = mode;
    state.arcShelf = true;
    persist(false);
    render();
  },
  onSaved() { toggleSavedFilter(); render(); },
  onReset() {
    const local = series === localTab;
    const empty = !local && !state.books.length && !localBooks.length;
    resetFilters();
    if (local) series = localTab;
    render();
    if (empty) edit();
  },
  async onSync() {
    if (!progressSync) return;
    const ok = await progressSync.flush(true);
    notify(syncLabels[ok ? 'ok' : 'offline'][1]);
  }
});
const {notify, storageWarning, downloads:showDownloads} = library;
try {
  const saved = localStorage.getItem(key);
  if (saved) state = validate(JSON.parse(saved));
  else localStorage.setItem(key, JSON.stringify(state));
} catch {
  storageWarning('В этом режиме изменения могут не сохраниться. Используй «Добавить → Экспорт» для резервной копии.');
}
let progressSync = null;
function setProgressSync(sync) { progressSync = sync; }
function selectLocal() { series = localTab; library.enableLocal(); }
let syncState;
function setSyncState(name) {
  if (name === syncState) return;
  syncState = name;
  library.sync(name);
  window.dispatchEvent(new Event('panel:sync'));
}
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
function resetFilters(resetPath = true) {
  if (resetPath) resetArcs();
  clearSavedFilter();
  group = 'all';
  series = '';
  search = '';
  $('.series').scrollLeft = 0;
}
function render() {
  const query = search.trim().toLowerCase();
  const onPi = series === localTab;
  const issues = onPi && state.shelfMode === 'issues';
  const shelf = onPi ? localBooksForShelf(query,issues) : null;
  const source = shelf?.books ?? state.books;
  const recent = onPi && !query && !savedOnly && group === 'all' && localBooks.filter(b =>
    (issues || !issueOnlyIds.has(b.id)) && b.opened && b.page < b.pages && !b.read &&
    (!window.PanelDownloads?.offline || window.PanelOffline?.has(b.id,b.page)))
    .sort((a,b) => b.opened - a.opened)[0];
  const recentIssue = recent && chaptersByBook.get(recent.id)?.find(({source}) =>
    recent.page >= source.page && recent.page <= source.last)?.issue;
  const inArc = recentIssue && window.PanelArcs.queues().some(arc =>
    !arc.done && arc.books.some(issue => String(issue.id) === String(recentIssue.id)));
  const {books,cards,count,active,header} = renderArcs(source,onPi ? (issues ? 'local' : '') : 'catalog',
    query,group,savedOnly);
  if (state.order === 'name') books.sort((a,b) => byName.compare(a.title,b.title));
  if (state.order === 'recent') books.sort((a,b) => (b.opened||0) - (a.opened||0));
  if (state.order === 'new') books.reverse();
  library.show({
    query:search, group, view:state.view, order:state.order, local:onPi, mode:state.shelfMode,
    volumes:shelf?.volumes, issues:shelf?.issues, savedOnly, canSync:onPi && !!progressSync,
    total:count ?? books.length, emptyLibrary:!onPi && !source.length && !localBooks.length,
    resume:recent && !inArc ? resumeModel(recent) : undefined,
    active, header, cards, books:books.map(bookCard)
  });
  window.PanelDownloads?.refreshPanel();
}
window.addEventListener('panel:arcs', () => {
  if ($('#reader').hidden) render();
});
$$('dialog').forEach(dialog => dialog.addEventListener('click',closeOnBackdrop));
function update(dialog, message) {
  persist();
  dialog.close();
  render();
  notify(message);
}
function options(book) {
  const actions = $('#actions');
  const source = !book.local && bestCopy(book.id);
  const editable = !book.local && !book.localIssue;
  renderBookActions(actions, {
    title:book.title,
    meta:book.local ? 'На плате · ' + book.pages + ' стр.'
      : book.localIssue ? 'На плате · ' + source.book.title : [book.year, 'ID ' + book.id].filter(Boolean).join(' · '),
    cover:source ? shelfCover(book,source) : book,
    choices:editionActions(book,actions),
    favorite:!!book.fav,
    read:!!book.read,
    onFavorite() {
      book.fav = !book.fav;
      rememberIssue(book);
      update(actions, book.fav ? 'Выпуск в избранном':'Убрано из избранного');
    },
    onRead() {
      book.read = !book.read;
      rememberIssue(book);
      update(actions, book.read ? 'Прочитано':'Отметка снята');
    },
    onRestart:book.local && book.opened ? () => {
      book.page = 1;
      book.read = false;
      persist();
      actions.close();
      location.hash = 'read/' + book.id;
    } : undefined,
    onEdit:editable ? () => { actions.close(); edit(book); } : undefined,
    onRemove:editable ? () => { actions.close(); confirmRemoval(book); } : undefined,
    onClose:() => actions.close(),
  });
  actions.showModal();
}

function confirmRemoval(book) {
  const dialog = $('#confirm');
  renderConfirmRemoval(dialog, {
    title:book.title,
    onCancel:() => dialog.close(),
    onRemove() {
      state.books = state.books.filter(b => b.id !== book.id);
      update(dialog,'Выпуск удалён из библиотеки');
    }
  });
  dialog.showModal();
}

const editor = $('#editor');
function edit(book = null) {
  renderEditor(editor, {
    book,
    lookup:address => original.get(issueID(address)),
    safeImage,
    onSave:(address,title,url,fileCover) => saveBook(book,address,title,url,fileCover),
    onExport:exportLibrary,
    onImport:importLibrary,
    onClose:() => editor.close()
  });
  editor.showModal();
  $('#address').focus();
}

function saveBook(editing,address,name,url,fileCover) {
  const id = issueID(address);
  if (!id) return 'Введи числовой ID или ссылку marvelcomicsapp.com/issues/… либо /viewer/…';
  const duplicate = state.books.find(b => b.id === id && b !== editing);
  if (duplicate) return 'Уже в библиотеке — ' + duplicate.title;
  if (url && !safeImage(url).startsWith('https://')) {
    return 'Для обложки нужна ссылка https:// или файл с устройства.';
  }
  const known = original.get(id);
  if (!editing && state.books.length >= 3000) {
    return 'В библиотеке уже 3000 выпусков. Удали один из них перед добавлением.';
  }
  const title = name || known?.title || 'Выпуск №' + id;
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
}
function exportLibrary() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(state)], {type:'application/json'}));
  const link = make('a');
  link.href = url;
  link.download = 'panel-' + new Date().toISOString().slice(0,10) + '.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function importLibrary(file) {
  if (file.size > 16000000) throw Error();
  const data = validate(JSON.parse(await file.text()));
  if (!window.confirm('Заменить текущую библиотеку данными из файла? Выпусков в файле — ' + data.books.length + '.')) return;
  state = data;
  restoreLocal();
  resetFilters();
  if (localBooks.length) series = localTab;
  update(editor,'Библиотека загружена');
}
window.addEventListener('pageshow', event => {
  if (event.persisted && state.order === 'recent') render();
});

export { byName, defaults, group, localBooks, localTab, notify, options, persist, progressSync, render, resetFilters, restoreLocal, russian, selectLocal, series, setLocalBooks, setProgressSync, setSyncState, showDownloads, state, syncState, validID };
