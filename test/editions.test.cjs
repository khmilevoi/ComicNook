const {scriptSource} = require('../tools/script-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');

// Keep this test runnable without the private library or its staging folder.
const sizes = {
  'secret-wars':282, thors:138, 'secret-wars-journal':233, siege:132,
  inhumans:117, 'civil-war':130, 'planet-hulk':130, 'armor-wars':134,
  'marvel-zombies':116, 'ghost-racers':131, 'red-skull':113,
  'future-imperfect':131, 'marvel-1872':121, weirdworld:103, 'official-guide':35,
  'new-avengers-vol-1':303, 'new-avengers-vol-2':271, 'secret-wars-tpb':283,
  'hickman-avengers-1':330, 'hickman-avengers-2':338, 'hickman-avengers-3':506,
  'hickman-avengers-4':515, 'hickman-avengers-5':516,
  'avengers-world':510, 'battleworld-2025-tpb':135
};
const code = ['issues','order','book-arcs','editions'].map(name =>
  scriptSource(name)).join('\n;\n');

function library(context = {}) {
  const localBooks = Object.entries(sizes).map(([id,pages]) => ({id,pages,opened:0,page:1}));
  const downloads = scriptSource('downloads');
  return runInNewContext(code + '\n;\n' + downloads + `
    const defaults = readingOrder(SERIES);
    connectEditions();
    ({defaults,localBooks,pagesForIssue,shelfVolumes,bestCopy,chapterURL,connectEditions,
      libraryIssues,issuesInBook,volumeFor,chaptersByBook,downloadGroups,issueChoice,copySummary,overlappingIssues});
  `, {localBooks,group:'all',window:{},...context});
}

test('all 103 issues have distinct local sources and each volume appears once', () => {
  const {defaults,localBooks,pagesForIssue,shelfVolumes,connectEditions} = library();
  connectEditions(); // Reloading the catalog must not append duplicate links.
  assert.equal(defaults.length,103);
  assert.equal(new Set(defaults.map(issue => issue.id)).size,103);
  assert.equal(pagesForIssue.size,103);
  assert.equal(localBooks.length,25);
  const shelf = shelfVolumes();
  assert.equal(shelf.length,24);
  assert.equal(new Set(shelf.map(book => book.id)).size,24);
  let alternatives = 0;
  for (const {id,series,no,title} of defaults) {
    const copies = pagesForIssue.get(id);
    const count = series === 'Secret Wars' || (series === 'New Avengers' && no <= 23) ? 2 : 1;
    assert.equal(copies?.length,count,title);
    assert.equal(new Set(copies.map(c => c.book.id)).size,count,title);
    if (count === 2) alternatives++;
  }
  assert.equal(alternatives,32);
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
  assert.equal(lastByBook.size,12);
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

test('Avengers specials skip unrelated chapters and Battleworld omits the appendix', () => {
  const {defaults,bestCopy} = library();
  const at = defaults.findIndex(i => i.series === 'Avengers' && i.no === 34);
  for (const [offset,no,page,last] of [[1,34.1,301,331],[2,34.2,373,403]]) {
    const issue = defaults[at+offset];
    assert.equal(Number(issue.no),no);
    const copy = bestCopy(issue.id);
    assert.deepEqual([copy.book.id,copy.page,copy.last],['avengers-world',page,last]);
  }
  const issue = defaults.find(i => i.series === 'Battleworld' && i.no === 5);
  const copy = bestCopy(issue.id);
  assert.deepEqual([copy.book.id,copy.page,copy.last],['battleworld-2025-tpb',94,113]);
});

test('local extras have stable IDs, physical boundaries and no duplicate guide issues', () => {
  const data = library({extraChapters:{
    'avengers-world':[[282,'Avengers World #14'],[332,'Avengers World #15',352]],
    thors:[[5,'Thors #1'],[26,'Thors #2',46]]
  }});
  data.connectEditions();
  const issues = data.libraryIssues();
  assert.equal(issues.length,107);
  assert.equal(data.defaults.length,103);
  assert.equal(new Set(issues.map(i => i.id)).size,107);
  assert.equal(data.shelfVolumes().length,24);
  assert.equal(data.bestCopy('local-avengers-world-282').last,300);
  assert.equal(data.bestCopy('local-thors-5').last,25);
  const [chapter] = data.issuesInBook({id:'thors'});
  assert.equal(chapter.localIssue,true);
  assert.equal(chapter.local,undefined);
  assert.equal(chapter.series,'Thors');
});

const extraChapters = runInNewContext(scriptSource('extra-chapters')+
  '\n;extraChapters');
test('the shipped chapter map stays within physical books, including mixed contents', () => {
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

test('Secret Wars #0 has one card and two independent physical chapters after every refresh', () => {
  const data = library({extraChapters});
  for (let pass=0; pass<2; pass++) {
    const issues = data.libraryIssues().filter(i => i.title === 'Secret Wars #0');
    assert.equal(issues.length,1);
    const [issue] = issues;
    const sources = data.pagesForIssue.get(issue.id);
    assert.equal(sources.length,2);
    for (const [id,first,last] of [['secret-wars',256,265],['secret-wars-tpb',257,266]]) {
      const source = sources.find(s => s.book.id === id);
      assert.deepEqual([source.page,source.last],[first,last]);
      const chapters = data.volumeFor.get(id).issues;
      assert.equal(chapters.length,10);
      assert.equal(chapters.at(-1),issue);
      assert.equal(data.issuesInBook(source.book).length,10);
      const legacy = {id:id+':'+first+'-'+last,bookId:id,first,last,status:'ready'};
      assert.equal(data.issueChoice(issue.id,[legacy]),legacy);
    }
    const entries = sources.map(({book,page,last}) => ({id:book.id,bookId:book.id,first:page,last}));
    assert.equal(data.downloadGroups(entries).length,1);
    assert.equal(data.shelfVolumes().length,24);
    assert.equal(data.defaults.length,103);
    data.connectEditions();
  }
});

test('an available issue and a downloaded volume are preferred even online', () => {
  const data = library({PanelDownloads:{offline:false,saved:id => id === 'hickman-avengers-1' || id === 'secret-wars'}});
  const issue = data.defaults.find(i => i.title === 'New Avengers #3');
  data.pagesForIssue.get(issue.id)[0].book.opened = 100;
  assert.equal(data.bestCopy(issue.id).book.id,'hickman-avengers-1');
  assert.ok(data.shelfVolumes().some(book => book.id === 'secret-wars'));
  assert.ok(!data.shelfVolumes().some(book => book.id === 'secret-wars-tpb'));
});

test('two legacy copies of New Avengers #3 group once, inside a volume when present', () => {
  const data = library();
  const issue = data.defaults.find(i => i.title === 'New Avengers #3');
  const a = {id:'a',bookId:'new-avengers-vol-1',first:53,last:74,bytes:834,status:'ready'};
  const b = {id:'b',bookId:'hickman-avengers-1',first:122,last:143,bytes:820,status:'ready'};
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
