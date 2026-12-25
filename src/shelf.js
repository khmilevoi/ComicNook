import { $, $$, make } from './dom.js';
import { artwork, group, localTab, options, persist, render, russian, series, state } from './app.js';
import { arcTree } from './arcs.js';
import { bestCopy, chaptersByBook, libraryIssues, mediaType, mostRecent, shelfVolumes, volumeFor } from './editions.js';

// The same issue can be present in several editions. Keep one card and point
// to the preferred local copy without changing the user's Marvel collection.
let savedOnly = false;
function clearSavedFilter() { savedOnly = false; }
window.smartReadingOrder = () => {
  if (series === localTab) return arcTree(libraryIssues()).books;
  return state.books.filter(book => bestCopy(book.id))
    .sort((a,b) => (a.position ?? Infinity) - (b.position ?? Infinity));
};
window.smartIsRead = issue => {
  const id = String(issue.id);
  return !!(state.books.find(book => book.id === id) ?? state.issueMarks?.[id])?.read;
};
const volumeFocus = new Map();
function shelfRecord(issue, records) {
  const id = String(issue.id);
  const linked = records ? records.get(id) : state.books.find(b => b.id === id);
  if (linked) return linked;
  const source = bestCopy(id);
  return {...issue, id, localIssue:true, cover:source?.book.cover,
    ...state.issueMarks?.[id]};
}
function openShelfIssue(issue) {
  options(shelfRecord(issue));
}
function rememberIssue(book) {
  if (!book.localIssue) return;
  const {fav,read,opened} = book;
  (state.issueMarks ??= {})[book.id] = {fav:!!fav,read:!!read,opened:opened || 0};
}
function issueNumber(issue) {
  return String(issue.no ?? issue.title.match(/[#№]\s*(\d+(?:\.\d+)?)/)?.[1] ?? '');
}
function shelfArt(issue,copy) {
  const parent = copy.book;
  const offline = window.PanelDownloads?.offline;
  const chapter = issue.localIssue && issue.id.startsWith('local-');
  const cover = chapter ? 'chapters/' + parent.id + '-' + copy.page + '.jpg' : issue.cover;
  const useVolume = !cover || cover === parent.cover || (offline && (chapter || /^https:/i.test(cover)));
  const frame = artwork(useVolume ? parent : {...issue,cover});
  const number = issueNumber(issue);
  const badge = () => {
    if (number && !frame.querySelector('.issueNo')) frame.append(make('span','issueNo','№' + number));
  };
  if (useVolume || chapter) badge();
  if (!useVolume) {
    const img = frame.querySelector('img');
    const fallback = img.onerror;
    img.onerror = () => {
      img.onerror = fallback;
      img.src = parent.cover;
      badge();
    };
  }
  return frame;
}
const issueWord = new Intl.PluralRules('ru');
function volumeSummary(book,volume) {
  const count = volume?.issues.length;
  const pages = book.opened ? 'Стр. ' + book.page + ' из ' + book.pages : book.pages + '\u00a0стр.';
  if (!count) return pages;
  const word = {one:'выпуск',few:'выпуска'}[issueWord.select(count)] || 'выпусков';
  return count + '\u00a0' + word + ' · ' + pages;
}
function showResume(book) {
  const chapter = chaptersByBook.get(book.id)?.find(({source}) =>
    book.page >= source.page && book.page <= source.last);
  const number = /^(?:hickman-avengers-|new-avengers-vol-)(\d+)$/.exec(book.id)?.[1];
  const title = chapter?.issue.title || (number ? mediaType(book.id) : book.title);
  const label = number && chapter ? 'Том ' + number : 'Продолжить';
  const position = 'Стр. ' + book.page + ' из ' + book.pages;
  const resume = $('#resume');
  resume.href = '#read/' + book.id + (chapter && state.shelfMode === 'issues' ? '/' + book.page : '');
  resume.setAttribute('aria-label','Продолжить · ' + title + ' · ' + book.title + ' · ' + position);
  resume.querySelector('img').src = book.cover;
  resume.querySelector('strong').textContent = title;
  resume.querySelector('span').textContent = label + ' · ' + position;
}
function savedVolume(book) {
  return !!window.PanelDownloads?.saved(book.id,1,book.pages);
}
function savedIssue(issue) {
  const copy = bestCopy(issue.id);
  return !!copy && !!window.PanelDownloads?.saved(copy.book.id,copy.page,copy.last);
}
function localMatch(issue,query) {
  const aliases = russian.filter(([re]) => re.test(issue.title)).map(([,word]) => word);
  const number = issueNumber(issue);
  const text = [issue.title,issue.chapter,issue.year,issue.series,...aliases].join(' ').toLowerCase();
  const normalized = query.replace(/(\d),(\d)/g,'$1.$2').replace(/[#№]\s*(?=\d)/g,'#');
  return normalized.split(/\s+/).every(word => {
    if (/^#\d+(\.\d+)?$/.test(word)) return number === word.slice(1);
    if (/^\d+(\.\d+)?$/.test(word) && number) {
      return word === number || word === String(issue.year) || word === String(issue.id);
    }
    return text.includes(word) || (!issue.localIssue && issue.id === word);
  });
}
function localBooksForShelf(query,issues) {
  const records = new Map(state.books.map(book => [book.id,book]));
  let volumes = shelfVolumes();
  let singles = libraryIssues().map(issue => shelfRecord(issue,records));
  if (savedOnly) {
    volumes = volumes.map(book => {
      const files = volumeFor.get(book.id)?.copies || [book];
      return mostRecent(files.filter(b => savedVolume(b) && (group === 'all' || b[group])));
    }).filter(Boolean);
    singles = singles.filter(savedIssue);
  }
  const eligible = book => group === 'all' || book[group];
  const matches = book => !query || localMatch(book,query);
  singles = singles.filter(book => eligible(book) && matches(book));
  volumeFocus.clear();
  volumes = volumes.filter(book => {
    if (!eligible(book)) return false;
    if (matches(book)) return true;
    const target = volumeFor.get(book.id)?.issues.find(issue => matches(records.get(String(issue.id)) || issue));
    if (target) volumeFocus.set(book.id,target.id);
    return !!target;
  });
  for (const [mode,books] of [['volumes',volumes],['issues',singles]]) {
    const btn = document.querySelector('[data-mode="' + mode + '"]');
    btn.setAttribute('aria-pressed',mode === (issues ? 'issues' : 'volumes'));
    btn.querySelector('span').textContent = books.length;
  }
  $('#savedOnly').setAttribute('aria-pressed',savedOnly);
  return issues ? singles : volumes;
}

$$('#localShelf [data-mode]').forEach(button => button.onclick = () => {
  state.shelfMode = button.dataset.mode;
  state.arcShelf = true;
  persist(false);
  render();
});
$('#savedOnly').onclick = () => { savedOnly = !savedOnly; render(); };
window.addEventListener('panel:downloads',() => {
  if (series === localTab && $('#reader').hidden) render();
});

export { clearSavedFilter, localBooksForShelf, openShelfIssue, rememberIssue, savedOnly, shelfArt, shelfRecord, showResume, volumeFocus, volumeSummary };
