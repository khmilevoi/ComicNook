import { defaults } from '../app/app.js';
import { bookArcs, routeByKey, routeEdition } from './book-arcs.js';
import { guideConfig } from '../app/profile.js';

// The guide defines the order *within* each chapter, including crossovers.
// Group consecutive chapters without separating the interleaved series.
function arcTree(books) {
  const guide = new Map(defaults.map((issue,index) => [issue.id,index]));
  const chapters = new Map();
  const extras = new Map();
  const other = [];
  for (const book of books) {
    const index = guide.get(String(book.id));
    const chapter = defaults[index]?.chapter;
    const local = /^local-(.+)-(\d+)$/.exec(book.id);
    if (!chapter && !local) {
      other.push(book);
      continue;
    }
    const map = chapter ? chapters : extras;
    const key = chapter || local[1];
    if (!map.has(key)) map.set(key,[]);
    map.get(key).push(book);
  }
  for (const issues of chapters.values()) {
    issues.sort((a,b) => guide.get(String(a.id)) - guide.get(String(b.id)));
  }
  const page = issue => Number(issue.id.split('-').pop());
  for (const issues of extras.values()) issues.sort((a,b) => page(a)-page(b));

  const leaf = (id,title,books = []) => ({id,title,books,children:[]});
  const branch = (id,title,...items) => {
    const children = items.filter(item => item.books.length);
    return {id,title,children,books:children.flatMap(child => child.books)};
  };
  function take(map,key) {
    const items = map.get(key);
    map.delete(key);
    return items;
  }
  function guideNode({id,title,children,chapter,extra,before = []}) {
    if (children) return branch(id,title,...children.map(guideNode));
    const first = before.flatMap(key => take(extras,key) || []);
    const items = chapter ? take(chapters,chapter) : take(extras,extra);
    return leaf(id,title || chapter,[...first,...(items || [])]);
  }
  function localArc({id,title,children,books}) {
    if (children) return branch(id,title,...children.map(localArc));
    const items = books.flatMap(key => take(extras,key) || []);
    return leaf(id,title || items[0]?.title,items);
  }
  return branch('root','Все арки',...guideConfig.tree.map(guideNode),
    ...Array.from(chapters,([title,items]) => leaf('chapter-'+title,title,items)),
    ...bookArcs.map(localArc),
    ...Array.from(extras,([key,items]) => leaf('side-'+key,items[0].series || items[0].title,items)),
    leaf('other','Вне арок',other));
}

function extendedArc(local) {
  const children = local.children.filter(node => !bookArcs.some(arc => arc.id === node.id));
  const books = children.flatMap(child => child.books);
  if (!books.some(issue => issue.localIssue)) return null;
  return {id:'extended',title:guideConfig.extended,children,books};
}

// A route can replace a volume with a collected edition and reuse the other volumes.
function routesFor(board,group) {
  const series = board.children.find(node => node.id === group.id);
  return group.routes.flatMap(route => {
    const source = board.children.find(node => node.id === (route.source || route.id));
    if (!source) return [];
    if (!route.replace) return [{...source,...route}];
    const prologue = (route.prepend || []).map(id =>
      series?.books.find(issue => issue.id === 'local-'+id+'-1')).filter(Boolean);
    const volume = {...source,title:route.subtitle || source.title,books:[...prologue,...source.books]};
    const children = [...(series?.children || [])];
    const index = children.findIndex(node => node.id === route.replace);
    if (index < 0) children.unshift(volume);
    else children[index] = volume;
    return [{...route,children,books:children.flatMap(child => child.books)}];
  });
}

function readingTree(board,choice) {
  const seen = new Set();
  const children = board.children.flatMap(node => {
    const group = routeByKey.get('local:'+node.id)?.group;
    if (!group) return [node];
    if (seen.has(group)) return [];
    seen.add(group);
    const routes = routesFor(board,group);
    const selected = routeEdition(choice(group));
    return routes.find(item => 'local:'+item.id === selected) || routes[0] || [];
  });
  return {...board,children,books:children.flatMap(child => child.books)};
}

function arcCatalog(issues,local,choice = () => undefined) {
  function route(node,name) {
    return {...node,id:name+':'+node.id,children:node.children.map(child => route(child,name))};
  }
  const main = route(arcTree(issues),guideConfig.key);
  main.title = guideConfig.title;
  const board = arcTree(local);
  const extended = extendedArc(board);
  const children = [];
  if (main.books.length) {
    if (extended) main.related = [route(extended,'local')];
    children.push(main);
  } else if (extended) children.push(route(extended,'local'));
  for (const node of readingTree(board,choice).children) {
    const group = routeByKey.get('local:'+node.id)?.group;
    if (group) {
      const editions = routesFor(board,group).map(item => route(item,'local'));
      children.push({...route(node,'local'),id:'local:'+group.id,title:group.title,
        heading:group.heading,readingKey:'local:'+node.id,editions});
    } else if (bookArcs.some(arc => arc.id === node.id)) children.push(route(node,'local'));
  }
  return {id:'catalog',title:'Все арки',children};
}

export { arcTree, arcCatalog, extendedArc, routesFor, readingTree };
