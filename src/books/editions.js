import { profile, volumeGroups } from '../app/profile.js';
import { wholeBookIds, issueOnlyIds, connectBookArcs } from '../arcs/book-arcs.js';
import { $ } from '../shared/dom.js';
import { renderContents } from './contents.tsx';
import { defaults, group, localBooks, validID } from '../app/app.js';
import { openShelfIssue } from '../library/shelf.js';

// Page numbers include covers. A volume without a verified start remains readable.
const { chapterStarts = {}, nextStory = {}, collectedEnds = {}, labels = {},
  extraChapters = {}, extraAliases: aliases = [] } = profile;
const volumes = (profile.volumes || []).map(volume => ({...volume}));
const volumeFor = new Map();
const pagesForIssue = new Map();
const chaptersByBook = new Map();
const extraAliases = new Map(aliases);
const shelfOrder = [...volumes.filter(v => v.index), ...volumes.filter(v => !v.index)];
const marvelURL = id => 'https://www.marvelcomicsapp.com/viewer/' + id;
const editionSlots = new Map();
const mediaType = id => editionSlots.get(id)?.labels.get(id) ??
  (issueOnlyIds.has(id) ? 'Выпуск' : labels[id] || 'Сборник');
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
    book.arc && !manual.has(book.id) && !Object.hasOwn(extraChapters,book.id)));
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
    const entries = wholeBookIds.has(book.id) ? [[1,book.title]] : extraChapters[book.id] || [];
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
function openChapter(dialog,opening = false) {
  return event => {
    const link = event.currentTarget;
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
}

function volumeLink(book,dialog,issueId) {
  const hint = volumeFor.get(book.id)?.copies.length > 1 ? ' · '+mediaType(book.id) : '';
  return {
    title:book.title+hint,
    onOpen() {
      dialog.close();
      showContents(book,issueId);
    }
  };
}

function editionActions(book,dialog) {
  const onRead = openChapter(dialog);
  if (book.local) {
    return {
      main:{
        label:book.opened ? 'Продолжить со стр. '+book.page : 'Читать с начала',
        href:'#read/'+book.id,
        volume:volumeFor.has(book.id) ? volumeLink(book,dialog) : undefined
      },
      download:window.PanelDownloads?.downloadAction(dialog,book),
      others:[],
      onRead
    };
  }
  const main = bestCopy(book.id);
  if (!main) return;
  const href = chapterURL(main);
  return {
    main:{
      label:href !== chapterURL(main,false) ? 'Продолжить выпуск' : 'Читать выпуск',
      href,
      volume:volumeFor.has(main.book.id) ? volumeLink(main.book,dialog,book.id) : undefined
    },
    download:window.PanelDownloads?.downloadAction(dialog,book,main),
    others:pagesForIssue.get(String(book.id)).filter(copy => copy !== main).map(copy => ({
      label:mediaType(copy.book.id)+' · стр. '+copy.page,
      href:chapterURL(copy,false),
      volume:volumeLink(copy.book,dialog,book.id)
    })),
    web:!book.localIssue && validID(String(book.id)) ? marvelURL(book.id) : undefined,
    onRead
  };
}

function showContents(book,focusIssueId) {
  const volume = volumeFor.get(book.id);
  const entries = chaptersByBook.get(book.id);
  if (!entries?.length || !volume) return;
  const dialog = $('#contents');
  const ids = volumeGroups.find(group => group.includes(book.id)) || [];
  const siblings = ids.map(id => localBooks.find(b => b.id === id && chaptersByBook.has(b.id))).filter(Boolean);
  const kind = volume.copies.length > 1 ? mediaType(book.id)+' · ' : '';
  const downloads = window.PanelDownloads;
  renderContents(dialog, {
    id:book.id,
    title:book.title,
    cover:book.cover,
    meta:kind+book.pages+' стр.'+(book.opened ? ' · '+Math.floor(100*book.page/book.pages)+'%' : ''),
    volumes:siblings.map(b => ({id:b.id,label:'Том '+(ids.indexOf(b.id)+1)+' из '+siblings.length})),
    onVolume:id => showContents(siblings.find(b => b.id === id)),
    copies:volume.copies.filter(other => other !== book).map(other => ({
      label:mediaType(other.id)+' · '+other.pages+' стр.',
      onChoose() {
        chooseCopy(other);
        showContents(other,focusIssueId);
      }
    })),
    start:{
      label:book.opened ? 'Продолжить со стр. '+book.page : 'Читать с начала',
      href:'#read/'+book.id,
      onRead:openChapter(dialog)
    },
    download:downloads?.downloadAction(dialog,book),
    chapters:entries.map(({issue,source}) => {
      const current = !!book.opened && book.page >= source.page && book.page <= source.last;
      // Открываем выбранное издание. Без сети возможна замена на сохранённое.
      const alt = downloads?.offline && bestCopy(issue.id);
      const usable = alt && downloads.saved(alt.book.id,alt.page,alt.last) &&
        !downloads.saved(book.id,source.page,source.last);
      return {
        title:issue.title,
        category:issue.localIssue && !issue.title.includes('#') ? 'Другие' : issue.series,
        current,
        focused:issue.id === focusIssueId,
        href:chapterURL(usable ? alt : source,false),
        detail:usable ? 'Скачано · '+mediaType(alt.book.id)
          : (current ? 'Сейчас · ' : '')+'стр. '+source.page+'–'+source.last,
        download:downloads?.downloadAction(dialog,issue,source),
        onOptions() {
          dialog.close();
          openShelfIssue(issue);
        }
      };
    }),
    onChapter:openChapter(dialog,true),
    onClose:() => dialog.close()
  });
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  // В одном томе несколько глав могут ссылаться на один выпуск.
  const matches = dialog.querySelectorAll('.focusIssue');
  const focus = matches[matches.length - 1];
  if (focus && focus.getBoundingClientRect().bottom > dialog.getBoundingClientRect().bottom - 12) {
    // Keep the selected issue between its neighbours without scrolling the shelf behind the dialog.
    const header = dialog.querySelector('.row').offsetHeight;
    dialog.scrollTop = focus.offsetTop - header - (dialog.clientHeight-header-focus.offsetHeight)/2;
  }
}

export { bestCopy, chapterURL, chaptersByBook, chooseCopy, connectEditions, editionActions, editionSlots, issuesInBook, libraryIssues, marvelURL, mediaType, mostRecent, pagesForIssue, preferredBook, shelfVolumes, showContents, volumeFor, wholeBookForIssue };
