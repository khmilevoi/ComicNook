// В этих изданиях единица чтения и скачивания — вся книга, включая обложку.
// Номера в каталоге не задают порядок чтения. Третий том идёт от 12 к 1.
function numbered(prefix,count,digits,reverse = false) {
  return Array.from({length:count},(_,index) =>
    prefix + String(reverse ? count-index : index+1).padStart(digits,'0'));
}

const invisibles = {
  key:'local:the-invisibles',
  collected:'local:the-invisibles-collected',
  deluxe:'local:the-invisibles-deluxe',
  extras:'local:the-invisibles-extras',
  preview:'the-invisibles-v1-preview',
  secondPreview:'the-invisibles-v2-preview',
  kingMob:'the-invisibles-king-mob'
};
const firstVolume = numbered('the-invisibles-v1-',25,3);
function invisiblesEdition(key) {
  if (key === invisibles.collected || key === invisibles.deluxe) return invisibles.collected;
  if (key === invisibles.key || key === 'local:the-invisibles-v1') return invisibles.key;
}

const curatedArcs = [
  {id:'transmetropolitan',title:'Transmetropolitan',books:numbered('transmetropolitan-',10,2)},
  {id:'the-invisibles',title:'The Invisibles',issuesOnly:true,children:[
    {id:'the-invisibles-v1',title:'The Invisibles · Том 1',books:[
      invisibles.preview,...firstVolume.slice(0,4),invisibles.kingMob,...firstVolume.slice(4)
    ]},
    {id:'the-invisibles-v2',title:'The Invisibles · Том 2',
      books:[invisibles.secondPreview,...numbered('the-invisibles-v2-',22,3)]},
    {id:'the-invisibles-v3',title:'The Invisibles · Том 3',books:numbered('the-invisibles-v3-',12,3,true)}
  ]},
  {id:'the-invisibles-deluxe',title:'The Invisibles · Deluxe Edition',
    books:['the-invisibles-deluxe-1','the-invisibles-deluxe-2']},
  ...['kingdom-come-30','pax-americana-directors-cut','x-men-days-of-future-past',
    'x-men-god-loves-man-kills','new-x-men-epic-1','wolverine-weapon-x-gallery',
    'official-guide'].map(id => ({id,books:[id],
      issuesOnly:id === 'pax-americana-directors-cut' || id === 'official-guide'}))
];

const ids = arc => arc.books || arc.children.flatMap(ids);
const bookArcs = [...curatedArcs];
const wholeBookIds = new Set(bookArcs.flatMap(ids));
const issueOnlyIds = new Set(bookArcs.filter(arc => arc.issuesOnly).flatMap(ids));

// Перестраиваем каталог с нуля, чтобы удалённые книги не оставались в очередях.
function connectBookArcs(books) {
  const branches = new Map();
  function clone(arc,issuesOnly = false) {
    const node = {...arc,issuesOnly:issuesOnly || arc.issuesOnly};
    if (arc.children) node.children = arc.children.map(child => clone(child,node.issuesOnly));
    else node.books = [...arc.books];
    branches.set(node.id,node);
    return node;
  }
  bookArcs.splice(0,bookArcs.length,...curatedArcs.map(arc => clone(arc)));
  wholeBookIds.clear();
  issueOnlyIds.clear();
  for (const arc of curatedArcs) {
    for (const id of ids(arc)) {
      wholeBookIds.add(id);
      if (arc.issuesOnly) issueOnlyIds.add(id);
    }
  }
  const slots = new Map();
  for (const book of books) {
    const {arc} = book;
    if (!arc || wholeBookIds.has(book.id)) continue;
    if (!branches.has(arc.id)) {
      const node = {id:'imported-'+arc.id,title:arc.title,books:[]};
      branches.set(arc.id,node);
      bookArcs.push(node);
    }
    const node = branches.get(arc.id);
    const order = arc.order ?? 1;
    if (!node.books || order <= node.books.length) continue;
    if (!slots.has(node)) slots.set(node,new Map());
    const positions = slots.get(node);
    if (!positions.has(order)) positions.set(order,[]);
    positions.get(order).push(book);
  }
  const alternatives = [];
  for (const [node,positions] of slots) {
    for (const [order,copies] of [...positions].sort(([a],[b]) => a-b)) {
      for (const book of copies) {
        node.books.push(book.id);
        wholeBookIds.add(book.id);
        if (node.issuesOnly) issueOnlyIds.add(book.id);
      }
      if (copies.length > 1 && new Set(copies.map(book => book.arc.edition)).size === copies.length) {
        alternatives.push({key:node.id+':'+order,copies});
      }
    }
  }
  return alternatives;
}

export { bookArcs, wholeBookIds, issueOnlyIds, invisibles, invisiblesEdition, connectBookArcs };
