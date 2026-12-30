const {scriptSource} = require('../../tools/script-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');

const {exampleProfile} = require('../helpers/profile.cjs');
const sizes = {'orbit-vol-1':303, 'mixed-1':160, comet:60, 'comet-alt':70,
  specials:113, tides:50, elara:42};
const code = ['app/profile','arcs/book-arcs','books/editions'].map(scriptSource).join('\n;\n');

function library(context = {}) {
  const localBooks = Object.entries(sizes).map(([id,pages]) => ({id,pages,opened:0,page:1}));
  const downloads = scriptSource('downloads/downloads');
  const fixture = {...exampleProfile(),extraChapters:context.extraChapters || {}};
  const source = code.replace('/* LIBRARY_PROFILE */{}', () => JSON.stringify(fixture));
  return runInNewContext(source + '\n;\n' + downloads + `
    const defaults = profile.defaults;
    connectEditions();
    ({defaults,localBooks,pagesForIssue,shelfVolumes,bestCopy,chapterURL,connectEditions,
      libraryIssues,issuesInBook,volumeFor,chaptersByBook,downloadGroups,issueChoice,copySummary,overlappingIssues});
  `, {localBooks,group:'all',window:{},...context});
}

test('all 22 issues have distinct local sources and each volume appears once', () => {
  const {defaults,localBooks,pagesForIssue,shelfVolumes,connectEditions} = library();
  connectEditions(); // Reloading the catalog must not append duplicate links.
  assert.equal(defaults.length,22);
  assert.equal(new Set(defaults.map(issue => issue.id)).size,22);
  assert.equal(pagesForIssue.size,22);
  assert.equal(localBooks.length,7);
  const shelf = shelfVolumes();
  assert.equal(shelf.length,6);
  assert.equal(new Set(shelf.map(book => book.id)).size,6);
  let alternatives = 0;
  for (const {id,series,no,title} of defaults) {
    const copies = pagesForIssue.get(id);
    const count = series === 'Comet' || (series === 'Orbit' && no <= 3) ? 2 : 1;
    assert.equal(copies?.length,count,title);
    assert.equal(new Set(copies.map(c => c.book.id)).size,count,title);
    if (count === 2) alternatives++;
  }
  assert.equal(alternatives,6);
});

test('chapters do not overlap and resume only within their own inclusive bounds', () => {
  const {pagesForIssue,chapterURL} = library();
  const lastByBook = new Map();
  const chapters = [...pagesForIssue.values()].flat().sort((a,b) => a.page-b.page);
  for (const entry of chapters) {
    const {book,page,last} = entry;
    assert.ok(Number.isInteger(page) && Number.isInteger(last));
    assert.ok(page > (lastByBook.get(book.id) ?? 0) && page <= last && last <= book.pages,book.id);
    lastByBook.set(book.id,last);
    const url = n => '#read/'+book.id+'/'+n;
    book.opened = 1;
    for (const n of [page-1,page,page+1,last,last+1]) {
      book.page = n;
      assert.equal(chapterURL(entry),url(n >= page && n <= last ? n : page));
      assert.equal(chapterURL(entry,false),url(page));
    }
  }
  assert.equal(lastByBook.size,6);
});

test('alternative editions follow the most recently opened copy', () => {
  const {defaults,pagesForIssue,bestCopy} = library();
  for (const {id} of defaults) {
    const [first,other] = pagesForIssue.get(id);
    if (!other) continue;
    first.book.opened = other.book.opened = 0;
    assert.equal(bestCopy(id),first);
    other.book.opened = 1;
    assert.equal(bestCopy(id),other);
    first.book.opened = 2;
    assert.equal(bestCopy(id),first);
  }
});

test('Specials skip unrelated chapters and a volume omits the appendix', () => {
  const {defaults,bestCopy} = library();
  const series = defaults.filter(i => i.series === 'Polaris');
  const at = series.findIndex(i => i.no === 34);
  for (const [offset,no,page,last] of [[1,34.1,32,45],[2,34.2,70,84]]) {
    const issue = series[at+offset];
    assert.equal(Number(issue.no),no);
    const copy = bestCopy(issue.id);
    assert.deepEqual([copy.book.id,copy.page,copy.last],['specials',page,last]);
  }
  const issue = defaults.find(i => i.series === 'Tides' && i.no === 4);
  const copy = bestCopy(issue.id);
  assert.deepEqual([copy.book.id,copy.page,copy.last],['tides',34,43]);
});

test('local extras have stable IDs, physical boundaries and no duplicate guide issues', () => {
  const data = library({extraChapters:{
    'specials':[[16,'Specials #1'],[46,'Specials #2',60]],
    elara:[[5,'Elara #1'],[26,'Elara #2',46]]
  }});
  data.connectEditions();
  const issues = data.libraryIssues();
  assert.equal(issues.length,26);
  assert.equal(data.defaults.length,22);
  assert.equal(new Set(issues.map(i => i.id)).size,26);
  assert.equal(data.shelfVolumes().length,6);
  assert.equal(data.bestCopy('local-specials-16').last,31);
  assert.equal(data.bestCopy('local-elara-5').last,25);
  const [chapter] = data.issuesInBook({id:'elara'});
  assert.equal(chapter.localIssue,true);
  assert.equal(chapter.local,undefined);
  assert.equal(chapter.series,'Elara');
});

const {extraChapters} = exampleProfile();
test('the configured chapter map stays within physical books, including mixed contents', () => {
  const data = library({extraChapters});
  for (const [id,rows] of Object.entries(extraChapters)) {
    let last = 0;
    for (const {source} of data.chaptersByBook.get(id)) {
      assert.ok(source.page > last && source.last >= source.page && source.last <= sizes[id],id);
      last = source.last;
    }
    for (const [page,title,end] of rows) {
      const chapter = data.chaptersByBook.get(id).find(c => c.issue.title === title && c.source.page === page);
      const source = data.pagesForIssue.get(chapter.issue.id).find(c => c.book.id === id);
      assert.equal(source?.page,page,title);
      if (end != null) assert.equal(source.last,end,title);
    }
  }
});

test('Comet #0 has one card and two independent physical chapters after every refresh', () => {
  const data = library({extraChapters});
  for (let pass=0; pass<2; pass++) {
    const issues = data.libraryIssues().filter(i => i.title === 'Comet #0');
    assert.equal(issues.length,1);
    const [issue] = issues;
    const sources = data.pagesForIssue.get(issue.id);
    assert.equal(sources.length,2);
    for (const [id,first,last] of [['comet',44,50],['comet-alt',45,51]]) {
      const source = sources.find(s => s.book.id === id);
      assert.deepEqual([source.page,source.last],[first,last]);
      const chapters = data.volumeFor.get(id).issues;
      assert.equal(chapters.length,4);
      assert.equal(chapters.at(-1),issue);
      assert.equal(data.issuesInBook(source.book).length,4);
      const legacy = {id:id+':'+first+'-'+last,bookId:id,first,last,status:'ready'};
      assert.equal(data.issueChoice(issue.id,[legacy]),legacy);
    }
    const entries = sources.map(({book,page,last}) => ({id:book.id,bookId:book.id,first:page,last}));
    assert.equal(data.downloadGroups(entries).length,1);
    assert.equal(data.shelfVolumes().length,6);
    assert.equal(data.defaults.length,22);
    data.connectEditions();
  }
});

test('an available issue and a downloaded volume are preferred even online', () => {
  const data = library({PanelDownloads:{offline:false,saved:id => id === 'mixed-1' || id === 'comet'}});
  const issue = data.defaults.find(i => i.title === 'Orbit #3');
  data.pagesForIssue.get(issue.id)[0].book.opened = 100;
  assert.equal(data.bestCopy(issue.id).book.id,'mixed-1');
  assert.ok(data.shelfVolumes().some(book => book.id === 'comet'));
  assert.ok(!data.shelfVolumes().some(book => book.id === 'comet-alt'));
});

test('two legacy copies of Orbit #3 group once, inside a volume when present', () => {
  const data = library();
  const issue = data.defaults.find(i => i.title === 'Orbit #3');
  const a = {id:'a',bookId:'orbit-vol-1',first:53,last:74,bytes:834,status:'ready'};
  const b = {id:'b',bookId:'mixed-1',first:122,last:143,bytes:820,status:'ready'};
  const volume = {id:'v',bookId:a.bookId,first:1,last:303,bytes:9000,status:'downloading'};
  const [single] = data.downloadGroups([a,b]);
  assert.equal(single.issue.id,issue.id);
  assert.equal(single.items.length,2);
  assert.equal(data.copySummary(single.items).bytes,1654);
  const groups = data.downloadGroups([a,b,volume]);
  assert.equal(groups.length,1);
  assert.equal(groups[0].children.length,1);
  assert.equal(groups[0].children[0].items.length,2);
  assert.equal(data.copySummary(groups[0].items).bytes,9000);
  assert.equal(data.downloadGroups([volume,b])[0].children[0].issue.id,issue.id);
  assert.equal(data.issueChoice(issue.id,[volume,b]),b);
  assert.equal(data.issueChoice(issue.id,[volume]),volume);
  assert.equal(data.issueChoice(issue.id,[{...b,status:'paused'}]).id,b.id);
  assert.equal(data.overlappingIssues({id:a.bookId},[b]).length,1);
  assert.equal(data.overlappingIssues({id:a.bookId},[a]).length,0);
});
