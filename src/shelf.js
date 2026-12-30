import { volumeGroups } from './profile.js';
import { $, $$, make } from './dom.js';
import { artwork, group, localTab, options, persist, render, russian, series, state } from './app.js';
import { arcTree } from './arcs.js';
import { arcReadingOrder } from './arc-view.js';
import { bestCopy, chaptersByBook, libraryIssues, mediaType, mostRecent, shelfVolumes, volumeFor, wholeBookForIssue } from './editions.js';

// The same issue can be present in several editions. Keep one card and point
// to the preferred local copy without changing the user's Marvel collection.
let savedOnly = false;
function clearSavedFilter() { savedOnly = false; }
window.smartReadingOrder = () => {
  if (series === localTab) return arcTree(libraryIssues()).books;
  if (arcReadingOrder()) return arcReadingOrder();
  return state.books.filter(book => bestCopy(book.id))
    .sort((a,b) => (a.position ?? Infinity) - (b.position ?? Infinity));
};
window.smartIsRead = issue => {
  const id = String(issue.id);
  return !!(wholeBookForIssue(id) ?? state.books.find(book => book.id === id) ?? state.issueMarks?.[id])?.read;
};
const volumeFocus = new Map();
function shelfRecord(issue, records) {
  const id = String(issue.id);
  const linked = records ? records.get(id) : state.books.find(b => b.id === id);
  if (linked) return linked;
  // Синхронизация может обновить том даже при открытом меню выпуска.
  // Читаем и меняем только нужное поле в томе, не копируя устаревшие отметки.
  const book = wholeBookForIssue(id);
  if (book) return {...issue,id,localIssue:true,cover:book.cover,
    get read() { return book.read; }, set read(value) { book.read = value; },
    get fav() { return book.fav; }, set fav(value) { book.fav = value; },
    get opened() { return book.opened; }, set opened(value) { book.opened = value; }
  };
  const source = bestCopy(id);
  return {...issue, id, localIssue:true, cover:source?.book.cover,
    ...state.issueMarks?.[id]};
}
function openShelfIssue(issue) {
  options(shelfRecord(issue));
}
function rememberIssue(book) {
  if (!book.localIssue || wholeBookForIssue(book.id)) return;
  const {fav,read,opened} = book;
  (state.issueMarks ??= {})[book.id] = {fav:!!fav,read:!!read,opened:opened || 0};
}
function issueNumber(issue) {
  return String(issue.no ?? issue.title.match(/[#№]\s*(\d+(?:[.,]\d+)?)/)?.[1] ?? '').replace(
    ',',
    '.',
  );
}
function shelfArt(issue,copy,arcCover = false) {
  const parent = copy.book;
  const offline = window.PanelDownloads?.offline;
  const chapter = issue.localIssue && issue.id.startsWith('local-') &&
    (copy.page !== 1 || copy.last !== parent.pages);
  const cover = chapter ? 'chapters/' + parent.id + '-' + copy.page + '.jpg' : issue.cover;
  const useVolume = !cover || cover === parent.cover || (offline && (chapter || /^https:/i.test(cover)));
  const frame = artwork(useVolume ? parent : {...issue,cover});
  const number = issueNumber(issue);
  const badge = () => {
    if (!arcCover && number && !frame.querySelector('.issueNo')) frame.append(make('span','issueNo','№' + number));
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
  const number = (volumeGroups.find(ids => ids.includes(book.id)) || []).indexOf(book.id) + 1;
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
function searchText(value) {
  // Сохраняем десятичную точку, чтобы 34.2 и 342 оставались разными номерами.
  return String(value)
    .normalize()
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/(\d),(?=\d)/g, '$1.')
    .replace(/[^\p{L}\p{N}.]+|(?<!\d)\.|\.(?!\d)/gu, '');
}
function searchMatcher(query) {
  if (!query.trim()) return () => true;
  const numbers = [];
  const terms = [];
  for (const word of query
    .replace(/[#№]\s*(?=\d)/g, ' #')
    .trim()
    .split(/\s+/)) {
    if (/^#\d+([.,]\d+)?$/.test(word)) {
      numbers.push(word.slice(1).replace(',', '.'));
    } else {
      const fragment = searchText(word);
      if (fragment) terms.push({ word, fragment });
    }
  }
  return (issue, arcTitles = []) => {
    const number = issueNumber(issue);
    if (!numbers.every((expected) => number === expected)) return false;
    if (numbers.length && !terms.length) return true;
    const title = issue.title.toLowerCase();
    const aliases = russian.filter(([name,,prefix]) => prefix ?
      title.startsWith(name.toLowerCase()) : title.includes(name.toLowerCase())).map(([,word]) => word);
    const fields = [
      issue.title,
      issue.chapter,
      issue.year,
      issue.series,
      number,
      ...aliases,
      ...arcTitles,
    ].filter((value) => value != null);
    if (!terms.length) return fields.some((field) => String(field).includes(query.trim()));
    const text = fields.map(searchText);
    return terms.every(
      ({ word, fragment }) =>
        text.some((field) => field.includes(fragment)) ||
        (!issue.localIssue && String(issue.id) === word),
    );
  };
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
  const matches = searchMatcher(query);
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

export { clearSavedFilter, localBooksForShelf, searchMatcher, openShelfIssue, rememberIssue, savedOnly, shelfArt, shelfRecord, showResume, volumeFocus, volumeSummary };
