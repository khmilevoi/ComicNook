import { renderReuseDialog } from './reuse-dialog.tsx';
import { layoutQueue } from './jev.js';
import { renderDownloadPanel } from './download-panel.tsx';
import { issueOnlyIds } from './book-arcs.js';
import { $, $$, icon, make, setDownloaded } from './dom.js';
import { backgroundProgress, bytes, launchLabel, panelNotice, statusLine } from './download-presentation.ts';
import { localBooks, localTab, render, series } from './app.js';
import { bestCopy, chapterURL, chaptersByBook, issuesInBook, mediaType, pagesForIssue, preferredBook, volumeFor } from './editions.js';

// A download is a physical range. The same issue can have several such ranges;
// old entries are resolved from the table of contents without rewriting user data.
function containsPages(item,bookId,first,last) {
  return item.bookId === bookId && item.first <= first && item.last >= last;
}
function wholeBook(item) {
  return item.first === 1 && !issueOnlyIds.has(item.bookId) &&
    localBooks.some(b => b.id === item.bookId && b.pages === item.last);
}
function storedIssue(item) {
  if (wholeBook(item)) return null;
  const chapters = chaptersByBook.get(item.bookId) || [];
  return chapters.find(({issue,source}) => item.issueId ? issue.id === item.issueId :
    source.page === item.first && source.last <= item.last)?.issue;
}
function issueChoice(id,items) {
  const sources = pagesForIssue.get(String(id)) || [];
  const matches = items.filter(item => sources.some(s => containsPages(item,s.book.id,s.page,s.last)) ||
    item.issueId === String(id));
  return matches.find(i => i.status === 'ready' && !wholeBook(i)) ||
    matches.find(i => i.status === 'ready') || matches.find(i => i.status === 'downloading') ||
    matches.find(i => !wholeBook(i)) || matches[0];
}
function copySummary(items) {
  const ready = items.filter(item => item.status === 'ready').length;
  const active = items.find(item => item.status === 'downloading');
  // Only sum physical files in this group, never chapters nested below it.
  const bytes = items.reduce((total,item) => total+item.bytes,0);
  return {ready,active,bytes};
}
function overlappingIssues(book,items) {
  return issuesInBook(book).filter(issue =>
    (pagesForIssue.get(String(issue.id)) || []).some(s => s.book.id !== book.id &&
      items.some(i => containsPages(i,s.book.id,s.page,s.last))));
}
function downloadGroups(items) {
  const groups = new Map(), owners = new Map();
  for (const item of items) {
    const issue = storedIssue(item);
    const volume = wholeBook(item) && volumeFor.get(item.bookId);
    const key = issue ? 'issue:'+issue.id : volume ? 'volume:'+volume.files[0] : 'item:'+item.id;
    if (!groups.has(key)) groups.set(key,{key,issue,items:[],children:[]});
    const group = groups.get(key);
    group.items.push(item);
    if (wholeBook(item)) owners.set(item.bookId,group);
  }
  const top = [];
  for (const group of groups.values()) {
    // Prefer a volume that contains the exact downloaded copy. A second
    // edition can host the group too, but the issue appears only once.
    const host = group.issue && (group.items.map(i => owners.get(i.bookId)).find(Boolean) ||
      pagesForIssue.get(String(group.issue.id))?.map(s => owners.get(s.book.id)).find(Boolean));
    if (host) host.children.push(group);
    else top.push(group);
  }
  return top;
}

// The reader and the library share the same local edition and page coordinates.
(() => {
  const store = window.PanelOffline;
  const transfers = window.PanelTransfers;
  if (!store || !/^https?:$/.test(location.protocol)) return;
  const dialog = $('#downloads');
  const launch = $('#openDownloads');
  const notice = $('#networkNote');
  const body = $('#downloads .downloadBody');
  const secureAddress = '__PANEL_HTTPS_URL__';
  const installed = matchMedia('(display-mode: standalone)');
  let panelError = '';
  const refreshButtons = new WeakMap();
  let state = store.snapshot();
  let prompt, installedHere = !!navigator.standalone;
  let offline = !navigator.onLine;
  let signature;

  function saved(bookId,first,last) {
    const match = state.items.find(i => i.status === 'ready' && containsPages(i,bookId,first,last));
    if (match) return match;
    // An in-progress volume may already contain the complete chapter.
    const current = pending(bookId,first,last);
    if (!current) return;
    for (let n=first;n<=last;n++) if (!store.has(bookId,n)) return;
    return current;
  }
  function pending(bookId,first,last) {
    return state.items.find(i => containsPages(i,bookId,first,last));
  }
  function markShelf() {
    if (dialog.open) updatePanel();
    for (const card of $$('#shelf article[data-source]')) {
      const {source,first,last} = card.dataset;
      setDownloaded(card,!!saved(source,+first,+last));
    }
  }

  const installHelp = /iPad|iPhone|iPod/.test(navigator.userAgent)
      ? 'В Safari нажми «Поделиться» и выбери «На экран Домой».'
      : /Android/.test(navigator.userAgent)
        ? 'В Chrome нажми ⋮, затем «Установить и создать ярлык» → «Установить». В некоторых версиях пункт называется «Добавить на главный экран».'
        : 'В Chrome открой меню ⋮ и найди «Установить Panel» или значок установки в адресной строке.';
  window.addEventListener('beforeinstallprompt',event => {
    event.preventDefault();
    prompt = event;
    updatePanel();
  });
  window.addEventListener('appinstalled',() => {
    installedHere = true;
    prompt = null;
    updatePanel();
  });
  installed.addEventListener?.('change',updatePanel);
  async function install() {
    if (!prompt) return;
    const event = prompt;
    prompt = null;
    try {
      await event.prompt();
      if ((await event.userChoice).outcome === 'accepted') installedHere = true;
    } catch { panelError = 'Открой меню браузера, чтобы установить Panel.'; }
    updatePanel();
  }

  function failure(message = '') {
    panelError = message;
    if (dialog.open) updatePanel();
  }
  function open() {
    panelError = '';
    window.PanelTranslations.refresh(0,true);
    updatePanel();
    if (!dialog.open) dialog.showModal();
  }
  launch.hidden = false;
  launch.onclick = notice.onclick = open;

  // Only the client knows which pages are still on this device. A title in the
  // reading guide alone does not mean that any page is safe to reuse.
  async function choosePages(item) {
    if (typeof item.reuse === 'boolean') return item.reuse;
    await store.refresh().catch(() => {});
    if (!dialog.open) return null;
    const full = store.plan({...item,reuse:true});
    const book = localBooks.find(b => b.id === item.bookId);
    const overlap = book && wholeBook(item) && overlappingIssues(book,state.items).length;
    if (!full.visual && !overlap && !(full.saved && wholeBook(item) && !item.status)) return false;
    const sheet = $('#reuseDialog');
    sheet.returnValue = '';
    const cover = store.coverURL(item.bookId);
    let reuse = !!full.visual;
    function update(checked) {
      reuse = checked;
      renderReuseDialog(sheet,{
        title:item.title, cover, full, reuse,
        plan:reuse ? full : store.plan({...item,reuse:false}),
        onChange:update,
        onClose:() => sheet.close()
      });
    }
    update(reuse);
    return new Promise(resolve => {
      sheet.addEventListener('close',() => resolve(sheet.returnValue === 'save' ? reuse : null),{once:true});
      sheet.showModal();
    });
  }

  async function start(item,existing) {
    failure();
    if (!state.ready && !(await store.ready)) return;
    if (state.active && state.active !== item.id) {
      failure('Дождись завершения текущей загрузки или приостанови её.');
      return;
    }
    try {
      const reuse = await choosePages(item);
      if (reuse === null) return;
      await transfers.start({...item,reuse},existing);
    }
    catch (error) {
      if (!state.items.some(i => i.id === item.id && (i.error || i.status === 'waiting'))) failure(error.message);
    }
  }
  function action(area,owner,book,source,compact = false) {
    // When the user explicitly chose a volume, keep that source unless the
    // same issue has already been saved or started in any other edition.
    const local = source?.book || book;
    const first = source?.page || 1;
    const last = source?.last || local.pages;
    const spec = {id:local.id+':'+first+'-'+last,bookId:local.id,first,last,title:book.title};
    if (source) spec.issueId = String(book.id);
    const existing = items => source ? issueChoice(book.id,items) :
      items.find(i => containsPages(i,local.id,first,last));
    const button = make('button',compact ? 'getCopy' : 'action getCopy');
    const sync = () => {
      const completed = source ? (pagesForIssue.get(spec.issueId) || [])
        .some(c => saved(c.book.id,c.page,c.last)) : saved(local.id,first,last);
      const item = existing(state.items);
      const text = completed ? 'Скачано' : item ? 'В загрузках' : source ? 'Скачать выпуск' : 'Скачать книгу';
      button.classList.toggle('saved',!!completed);
      button.replaceChildren(icon(completed ? 'done' : 'getIcon'));
      if (!compact) button.append(text + (!item ? ' · ' + (last-first+1) + ' стр.' : ''));
      button.setAttribute('aria-label',text + ' · ' + book.title);
      button.title = text;
    };
    sync();
    button.onclick = async () => {
      owner.close();
      open();
      if (!state.ready && !(await store.ready)) return;
      if (existing(state.items)) {
        const match = existing(state.items);
        const list = $('#downloadList');
        const row = list.querySelector('[data-download-id="'+CSS.escape(match.id)+'"]');
        if (row) {
          for (let node=row.parentElement;node && node !== list;node=node.parentElement) {
            if (node.tagName === 'DETAILS') node.open = true;
          }
          row.scrollIntoView({block:'nearest'});
        }
        return;
      }
      if (!navigator.onLine) return failure('Для новой загрузки нужно подключение к библиотеке.');
      if (dialog.open) await start(spec,existing);
    };
    area.append(button);
    refreshButtons.set(button,sync);
  }

  function copyName(item) {
    const book = localBooks.find(b => b.id === item.bookId);
    const label = mediaType(item.bookId);
    return label === 'Сборник' ? book?.title || item.bookId : label;
  }

  function findItem(id) {
    return state.items.find(item => item.id === id);
  }

  const stopping = new Set(), erasing = new Set();
  const changingTranslation = new Set();
  const actions = {
    install,
    read(event) {
      const href = event.currentTarget.href;
      dialog.close();
      if (!$('#reader').hidden) {
        event.preventDefault();
        history.replaceState(history.state,'',href);
        window.dispatchEvent(new Event('panel:reopen'));
      }
    },
    async toggle(id) {
      const item = findItem(id);
      if (!item) return;
      if (item.status !== 'downloading' && item.status !== 'waiting') return start(item);
      if (item.smart || item.arc) window.PanelSmart?.pause();
      stopping.add(id);
      updatePanel();
      try { await transfers.stop(id); }
      catch (error) { panelError = error.message; }
      finally { stopping.delete(id); updatePanel(); }
    },
    async toggleTranslation(id) {
      const item = findItem(id);
      if (!item || changingTranslation.has(item.bookId)) return;
      const {bookId} = item;
      const api = window.PanelTranslations;
      const paused = api.paused(bookId);
      if (paused===undefined) return;
      const title = localBooks.find(book=>book.id===bookId)?.title || item.title;
      if (paused ? !api.confirmResume(title) :
          !window.confirm('Остановить перевод всей книги «'+title+'» на плате для всех устройств? Плата может закончить перевод текущей страницы. Загрузка оригиналов продолжится.')) return;
      panelError = '';
      changingTranslation.add(bookId);
      updatePanel();
      try { await api.setPaused(bookId,!paused); }
      catch { panelError = 'Не удалось изменить состояние перевода. Проверь связь с платой.'; }
      finally { changingTranslation.delete(bookId); updatePanel(); }
    },
    async erase(id) {
      const item = findItem(id);
      if (!item) return;
      const name = wholeBook(item) ? item.title : item.title+' · '+copyName(item);
      if (item.status !== 'downloading' && !window.confirm('Удалить «'+name+'» с этого устройства? Остальные загрузки и прогресс сохранятся.')) return;
      panelError = '';
      erasing.add(id);
      updatePanel();
      if (item.smart || item.arc) window.PanelSmart?.pause();
      try { await transfers.stop(id,true); }
      catch (error) { panelError = error.message; }
      finally { erasing.delete(id); updatePanel(); }
    }
  };

  function rowFor(item,label,summary = null,copy = false) {
    const downloading = item.status === 'downloading';
    const pause = downloading || item.status === 'waiting';
    const ready = item.status === 'ready';
    const row = {
      id:item.id, title:item.title, label,
      hidden:!pause, max:item.total, value:item.done,
      pause:summary ? undefined : pause,
      disabled:stopping.has(item.id) || !pause && (!state.ready || !navigator.onLine || !!state.active),
      erasing:erasing.has(item.id),
      erase:summary ? undefined : downloading ? 'Отменить' : 'Удалить'
    };
    if (summary) {
      const {ready,active,bytes:size} = copySummary(summary);
      row.text = 'Готово '+ready+' из '+summary.length+' · '+bytes(size)+
        (active ? ' · Загрузка '+active.done+' из '+active.total+' стр.' : '');
      row.hidden = !active;
      row.max = active?.total ?? item.total;
      row.value = active?.done ?? null;
    } else {
      const prefix = !copy && storedIssue(item) ? copyName(item)+' · ' : '';
      row.translationPaused = window.PanelTranslations.paused(item.bookId);
      row.translationDisabled = offline || changingTranslation.has(item.bookId);
      const {text,page,ready:serverReady} = window.PanelTranslations.details(item.id);
      row.text = prefix + statusLine(item,text,serverReady);
      if (page && item.ru<item.done) {
        row.failedPage = {page,href:chapterURL({book:{id:item.bookId},page},false)};
        if (state.active && serverReady>item.ru) row.text += ' · Сначала загружаются оригиналы';
      }
    }
    if (downloading && state.background?.id === item.id) {
      const progress = backgroundProgress(item, transfers.meter);
      row.text = row.failedPage ? progress.text+' · '+row.text : progress.text;
      row.max = progress.max ?? row.max;
      row.value = progress.value;
    }
    const layout = !summary && layoutQueue.status(item);
    if (layout) row.text += ' · '+layout;
    if (row.translationPaused) row.text += ' · Перевод остановлен';
    if (ready) {
      const book = localBooks.find(b => b.id === item.bookId) || {id:item.bookId};
      row.href = chapterURL({book,page:item.first,last:item.last});
    }
    return row;
  }

  function groupFor({items,issue,key,children}) {
    const preferred = issue ? bestCopy(issue.id)?.book.id :
      preferredBook(items.map(i => localBooks.find(b => b.id === i.bookId)).filter(Boolean))?.id;
    const item = items.find(i => i.status === 'ready' && i.bookId === preferred) ||
      items.find(i => i.status === 'ready') || items.find(i => i.status === 'downloading') || items[0];
    const copies = items.length > 1 ? items : [];
    return {
      key,
      cover:store.coverURL(item.bookId),
      row:rowFor(item,issue?.title || item.title,copies.length ? copies : null),
      copies:copies.map(copy => rowFor(copy,copyName(copy)+' · стр. '+copy.first+'–'+copy.last,null,true)),
      children:children.map(groupFor)
    };
  }

  function updatePanel() {
    const secure = window.isSecureContext;
    const notice = !secure ? 'Для установки и чтения без интернета открой Panel по HTTPS.' :
      !state.ready ? state.error || (state.supported ? 'Подготовка загрузок…' : 'Браузер не поддерживает офлайн-чтение.') :
      panelNotice(state,transfers.meter,offline);
    const expanded = new Set([...body.querySelectorAll('details[open][data-section]')].map(entry => entry.dataset.section));
    renderDownloadPanel(body,{
      actions, notice, error:panelError,
      ready:state.ready, used:state.used, available:state.available, limit:state.limit,
      secureLink:!secure && secureAddress.startsWith('https://') ? secureAddress : undefined,
      groups:downloadGroups(state.items).map(groupFor),
      showInstall:secure && !installed.matches && !installedHere,
      canInstall:!!prompt, help:installHelp
    });
    // При появлении сборника сохранённый выпуск переезжает в другую ветку.
    if (expanded.size) {
      for (const entry of body.querySelectorAll('details[data-section]:not([open])')) {
        if (expanded.has(entry.dataset.section)) entry.open = true;
      }
    }
  }

  function publish() {
    window.dispatchEvent(new Event('panel:downloads'));
    if (localBooks.length && series !== localTab && $('#reader').hidden) render();
  }

  function connection() {
    const before = offline;
    offline = !navigator.onLine || $('#syncNow').dataset.state === 'offline';
    notice.hidden = !offline;
    notice.querySelector('span').textContent = 'Нет связи с платой · Загрузки';
    if (dialog.open) updatePanel();
    if (before !== offline) publish();
  }
  updatePanel();
  window.PanelDownloads = {open,markShelf,saved,pending,action,get offline(){return offline;}};
  addEventListener('online',connection);
  addEventListener('offline',connection);
  new MutationObserver(connection).observe($('#syncNow'),{attributes:true,attributeFilter:['data-state']});
  connection();
  function transferProgress() {
    launch.classList.toggle('busy',!!state.active);
    const active = state.items.find(item => item.id === state.active);
    launch.querySelector('span').textContent = launchLabel(active, transfers.meter);
    if (dialog.open) updatePanel();
  }
  addEventListener('panel:transfer',transferProgress);
  addEventListener('panel:layout-status',() => { if (dialog.open) updatePanel(); });
  addEventListener('panel:translation-status',() => { if (dialog.open) updatePanel(); });
  if (location.hash === '#downloads') {
    history.replaceState(history.state,'',location.pathname+location.search);
    open();
  }
  store.subscribe(next => {
    state = next;
    transferProgress();
    const key = JSON.stringify(state.items.map(i => [i.id,i.status,
      i.status !== 'ready' && wholeBook(i) ? (chaptersByBook.get(i.bookId) || [])
        .filter(({source:s}) => saved(i.bookId,s.page,s.last)).length : 0]));
    if (key !== signature) {
      signature = key;
      publish();
      markShelf();
      for (const button of $$('dialog[open] .getCopy')) refreshButtons.get(button)?.();
    }
  });
})();

export { issueChoice };
