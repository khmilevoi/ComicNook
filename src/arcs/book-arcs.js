import { profile } from '../app/profile.js';

const curatedArcs = profile.curatedArcs || [];
const routeGroups = profile.routeGroups || [];
const routeByKey = new Map();
for (const group of routeGroups) {
  for (const route of group.routes) {
    for (const id of [route.id,route.source,...(route.aliases || [])]) {
      if (id) routeByKey.set('local:'+id,{group,route});
    }
  }
}
function routeEdition(key) {
  const match = routeByKey.get(key);
  if (match) return 'local:'+match.route.id;
}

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

export { bookArcs, wholeBookIds, issueOnlyIds, routeGroups, routeByKey, routeEdition, connectBookArcs };
