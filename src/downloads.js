import { $, $$, icon, make, setDownloaded } from './dom.js';
import { localBooks, localTab, render, series } from './app.js';
import { bestCopy, chapterURL, chaptersByBook, issuesInBook, mediaType, pagesForIssue, preferredBook, volumeFor } from './editions.js';

// A download is a physical range. The same issue can have several such ranges;
// old entries are resolved from the table of contents without rewriting user data.
function containsPages(item,bookId,first,last) {
  return item.bookId === bookId && item.first <= first && item.last >= last;
}
function wholeBook(item) {
  return item.first === 1 && localBooks.some(b => b.id === item.bookId && b.pages === item.last);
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
  const list = $('#downloadList');
  const secureAddress = '__PANEL_HTTPS_URL__';
  const installed = matchMedia('(display-mode: standalone)');
  let refreshRows = [], lastLayout;
  const refreshButtons = new WeakMap();
  let state = store.snapshot();
  let prompt, installedHere = !!navigator.standalone;
  let offline = !navigator.onLine;
  let signature;

  function bytes(n) {
    const unit = n >= 2**30 ? 3 : n >= 2**20 ? 2 : n ? 1 : 0;
    const value = n / 1024**unit;
    return value.toLocaleString('ru-RU',{maximumFractionDigits:value < 10 ? 2 : 1}) +
      ' ' + ['Б','КиБ','МиБ','ГиБ'][unit];
  }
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
    if (dialog.open) renderGroups();
    for (const card of $$('#shelf article[data-source]')) {
      const {source,first,last} = card.dataset;
      setDownloaded(card,!!saved(source,+first,+last));
    }
  }

  function installOptions() {
    $('#installPanel').hidden = !window.isSecureContext || installed.matches || installedHere;
    $('#installApp').hidden = !prompt;
    $('#installPanel details').hidden = !!prompt;
    $('#installHelp').textContent = /iPad|iPhone|iPod/.test(navigator.userAgent)
      ? 'В Safari нажми «Поделиться» и выбери «На экран Домой».'
      : /Android/.test(navigator.userAgent)
        ? 'В Chrome нажми ⋮, затем «Установить и создать ярлык» → «Установить». В некоторых версиях пункт называется «Добавить на главный экран».'
        : 'В Chrome открой меню ⋮ и найди «Установить Panel» или значок установки в адресной строке.';
  }
  window.addEventListener('beforeinstallprompt',event => {
    event.preventDefault();
    prompt = event;
    installOptions();
  });
  window.addEventListener('appinstalled',() => {
    installedHere = true;
    prompt = null;
    installOptions();
  });
  installed.addEventListener?.('change',installOptions);
  $('#installApp').onclick = async () => {
    if (!prompt) return;
    const event = prompt;
    prompt = null;
    try {
      await event.prompt();
      if ((await event.userChoice).outcome === 'accepted') installedHere = true;
    } catch { failure('Открой меню браузера, чтобы установить Panel.'); }
    installOptions();
  };

  function failure(message = '') {
    $('#downloadError').hidden = !message;
    $('#downloadError').textContent = message;
  }
  function open() {
    failure();
    updatePanel();
    installOptions();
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
    const use = $('#useShared');
    sheet.returnValue = '';
    $('#reuseDialog img').src = 'library/'+item.bookId+'/cover.jpg';
    $('.planBook strong').textContent = item.title;
    $('#planTotal').textContent = 'Всего '+full.total+' стр.';
    $('#planVisual').hidden = !full.visual;
    use.checked = !!full.visual;
    const update = () => {
      const plan = use.checked ? full : store.plan({...item,reuse:false});
      $('#planSaved').hidden = !plan.saved;
      $('#planSaved dd').textContent = plan.saved+' стр.';
      $('#planShared').hidden = !plan.reused;
      $('#planShared dd').textContent = plan.reused+' стр.';
      $('#planNeeded dd').textContent = plan.missing+' стр.';
      $('#planNote').textContent = full.visual
        ? use.checked
          ? 'На телефоне есть '+plan.visual+' стр. с тем же рисунком. Мелкие детали могут отличаться. Остальные возьмём из выбранного издания.'
          : 'Похожие страницы скачаем заново. Точные копии останутся общими.'
        : plan.saved || plan.exact
          ? 'Уже сохранённые страницы не займут дополнительного места.'
          : 'Выпуски пересекаются, но подходящих страниц на устройстве не нашлось.';
      $('#downloadMissing').textContent = plan.missing === 0 ? 'Сохранить без скачивания' :
        plan.missing === plan.total ? 'Скачать полностью' : 'Скачать недостающие';
    };
    use.onchange = update;
    update();
    return new Promise(resolve => {
      sheet.addEventListener('close',() => resolve(sheet.returnValue === 'save' ? use.checked : null),{once:true});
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
  function statusLine(item) {
    const text = {ready:'Скачано',downloading:'Загрузка',waiting:'Ждём связи с платой',paused:'Пауза',error:'Ошибка'};
    return (item.smart ? 'Авто · ' : item.arc ? 'Арка · ' : '')+text[item.status]+' · '+(item.status === 'ready' ? item.total : item.done+' из '+item.total)+
      ' стр. · '+bytes(item.bytes)+(item.reused ? ' · Общих стр. '+item.reused : '')+
      (item.ru ? ' · RU '+item.ru+'/'+item.total : '')+
      (item.error ? ' — '+item.error : '');
  }

  function itemView(info,item,summary = null) {
    const downloading = item.status === 'downloading';
    const waiting = item.status === 'waiting';
    const ready = item.status === 'ready';
    const line = make('small');
    const meter = make('progress');
    const nav = make('nav');
    meter.setAttribute('aria-label',item.title);
    meter.hidden = !downloading && !waiting;
    meter.max = item.total;
    info.append(line,meter,nav);
    if (!summary) info.dataset.downloadId = item.id;
    if (ready) {
      const link = make('a');
      link.append(icon('pages'),'Читать');
      link.setAttribute('aria-label','Читать · ' + item.title);
      link.onclick = event => {
        dialog.close();
        if (!$('#reader').hidden) {
          event.preventDefault();
          history.replaceState(history.state,'',link.href);
          window.dispatchEvent(new Event('panel:reopen'));
        }
      };
      nav.append(link);
    } else if (!summary) {
      const button = make('button','',downloading || waiting ? 'Приостановить' : 'Продолжить');
      button.onclick = async () => {
        if (!downloading && !waiting) return start(item);
        if (item.smart || item.arc) window.PanelSmart?.pause();
        button.disabled = true;
        try { await transfers.stop(item.id); }
        catch (error) { failure(error.message); }
        finally { button.disabled = false; }
      };
      nav.append(button);
    }
    if (!summary) {
      const erase = make('button','erase');
      erase.append(icon('trash'),downloading ? 'Отменить' : 'Удалить');
      erase.onclick = async () => {
        const name = wholeBook(item) ? item.title : item.title+' · '+copyName(item);
        if (!downloading && !window.confirm('Удалить «'+name+'» с этого устройства? Остальные загрузки и прогресс сохранятся.')) return;
        failure();
        erase.disabled = true;
        if (item.smart || item.arc) window.PanelSmart?.pause();
        try { await transfers.stop(item.id,true); }
        catch (error) { erase.disabled = false; failure(error.message); }
      };
      nav.append(erase);
    }
    refreshRows.push(current => {
      const live = current.get(item.id);
      if (summary) {
        const {ready,active,bytes:size} = copySummary(summary.map(i => current.get(i.id)));
        line.textContent = 'Готово '+ready+' из '+summary.length+' · '+bytes(size)+
          (active ? ' · Загрузка '+active.done+' из '+active.total+' стр.' : '');
        meter.hidden = !active;
        if (active) {
          meter.max = active.total;
          meter.value = active.done;
        }
      } else {
        line.textContent = (storedIssue(item) && !info.classList.contains('savedCopy') ? copyName(item)+' · ' : '') +
          statusLine(live);
        const progress = window.PanelTranslations.status(item.id);
        if (live.ru < live.done && progress) line.textContent += ' · '+progress;
        meter.value = live.done;
      }
      if (downloading && state.background?.id === item.id) {
        const progress = transfers.meter;
        if (progress?.phase === 'network') {
          line.textContent = 'В фоне · '+bytes(progress.downloaded)+
            (progress.total ? ' из '+bytes(progress.total) : '');
          meter.max = progress.total || 1;
          if (progress.total) meter.value = progress.downloaded;
          else meter.removeAttribute('value');
        } else if (progress?.phase === 'processing') {
          const done = Math.max(live.done,progress.downloaded);
          line.textContent = 'Сохранение · '+done+' из '+live.total+' стр.';
          meter.max = live.total;
          meter.value = done;
        } else {
          line.textContent = progress?.phase === 'stopping' ? 'Останавливаем…' : 'Подготовка загрузки…';
          meter.removeAttribute('value');
        }
      }
      if (ready) {
        const book = localBooks.find(b => b.id === item.bookId) || {id:item.bookId};
        nav.querySelector('a').href = chapterURL({book,page:item.first,last:item.last});
      } else if (!summary && !downloading && !waiting) {
        nav.firstChild.disabled = !state.ready || !navigator.onLine || !!state.active;
      }
    });
  }

  function section(owner,cls,key,title) {
    const details = make('details',cls);
    details.dataset.section = cls+':'+key;
    details.append(make('summary','',title));
    owner.append(details);
    return details;
  }
  function drawGroup(parent,group,nested = false) {
    const {items,issue,key,children} = group;
    const preferred = issue ? bestCopy(issue.id)?.book.id :
      preferredBook(items.map(i => localBooks.find(b => b.id === i.bookId)).filter(Boolean))?.id;
    const item = items.find(i => i.status === 'ready' && i.bookId === preferred) ||
      items.find(i => i.status === 'ready') || items.find(i => i.status === 'downloading') || items[0];
    const row = make('div',nested ? 'savedIssue' : 'savedBook');
    const info = nested ? row : make('div');
    if (!nested) {
      const cover = make('img');
      cover.alt = '';
      cover.src = 'library/' + item.bookId + '/cover.jpg';
      row.append(cover,info);
    }
    info.append(make('strong','',issue?.title || item.title));
    itemView(info,item,items.length > 1 ? items : null);
    if (items.length > 1) {
      const details = section(info,'savedCopies',key,'Копии · '+items.length);
      for (const copy of items) {
        const entry = make('div','savedCopy');
        entry.append(make('strong','',copyName(copy)+' · стр. '+copy.first+'–'+copy.last));
        itemView(entry,copy);
        details.append(entry);
      }
    }
    if (children.length) {
      const details = section(info,'savedChapters',key,'Сохранённые выпуски · '+children.length);
      for (const child of children) drawGroup(details,child,true);
    }
    parent.append(row);
  }
  function renderGroups() {
    const groups = downloadGroups(state.items);
    const layout = JSON.stringify(groups.map(g => [
      g.key,g.items.map(i => [i.id,i.status]),g.children.map(c => [c.key,c.items.map(i => [i.id,i.status])])
    ]));
    if (layout !== lastLayout) {
      const open = new Set([...list.querySelectorAll('details[open]')].map(entry => entry.dataset.section));
      list.replaceChildren();
      refreshRows = [];
      for (const group of groups) drawGroup(list,group);
      for (const entry of list.querySelectorAll('details')) entry.open = open.has(entry.dataset.section);
      lastLayout = layout;
    }
    const current = new Map(state.items.map(i => [i.id,i]));
    for (const refresh of refreshRows) refresh(current);
  }

  function updatePanel() {
    const status = $('#downloadStatus');
    $('#downloadMeter').hidden = !state.ready;
    $('#downloadHint').hidden = !state.ready || state.items.length > 0;
    if (!window.isSecureContext) {
      status.textContent = 'Для установки и чтения без интернета открой Panel по HTTPS.';
      if (secureAddress.startsWith('https://')) {
        const link = make('a','','Открыть защищённую версию');
        link.href = secureAddress;
        status.append(' ',link);
      }
    } else if (!state.ready) {
      status.textContent = state.error || (state.supported ? 'Подготовка загрузок…' : 'Браузер не поддерживает офлайн-чтение.');
    } else {
      $('#downloadSpace strong').textContent = 'Занято ' + bytes(state.used);
      $('#downloadSpace span').textContent = 'Доступно ' + bytes(state.available);
      const usage = $('#downloadMeter progress');
      usage.max = state.limit;
      usage.value = state.used;
      status.textContent = state.background ? ({
        network:'Можно свернуть Panel. Оставайся в домашней сети до конца передачи.',
        processing:'Сохраняем страницы для чтения без сети. Можно свернуть Panel.',
        stopping:'Останавливаем передачу и сохраняем полученные страницы.'
      }[transfers.meter?.phase] || 'Подключаем фоновую загрузку…') :
        state.active ? 'Фоновая загрузка недоступна. Оставь Panel открытым.' :
        state.items.some(i => i.status === 'waiting') ? 'Загрузка продолжится автоматически, когда плата снова будет доступна.' :
        offline ? 'Нет связи с платой. Скачанное можно читать.' : '';
    }
    renderGroups();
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
  window.PanelDownloads = {open,markShelf,saved,pending,action,get offline(){return offline;}};
  addEventListener('online',connection);
  addEventListener('offline',connection);
  new MutationObserver(connection).observe($('#syncNow'),{attributes:true,attributeFilter:['data-state']});
  connection();
  function transferProgress() {
    launch.classList.toggle('busy',!!state.active);
    const active = state.items.find(item => item.id === state.active);
    const bg = transfers.meter;
    const ratio = bg?.phase === 'network' && bg.total ? bg.downloaded/bg.total :
      active ? active.done/active.total : 0;
    launch.querySelector('span').textContent = active ?
      (bg?.phase === 'processing' ? 'Сохранение' : Math.floor(ratio*100)+'%') : 'Загрузки';
    if (dialog.open) updatePanel();
  }
  addEventListener('panel:transfer',transferProgress);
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
