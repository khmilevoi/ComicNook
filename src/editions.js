import { extraChapters } from './extra-chapters.js';
import { wholeBookIds, issueOnlyIds, connectBookArcs } from './book-arcs.js';
import { $, icon, make } from './dom.js';
import { byName, defaults, group, localBooks, validID } from './app.js';
import { openShelfIssue } from './shelf.js';

// Values are one-based positions in these specific files, including their front matter.
// An edition without a verified page is still readable as a volume.
const chapterStarts = {
  'new-avengers-vol-1': [6,28,53,75,95,116,137,159,180,206,231,255],
  'new-avengers-vol-2': [6,26,45,66,87,108,129,150,171,192,213],
  // The last two chapters share a section heading. Their starts follow the scene breaks.
  'secret-wars-tpb': [4,41,86,109,130,151,178,201,221],
  'secret-wars': [4,41,86,109,130,151,178,201,221],
  'secret-wars-journal': [120,142,166,187]
};
// Do not resume a numbered issue in the following bonus story.
const nextStory = {
  'hickman-avengers-1':250,'hickman-avengers-2':292,
  'hickman-avengers-3':452,'hickman-avengers-4':487,'hickman-avengers-5':482,
  'battleworld-2025-tpb':114,
  'new-avengers-vol-1':278,'new-avengers-vol-2':236,
  'secret-wars-tpb':257,'secret-wars':256,'secret-wars-journal':208
};
const volumes = [
  {series:'New Avengers',first:1,last:12,caption:'Выпуски № 1–12',files:['new-avengers-vol-1']},
  {series:'New Avengers',first:13,last:23,caption:'Выпуски № 13–23',files:['new-avengers-vol-2']},
  {series:'Secret Wars',first:1,last:9,caption:'№ 1–9 · 2 издания',files:['secret-wars-tpb','secret-wars']},
  {series:'Secret Wars: Battleworld',first:1,last:4,caption:'Battleworld № 1–4',files:['secret-wars-journal']}
];
// The Hickman trades interleave several series. These page numbers refer to
// the exact copies on this server, not to the order in the Marvel catalogue.
const collectedPages = {
  'hickman-avengers-1': {
    Avengers: {1:5,2:29,3:50,4:144,5:166},
    'New Avengers': {1:74,2:97,3:122,4:187,5:208,6:229}
  },
  'hickman-avengers-2': {
    Avengers: {6:4,7:26,8:48,9:69,10:91,11:114,12:136,13:158,14:204,15:226,16:248,17:270},
    'New Avengers': {7:181}
  },
  'hickman-avengers-3': {
    Avengers: {18:101,19:174,20:224,21:273,22:342,23:363},
    'New Avengers': {8:57,9:78,10:151,11:297,12:431},
    Infinity: {1:6,2:123,3:198,4:248,5:319,6:385}
  },
  'hickman-avengers-4': {
    Avengers: {24:4,25:99,26:120,27:141,28:163,29:188,30:216,31:234,32:254,33:275,34:296},
    'New Avengers': {13:37,14:59,15:78,16:317,17:338,18:359,19:380,20:401,21:422,22:443,23:464}
  },
  'hickman-avengers-5': {
    Avengers: {35:4,36:69,37:111,38:157,39:199,40:239,41:287,42:329,43:424,44:445},
    'New Avengers': {24:37,25:90,26:136,27:178,28:220,29:266,30:308,31:349,32:370,33:393}
  },
  'avengers-world': {Avengers: {'34.1':301,'34.2':373}},
  'battleworld-2025-tpb': {Battleworld: {1:6,2:30,3:51,4:72,5:94}}
};
// Avengers World also contains issues outside this reading order. Stop
// resuming at the end of each special, even if the next link is much later.
const collectedEnds = {
  'avengers-world': {301:331,373:403}
};
const collectedLabels = {
  'avengers-world':'Avengers World',
  'battleworld-2025-tpb':'Battleworld (2025)',
  ...Object.fromEntries([1,2,3,4,5].map(n => ['hickman-avengers-'+n, 'Avengers · Том ' + n]))
};
for (const [id, index] of Object.entries(collectedPages)) {
  volumes.push({files:[id],index,caption:'Оглавление'});
}
const volumeFor = new Map();
const pagesForIssue = new Map();
const chaptersByBook = new Map();
const chapterExtras = typeof extraChapters === 'undefined' ? {} : extraChapters;
// Alias only verified physical copies. Identical titles alone need not mean
// the same story, especially when series are relaunched under the same name.
const extraAliases = new Map([
  ['local-secret-wars-tpb-257','local-secret-wars-256']
]);
const shelfOrder = [...volumes.filter(v => v.index), ...volumes.filter(v => !v.index)];
const marvelURL = id => 'https://www.marvelcomicsapp.com/viewer/' + id;
const editionSlots = new Map();
const mediaType = id => editionSlots.get(id)?.labels.get(id) ?? (issueOnlyIds.has(id) ? 'Выпуск' : collectedLabels[id] ?? ({
  'secret-wars':'PDF','secret-wars-tpb':'CBR',
  'new-avengers-vol-1':'New Avengers · Том 1',
  'new-avengers-vol-2':'New Avengers · Том 2'
}[id] || 'Сборник'));
const mostRecent = books => books.reduce((a,b) => !a || b.opened > a.opened ? b : a, null);

// Каждое издание хранит собственные страницы, закладку и отметки. В очередь
// и на полку попадает ровно один вариант каждой позиции в арке.
function selectedCopy(slot,filter = 'all') {
  const matches = slot.copies.filter(book => filter === 'all' || book[filter]);
  const copies = matches.length ? matches : slot.copies;
  const chosen = copies.find(book => book.id === slot.selected);
  const downloads = globalThis.PanelDownloads;
  if (chosen && (!downloads?.offline || downloads.saved(chosen.id,1,chosen.pages))) return chosen;
  return preferredBook(copies);
}

function chooseCopy(book) {
  const slot = editionSlots.get(book.id);
  if (!slot || slot.selected === book.id) return;
  slot.selected = book.id;
  try { localStorage.setItem(slot.key,book.id); } catch {}
  window.dispatchEvent(new Event('panel:arcs'));
  window.PanelSmart?.refresh();
}

function connectEditions() {
  volumeFor.clear();
  pagesForIssue.clear();
  chaptersByBook.clear();
  editionSlots.clear();
  const manual = new Set(volumes.flatMap(volume => volume.files));
  const alternatives = connectBookArcs(localBooks.filter(book =>
    book.arc && !manual.has(book.id) && !Object.hasOwn(chapterExtras,book.id)));
  for (const {key,copies} of alternatives) {
    const labels = new Map(copies.map(book => [book.id,book.arc.edition || book.title]));
    const slot = {key:'panel-edition-v1:'+key,copies,labels};
    try { slot.selected = localStorage.getItem(slot.key); } catch {}
    for (const book of copies) editionSlots.set(book.id,slot);
  }
  for (const volume of volumes) {
    volume.copies = volume.files.map(id => localBooks.find(b => b.id === id)).filter(Boolean);
    if (!volume.copies.length) continue;
    if (volume.index) {
      const book = volume.copies[0];
      const start = issue => volume.index[issue.series]?.[String(issue.no)];
      const chapters = defaults.filter(issue => Number.isInteger(start(issue)) &&
        start(issue) >= 1 && start(issue) <= book.pages).sort((a,b) => start(a)-start(b));
      if (!chapters.length) {
        volume.copies = [];
        continue;
      }
      volumeFor.set(book.id,volume);
      volume.issues = chapters;
      volume.caption = 'Оглавление · ' + chapters.length;
      chapters.forEach((issue,i) => {
        const key = String(issue.id);
        const page = start(issue);
        const next = i+1 < chapters.length ? start(chapters[i+1]) : nextStory[book.id] || book.pages+1;
        const last = Math.min(book.pages, collectedEnds[book.id]?.[page] ?? next-1);
        if (!pagesForIssue.has(key)) pagesForIssue.set(key,[]);
        pagesForIssue.get(key).push({book,page,last});
      });
      continue;
    }
    volume.issues = defaults.filter(b => b.series === volume.series && b.no >= volume.first &&
      b.no <= volume.last && Number.isInteger(Number(b.no))).sort((a,b) => a.no - b.no);
    for (const book of volume.copies) {
      volumeFor.set(book.id,volume);
      const positions = chapterStarts[book.id] || [];
      for (const issue of volume.issues) {
        const index = issue.no - volume.first;
        const page = positions[index];
        const last = (positions[index+1] || nextStory[book.id] || book.pages+1)-1;
        if (!Number.isInteger(page) || page < 1 || page > last || last > book.pages) continue;
        const key = String(issue.id);
        if (!pagesForIssue.has(key)) pagesForIssue.set(key,[]);
        pagesForIssue.get(key).push({book, page, last});
      }
    }
  }
  // Build each copy's table independently of the shared guide.
  const extras = new Map();
  for (const book of localBooks) {
    const volume = volumeFor.get(book.id);
    const chapters = (volume?.issues || []).flatMap(issue => {
      const source = pagesForIssue.get(String(issue.id))?.find(s => s.book === book);
      return source ? [{issue,source}] : [];
    });
    const entries = wholeBookIds.has(book.id) ? [[1,book.title]] : chapterExtras[book.id] || [];
    for (const [page,title,end] of entries) {
      if (!Number.isInteger(page) || page < 1 || page > book.pages || !title ||
          chapters.some(c => c.source.page === page) ||
          (end != null && (!Number.isInteger(end) || end < page))) continue;
      const physical = 'local-'+book.id+'-'+page;
      const id = extraAliases.get(physical) || physical;
      const issue = extras.get(id) || {id,title,series:title.split('#')[0].trim(),localIssue:true};
      extras.set(id,issue);
      const source = {book,page,last:Math.min(end ?? book.pages,book.pages)};
      if (!pagesForIssue.has(id)) pagesForIssue.set(id,[]);
      const copies = pagesForIssue.get(id);
      if (volume?.files[0] === book.id) copies.unshift(source);
      else copies.push(source);
      chapters.push({issue,source});
    }
    if (!chapters.length) continue;
    chapters.sort((a,b) => a.source.page-b.source.page);
    for (let i=1;i<chapters.length;i++) {
      const previous = chapters[i-1].source;
      previous.last = Math.min(previous.last,chapters[i].source.page-1);
    }
    chaptersByBook.set(book.id,chapters);
    if (issueOnlyIds.has(book.id)) continue;
    const issues = issuesInBook(book);
    const caption = volume?.series && !issues.some(i => i.localIssue) ?
      volume.caption : 'Оглавление · '+chapters.length;
    const copies = editionSlots.get(book.id)?.copies || [book];
    volumeFor.set(book.id,{files:copies.map(copy => copy.id),copies,...volume,issues,caption});
  }
}

function issuesInBook(book) {
  return (chaptersByBook.get(book.id) || []).map(c => c.issue);
}
function standaloneBooks() {
  const grouped = new Set(shelfOrder.flatMap(v => v.copies || []));
  return localBooks.filter(book => !grouped.has(book));
}
function libraryIssues() {
  const unique = new Map();
  const add = book => {
    const slot = editionSlots.get(book.id);
    if (slot && selectedCopy(slot) !== book) return;
    for (const issue of issuesInBook(book)) unique.set(String(issue.id),issue);
  };
  for (const volume of shelfOrder) volume.copies?.forEach(add);
  standaloneBooks().forEach(add);
  return [...unique.values()];
}
function preferredBook(books) {
  const downloads = globalThis.PanelDownloads;
  const saved = books.filter(b => downloads?.saved(b.id,1,b.pages));
  if (saved.length) return mostRecent(saved);
  const pending = books.filter(b => downloads?.pending?.(b.id,1,b.pages));
  return mostRecent(pending.length ? pending : books);
}
function shelfVolumes() {
  const preferred = [];
  // Show the new collections first without changing the default copy for a shared issue.
  for (const volume of shelfOrder) {
    if (!volume.copies?.length) continue;
    const matches = volume.copies.filter(b => group === 'all' || b[group]);
    const book = preferredBook(matches.length ? matches : volume.copies);
    book.position = preferred.length - volumes.length;
    preferred.push(book);
  }
  // Не скрываем единственную карточку, если выпуск не удалось сопоставить.
  return [...preferred,...standaloneBooks().filter(book => {
    const slot = editionSlots.get(book.id);
    if (slot && selectedCopy(slot,group) !== book) return false;
    return !issueOnlyIds.has(book.id) || !chaptersByBook.has(book.id);
  })];
}

function bestCopy(id) {
  const entries = pagesForIssue.get(String(id));
  if (!entries) return null;
  if (globalThis.PanelDownloads) {
    const available = entries.filter(c => globalThis.PanelDownloads.saved(c.book.id,c.page,c.last));
    if (available.length) {
      const current = mostRecent(available.map(c => c.book));
      return available.find(c => c.book === current);
    }
  }
  const preferred = mostRecent(entries.map(c => c.book));
  return entries.find(c => c.book === preferred);
}
function wholeBookForIssue(id) {
  const book = pagesForIssue.get(String(id))?.[0]?.book;
  return book && wholeBookIds.has(book.id) ? book : null;
}
function chapterURL({book,page,last}, resume = true) {
  const n = resume && book.opened && book.page >= page && book.page <= last ? book.page : page;
  return '#read/' + book.id + '/' + n;
}
// Switching issues in the open reader must not leave the old page in Back history.
function openChapter(link,dialog,opening = false) {
  link.onclick = event => {
    dialog.close();
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (opening) {
      // The first page may also be the bookmark. Preserve the explicit
      // request to start this issue even when the URL is already current.
      event.preventDefault();
      window.dispatchEvent(new CustomEvent('panel:open-chapter',{detail:{href:link.href}}));
    } else if (!$('#reader').hidden) {
      event.preventDefault();
      history.replaceState(history.state,'',link.href);
      window.dispatchEvent(new Event('panel:reopen'));
    }
  };
  return link;
}

function sourceLink(label,href,dialog) {
  const link = make('a','action localChoice');
  link.append(icon('pages'),label);
  link.href = href;
  return openChapter(link,dialog);
}

function alternateMenu() {
  const box = make('details','altEditions');
  const summary = make('summary');
  summary.append(icon('lines'),'Другие издания');
  box.append(summary);
  return box;
}

function volumeLink(book,dialog,issueId) {
  const button = make('button','action inVolume');
  const text = make('span','','Оглавление');
  const hint = volumeFor.get(book.id)?.copies.length > 1 ? ' · '+mediaType(book.id) : '';
  text.append(make('small','',book.title+hint));
  button.append(icon('lines'),text,icon('next'));
  button.onclick = () => {
    dialog.close();
    showContents(book,issueId);
  };
  return button;
}

function editionActions(book,dialog) {
  const area = $('.choiceLinks');
  area.replaceChildren();
  if (book.local) {
    area.append(sourceLink(book.opened ? 'Продолжить со стр. '+book.page : 'Читать с начала',
      '#read/'+book.id,dialog));
    window.PanelDownloads?.action(area,dialog,book);
    if (volumeFor.has(book.id)) area.append(volumeLink(book,dialog));
    return;
  }
  const main = bestCopy(book.id);
  if (!main) return;
  const href = chapterURL(main);
  const resume = href !== chapterURL(main,false);
  area.append(sourceLink(resume ? 'Продолжить выпуск' : 'Читать выпуск',href,dialog));
  window.PanelDownloads?.action(area,dialog,book,main);
  if (volumeFor.has(main.book.id)) area.append(volumeLink(main.book,dialog,book.id));
  const others = pagesForIssue.get(String(book.id)).filter(copy => copy !== main);
  if (others.length) {
    const menu = alternateMenu();
    for (const copy of others) {
      const label = mediaType(copy.book.id)+' · стр. '+copy.page;
      menu.append(sourceLink(label,chapterURL(copy,false),dialog),volumeLink(copy.book,dialog,book.id));
    }
    area.append(menu);
  }
  if (!book.localIssue && validID(String(book.id))) {
    const web = make('a','action');
    web.append(icon('next'),'Открыть в Marvel');
    web.href = marvelURL(book.id);
    web.onclick = () => dialog.close();
    area.append(web);
  }
}

function volumePicker(book) {
  const select = $('#volumePicker');
  const match = /^(hickman-avengers-|new-avengers-vol-)\d+$/.exec(book.id);
  const siblings = match ? localBooks.filter(b => b.id.startsWith(match[1]) && chaptersByBook.has(b.id))
    .sort((a,b) => byName.compare(a.id,b.id)) : [];
  select.hidden = siblings.length < 2;
  select.replaceChildren(...siblings.map(b => {
    const number = b.id.slice(match[1].length);
    return new Option('Том '+number+' из '+siblings.length,b.id,false,b === book);
  }));
  select.onchange = () => showContents(siblings.find(b => b.id === select.value));
}
function showContents(book,focusIssueId) {
  const volume = volumeFor.get(book.id);
  const entries = chaptersByBook.get(book.id);
  if (!entries?.length || !volume) return;
  const dialog = $('#contents');
  const copies = $('#copies');
  copies.replaceChildren();
  volumePicker(book);
  $('#volumeTitle').textContent = book.title;
  $('.volumeInfo img').src = book.cover;
  const kind = volume.copies.length > 1 ? mediaType(book.id)+' · ' : '';
  $('#volumeMeta').textContent = kind+book.pages+' стр.'+(book.opened
    ? ' · '+Math.floor(100*book.page/book.pages)+'%' : '');
  if (volume.copies.length > 1) {
    const menu = alternateMenu();
    for (const other of volume.copies.filter(c => c !== book)) {
      const btn = make('button','action',mediaType(other.id)+' · '+other.pages+' стр.');
      btn.onclick = () => {
        chooseCopy(other);
        showContents(other,focusIssueId);
      };
      menu.append(btn);
    }
    copies.append(menu);
  }
  const open = $('.volumeStart');
  open.href = '#read/'+book.id;
  openChapter(open,dialog);
  open.replaceChildren(icon('pages'),book.opened ? 'Продолжить со стр. '+book.page : 'Читать с начала');
  const tools = $('.volumeTools');
  tools.querySelector('.getCopy')?.remove();
  window.PanelDownloads?.action(tools,dialog,book,null,true);

  const filters = $('#chapterFilters');
  const chapters = $('#chapters');
  filters.replaceChildren();
  chapters.replaceChildren();
  const category = issue => issue.localIssue && !issue.title.includes('#') ? 'Другие' : issue.series;
  const names = new Set(entries.map(({issue}) => category(issue)));
  const rows = [];
  let focus;
  for (const [index,{issue,source}] of entries.entries()) {
    const current = book.opened && book.page >= source.page && book.page <= source.last;
    const row = make('div','chapter');
    if (current) row.setAttribute('aria-current','page');
    if (issue.id === focusIssueId) {
      focus = row;
      row.classList.add('focusIssue');
    }
    const link = make('a');
    const name = make('span','',issue.title);
    const range = 'стр. '+source.page+'–'+source.last;
    name.append(make('small','',current ? 'Сейчас · '+range : range));
    link.append(make('span','seq',String(index+1).padStart(2,'0')),name);
    // Always open this edition from its own contents, except for an offline
    // reader who saved the same issue in a different collection.
    const alt = window.PanelDownloads?.offline && bestCopy(issue.id);
    const usable = alt && window.PanelDownloads.saved(alt.book.id,alt.page,alt.last) &&
      !window.PanelDownloads.saved(book.id,source.page,source.last);
    link.href = chapterURL(usable ? alt : source,false);
    if (usable) name.lastChild.textContent = 'Скачано · '+mediaType(alt.book.id);
    openChapter(link,dialog,true);
    row.append(link);
    window.PanelDownloads?.action(row,dialog,issue,source,true);
    const options = make('button','chapterOptions');
    options.setAttribute('aria-label','Действия · '+issue.title);
    options.setAttribute('aria-haspopup','dialog');
    options.append(icon('dots'));
    options.onclick = () => { dialog.close(); openShelfIssue(issue); };
    row.append(options);
    rows.push(row);
    chapters.append(row);
  }
  const counter = $('#chapterCount');
  counter.textContent = entries.length+' '+chapterWord(entries.length);
  if (names.size > 1) {
    const categories = [...names].filter(name => name !== 'Другие');
    if (names.has('Другие')) categories.push('Другие');
    for (const series of ['',...categories]) {
      const btn = make('button','',series || 'Все');
      btn.setAttribute('aria-pressed',!series);
      btn.onclick = () => {
        for (const child of filters.children) child.setAttribute('aria-pressed',child === btn);
        rows.forEach((row,i) => { row.hidden = !!series && category(entries[i].issue) !== series; });
        const count = rows.filter(row => !row.hidden).length;
        counter.textContent = count+' '+chapterWord(count);
        btn.scrollIntoView({block:'nearest',inline:'nearest'});
      };
      filters.append(btn);
    }
  }
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = filters.scrollLeft = 0;
  if (focus && focus.getBoundingClientRect().bottom > dialog.getBoundingClientRect().bottom - 12) {
    // Keep the selected issue between its neighbours without scrolling the shelf behind the dialog.
    const header = dialog.querySelector('.row').offsetHeight;
    dialog.scrollTop = focus.offsetTop - header - (dialog.clientHeight-header-focus.offsetHeight)/2;
  }
}
function chapterWord(n) {
  return n%10 === 1 && n%100 !== 11 ? 'глава' :
    n%10 >= 2 && n%10 <= 4 && (n%100 < 12 || n%100 > 14) ? 'главы' : 'глав';
}

export { bestCopy, chapterURL, chaptersByBook, chooseCopy, connectEditions, editionActions, editionSlots, issuesInBook, libraryIssues, marvelURL, mediaType, mostRecent, pagesForIssue, preferredBook, shelfVolumes, showContents, volumeFor, wholeBookForIssue };
