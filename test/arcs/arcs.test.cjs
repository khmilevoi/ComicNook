const {scriptSource} = require('../../tools/script-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');

const {librarySource} = require('../helpers/profile.cjs');
const code = librarySource(['arcs/book-arcs','books/editions','arcs/arcs']);

test('imported arcs group editions without sharing bookmarks and rebuild after a catalog update', () => {
  const data = new Map();
  const window = new EventTarget();
  const localStorage = {getItem:key => data.get(key),setItem:(key,value) => data.set(key,value)};
  const arc = {id:'archive',title:'Archive'};
  const localBooks = [
    {id:'archive-a',title:'Archive A',pages:108,arc:{...arc,edition:'A'}},
    {id:'archive-b',title:'Archive B',pages:135,arc:{...arc,edition:'B'}},
    {id:'seaside',title:'Seaside',arc:{id:'seaside',title:'Seaside'}},
    {id:'pier',title:'Pier',arc:{id:'pier',title:'Pier'}},
    {id:'extra',title:'Ещё один том',arc:{id:'city',title:'Город',order:11}},
    {id:'city-01',title:'Первый том'},
    {id:'unrelated',title:'Archive A'}
  ].map(book => ({pages:12,...book}));
  const load = () => runInNewContext(code + '\n;' + scriptSource('arcs/active-arcs') + `
    const defaults = profile.defaults,state = {books:defaults};
    connectEditions();
    connectEditions();
    ({catalog:() => arcCatalog(defaults,libraryIssues()),shelfVolumes,chooseCopy,
      connectEditions,mediaType,volumeFor,arcs:window.PanelArcs});
  `,{localBooks,group:'all',localStorage,window,Event});
  window.smartIsRead = () => false;
  const api = load();
  const node = (api,title) => api.catalog().children.find(child => child.title === title);
  assert.equal(api.shelfVolumes().length,6);
  assert.equal(api.volumeFor.get(localBooks[0].id).copies.length,2);
  assert.equal(api.mediaType(localBooks[1].id),'B');
  assert.deepEqual(Array.from(node(api,'Город').books,b => b.title),['Первый том','Ещё один том']);
  assert.equal(node(api,'Seaside').books.length,1);
  assert.equal(node(api,'Pier').books.length,1);
  const first = node(api,arc.title);
  assert.deepEqual(Array.from(first.books,b => b.title),['Archive A']);
  api.arcs.start(first.id,'all');
  api.arcs.record(first.id,first.books[0],95,false);
  api.chooseCopy(localBooks[1]);
  assert.equal(api.arcs.queues()[0].page,1);
  assert.equal(api.arcs.queues()[0].books[0].title,'Archive B');
  assert.equal(api.shelfVolumes().includes(localBooks[0]),false);
  const next = load();
  assert.equal(node(next,arc.title).books[0].title,'Archive B');
  next.chooseCopy(localBooks[0]);
  assert.equal(next.arcs.queues()[0].page,95);
  localBooks.splice(0,5);
  next.connectEditions();
  assert.equal(node(next,arc.title),undefined);
  assert.equal(node(next,'Город').books.length,1);
  assert.equal(next.arcs.queues().length,0);
});
const {arcTree,arcCatalog,defaults,local} = runInNewContext(code + `
  const defaults = profile.defaults;
  const localBooks = [...new Set([...volumes.flatMap(v => v.files),...Object.keys(extraChapters)])]
    .map(id => ({id,pages:600}));
  connectEditions();
  ({arcTree,arcCatalog,defaults,local:libraryIssues()});
`);

test('flat reading guide preserves the complete crossover guide without mutating input', () => {
  const source = Object.freeze([...defaults].reverse());
  const tree = arcTree(source);
  assert.deepEqual(tree.books,defaults);
  assert.equal(tree.books[0],defaults[0]);
  assert.equal(tree.children.at(-1).title,'Other');
});

test('every local issue has one leaf and side stories precede the finale', () => {
  const root = arcTree(local);
  const seen = new Set();
  function check(node) {
    assert.ok(!seen.has(node.id));
    seen.add(node.id);
    assert.ok(node.books.length);
    if (!node.children.length) return;
    assert.deepEqual(node.children.flatMap(child => child.books),node.books);
    node.children.forEach(check);
  }
  check(root);
  assert.equal(root.books.length,local.length);
  assert.deepEqual(new Set(root.books),new Set(local));
  assert.deepEqual(root.books.filter(b => !b.localIssue),defaults);
  const finale = root.children.find(child => child.id === 'countdown');
  assert.equal(finale.books[0].title,'Comet #0');
  assert.equal(finale.books.at(-1).title,'Comet #3');
  const side = finale.children[1].children.find(child => child.id === 'side-elara');
  assert.equal(side.books[0].title,'Elara #1');
  assert.equal(arcTree(side.books).children[0].children[0].children[0].id,side.id);
});

test('custom entries survive filtering and empty branches disappear', () => {
  const custom = {id:'123456789',title:'Custom'};
  assert.equal(arcTree([custom]).children[0].books[0],custom);
  assert.equal(arcTree([]).children.length,0);
});

test('arc catalog keeps the guide and alternate editions out of independent reading queues', () => {
  const {tree} = standaloneLibrary();
  const catalog = arcCatalog(defaults,[...local,...tree.books]);
  const byId = id => catalog.children.find(child => child.id === id);
  assert.deepEqual(byId('guide:root').books,defaults);
  const [extended] = byId('guide:root').related;
  assert.equal(extended.id,'local:extended');
  assert.deepEqual(extended.books,arcTree(local).books);
  assert.equal(byId('local:city').books.length,7);
  const series = byId('local:polar');
  assert.equal(catalog.children.filter(node => node.id.startsWith('local:polar')).length,1);
  assert.deepEqual(Array.from(series.editions,edition => edition.books.length),[9,7]);
  assert.deepEqual(Array.from(series.children,child => child.books.length),[5,2,2]);
  const alternate = arcCatalog(defaults,tree.books,()=> 'local:polar-collected')
    .children.find(node => node.id === series.id);
  assert.equal(alternate.readingKey,'local:polar-collected');
  assert.deepEqual(Array.from(alternate.children,child => child.books.length),[3,2,2]);
  assert.deepEqual(Array.from(alternate.books.slice(0,3),issue => issue.id),[
    'local-polar-v1-preview-1','local-polar-deluxe-1-1','local-polar-deluxe-2-1'
  ]);
  assert.deepEqual(alternate.books.slice(3),series.books.slice(5));
  assert.deepEqual(arcCatalog(defaults,[]).children[0].books,defaults);
});

test('single issues stay searchable, resumable and downloadable outside the volume shelf', () => {
  const data = runInNewContext(code + '\n;' + scriptSource('downloads/downloads') + `
    const defaults = profile.defaults;
    const localBooks = [...new Set([...volumes.flatMap(v => v.files),
      ...Object.keys(extraChapters),...wholeBookIds])]
      .map(id => ({id,title:'Книга '+id,pages:600,opened:1,page:4}));
    connectEditions();
    ({localBooks,volumes:shelfVolumes(),issues:libraryIssues(),volumeFor,bestCopy,
      downloadGroups,issueChoice,chapterURL});
  `,{window:{},group:'all'});
  const {localBooks,volumes,issues,volumeFor,bestCopy,downloadGroups,issueChoice,chapterURL} = data;
  assert.equal(localBooks.length,32);
  assert.equal(volumes.length,20); // Две копии одного тома на общей карточке.
  const visible = new Set(volumes.map(book => book.id));
  const single = localBooks.filter(book =>
    /^polar-(v[123]-|detour)/.test(book.id) ||
    ['opening','manual'].includes(book.id));
  assert.equal(single.length,11);
  for (const book of single) {
    assert.ok(!visible.has(book.id));
    assert.ok(!volumeFor.has(book.id));
    const issue = issues.find(item => item.id === 'local-'+book.id+'-1');
    assert.equal(chapterURL(bestCopy(issue.id)),'#read/'+book.id+'/4');
    const legacy = {bookId:book.id,first:1,last:book.pages,status:'ready'};
    assert.equal(issueChoice(issue.id,[legacy]),legacy);
    for (const item of [legacy,{...legacy,issueId:issue.id}]) {
      const groups = downloadGroups([item]);
      assert.equal(groups.length,1);
      assert.equal(groups[0].issue,issue);
      assert.equal(groups[0].children.length,0);
    }
  }
  for (const id of ['long-title','polar-deluxe-2','city-01']) {
    assert.ok(visible.has(id));
    assert.ok(volumeFor.has(id));
    assert.equal(downloadGroups([{bookId:id,first:1,last:600}])[0].key,'volume:'+id);
  }
});

function standaloneLibrary() {
  const window = new EventTarget();
  const data = new Map();
  const context = {
    window,Event,CustomEvent,$:() => ({}),$$:() => [],
    localStorage:{getItem:key => data.get(key),setItem:(key,value) => data.set(key,value)}
  };
  const api = runInNewContext(code + '\n;' + scriptSource('library/shelf') + '\n;' + scriptSource('arcs/active-arcs') + `
    const defaults = profile.defaults, state = {books:defaults};
    const localBooks = [...wholeBookIds,'unmapped'].reverse()
      .map((id,i) => ({id,title:'Книга '+id,pages:i+3}));
    connectEditions();
    connectEditions();
    ({localBooks,tree:arcTree(libraryIssues()),bestCopy,guide:arcTree(defaults),
      state,shelfRecord,rememberIssue});
  `, context);
  return {...api,arcs:window.PanelArcs,isRead:window.smartIsRead};
}

test('standalone arcs cover 25 whole books once without changing reading guide or unknown titles', () => {
  const {localBooks,tree,bestCopy,guide} = standaloneLibrary();
  assert.deepEqual(Array.from(guide.books,b => b.id),Array.from(defaults,b => b.id));
  assert.equal(tree.books.length,25);
  const books = tree.books.map(issue => {
    const {book,page,last} = bestCopy(issue.id);
    assert.equal(issue.id,'local-'+book.id+'-1');
    assert.equal(issue.title,book.title);
    assert.deepEqual([page,last],[1,book.pages]);
    return book.id;
  });
  assert.equal(new Set(books).size,25);
  assert.ok(!books.includes('unmapped'));
  assert.equal(localBooks.length,26);
  const group = id => tree.children.find(child => child.id === id);
  assert.equal(group('manual').title,'Книга manual');
  assert.equal(group('polar-deluxe').books.length,2);
  assert.equal(group('polar-extras'),undefined);
  const series = group('polar');
  const ids = ['v1-preview','v1-001','v1-004','detour','v1-005',
    'v2-preview','v2-001','v3-012','v3-001'];
  assert.deepEqual(Array.from(series.books,issue => issue.id),ids.map(id => 'local-polar-'+id+'-1'));
  const third = series.children[2].books;
  const partial = arcTree([third.at(-1),third[0]]);
  assert.equal(partial.children[0].children.length,1);
  assert.equal(partial.children[0].children[0].id,'polar-v3');
  assert.equal(partial.books[0].id,third[0].id);
});

test('switching editions preserves the bookmark and queues only one version of volume one', () => {
  const {arcs,bestCopy,isRead} = standaloneLibrary();
  const {plan} = runInNewContext(scriptSource('downloads/smart')+';module.exports',{module:{}});
  const main = 'local:polar', deluxe = main+'-collected';
  const queue = () => {
    const queues = arcs.queues();
    assert.equal(queues.length,1);
    return queues[0];
  };
  arcs.start(main,'smart');
  const issue = queue().books[2];
  arcs.record(main,issue,2,false);
  arcs.start(deluxe,'smart');
  assert.equal(queue().key,deluxe);
  assert.equal(queue().books.length,7);
  const jobs = plan(arcs.queues(),isRead,bestCopy,[],() => null,() => false);
  assert.deepEqual(Array.from(jobs.windowIds),[
    'local-polar-v1-preview-1','local-polar-deluxe-1-1',
    'local-polar-deluxe-2-1','local-polar-v2-preview-1','local-polar-v2-001-1'
  ]);
  arcs.start(main,'smart');
  assert.equal(queue().key,main);
  assert.equal(queue().books[queue().cursor].id,issue.id);
  assert.equal(queue().page,2);
  assert.equal(queue().books[queue().cursor+1].id,'local-polar-detour-1');
});

test('a standalone arc resumes inside a book and advances its five-book download window', () => {
  const {arcs,bestCopy,isRead} = standaloneLibrary();
  const {plan} = runInNewContext(scriptSource('downloads/smart')+';module.exports',{module:{}});
  const jobs = () => plan(arcs.queues(),isRead,bestCopy,[],() => null,() => false);
  const key = 'local:city';
  arcs.start(key,'smart');
  const [queue] = arcs.queues();
  assert.equal(queue.books.length,7);
  queue.books.forEach((issue,i) =>
    assert.equal(issue.id,'local-city-'+String(i+1).padStart(2,'0')+'-1'));
  const first = queue.books[0], source = bestCopy(first.id);
  assert.equal(jobs().remaining,5);
  assert.equal(jobs().next.item.bookId,source.book.id);
  assert.equal(jobs().next.item.last,source.book.pages);
  arcs.record(key,first,2,false);
  assert.equal(arcs.queues()[0].page,2);
  source.book.read = true;
  arcs.record(key,first,source.last,true);
  assert.equal(arcs.queues()[0].cursor,1);
  assert.deepEqual([...jobs().windowIds],Array.from(queue.books.slice(1,6),b => b.id));
  arcs.start(key,'all');
  assert.equal(jobs().remaining,7);
});

test('whole-book arcs share volume marks and resume the volume until an arc bookmark exists', async () => {
  const {arcs,bestCopy,tree,shelfRecord,rememberIssue,isRead,state} = standaloneLibrary();
  const key = 'local:long-title';
  const issue = tree.children.find(child => child.id === 'long-title').books[0];
  const {book} = bestCopy(issue.id);
  Object.assign(book,{page:3,opened:12,read:false,fav:true});
  const card = shelfRecord(issue);
  assert.equal(card.fav,true);
  arcs.start(key,'smart');
  assert.equal(arcs.queues()[0].page,3);
  assert.equal(arcs.queues()[0].bookmarked,true);
  book.page = 4;
  assert.equal(arcs.queues()[0].page,4);
  arcs.record(key,issue,2,false);
  assert.equal(arcs.queues()[0].page,2);
  // A sync update while the card menu is open must survive an unrelated edit.
  const {create} = require('../../sync/client.js');
  let changes;
  const sync = create([book],() => {},{getItem:() => null,setItem:() => {}},async (_,request) => {
    changes = JSON.parse(request.body).changes;
    return {ok:true,json:async () => [[book.id,{read:[true,2],opened:[15,3],fav:[true,1],page:[4,1]}]]};
  });
  await sync();
  assert.equal(card.read,true);
  assert.equal(arcs.queues()[0].done,true);
  card.fav = false;
  rememberIssue(card);
  assert.deepEqual([book.read,book.opened,book.fav],[true,15,false]);
  card.read = false;
  card.opened = 18;
  rememberIssue(card);
  assert.equal(book.read,false);
  assert.equal(book.opened,18);
  assert.equal(isRead(issue),false);
  assert.equal(arcs.queues()[0].done,false);
  assert.equal(state.issueMarks,undefined);
  await sync();
  assert.deepEqual(changes,[
    [book.id,'page',4,1],[book.id,'opened',18,3],[book.id,'read',false,2],[book.id,'fav',false,1]
  ]);
  const chapter = {id:'local-elara-5',localIssue:true,read:true};
  rememberIssue(chapter);
  assert.equal(isRead(chapter),true);
  assert.equal(state.issueMarks[chapter.id].read,true);
});
