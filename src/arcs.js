import { defaults } from './app.js';
import { bookArcs, invisibles, invisiblesEdition } from './book-arcs.js';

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
  const chapter = (id,key,title = key) => leaf(id,title,take(chapters,key));
  const side = (key,title) => leaf('side-'+key,title,take(extras,key));
  const opening = branch('opening','Путь к Бесконечности',
    chapter('incursions','Столкновение миров'),
    side('hickman-avengers-1','Bobby and Sam in Mojoworld'),
    chapter('world','Мир Мстителей'),
    chapter('infinity','Бесконечность'));
  const countdown = branch('countdown','Путь к Секретным войнам',
    chapter('aftermath','После Бесконечности'),
    chapter('sin','Первородный грех'),
    chapter('specials','Дополнительная история'),
    chapter('society','Великое общество'),
    side('avengers-world','Avengers World'),
    chapter('time','Время на исходе'));
  const parallel = branch('battleworld','Мир битв',
    chapter('battleworld-2015','Мир битв','Secret Wars: Battleworld'),
    side('secret-wars-journal','Secret Wars Journal'),
    side('thors','Thors'), side('siege','Siege'),
    side('inhumans','Inhumans: Attilan Rising'),
    side('civil-war','Civil War'), side('planet-hulk','Planet Hulk'),
    side('armor-wars','Armor Wars'), side('weirdworld','Weirdworld'),
    side('marvel-zombies','Marvel Zombies'), side('ghost-racers','Ghost Racers'),
    side('red-skull','Red Skull'), side('future-imperfect','Future Imperfect'),
    side('marvel-1872','1872'));
  // The local prologue is bound after the finale in both print editions.
  const start = chapter('secret-start','Секретные войны','Начало Секретных войн');
  start.books.unshift(...(take(extras,'secret-wars') || []));
  const wars = branch('secret','Секретные войны',start,parallel,
    chapter('finale','Финал Секретных войн'));
  function localArc({id,title,children,books}) {
    if (children) return branch(id,title,...children.map(localArc));
    const items = books.flatMap(key => take(extras,key) || []);
    return leaf(id,title || items[0]?.title,items);
  }
  return branch('root','Все арки',opening,countdown,wars,
    ...Array.from(chapters,([title,items]) => leaf('chapter-'+title,title,items)),
    ...bookArcs.map(localArc),
    ...Array.from(extras,([key,items]) => leaf('side-'+key,items[0].series || items[0].title,items)),
    leaf('other','Вне арок',other));
}

// У расширенного маршрута своя очередь. Старые local:* и doom:* не меняют состав.
function extendedArc(local) {
  const children = local.children.filter(node => !bookArcs.some(arc => arc.id === node.id));
  const books = children.flatMap(child => child.books);
  if (!books.some(issue => issue.localIssue)) return null;
  return {id:'extended',title:'Думсдей с дополнениями',children,books};
}

// Физический каталог хранит все издания. В каждом маршруте только одна версия
// первого тома. Начиная со второго тома оба маршрута используют те же выпуски.
function invisiblesRoutes(board) {
  const series = board.children.find(node => 'local:'+node.id === invisibles.key);
  const deluxe = board.children.find(node => 'local:'+node.id === invisibles.deluxe);
  if (!deluxe) return series ? [series] : [];
  const preview = series?.books.find(issue => issue.id === 'local-'+invisibles.preview+'-1');
  const first = {...deluxe,title:'The Invisibles · Том 1 · Deluxe Edition',
    books:preview ? [preview,...deluxe.books] : deluxe.books};
  const children = [first,...(series?.children || []).filter(node => node.id !== 'the-invisibles-v1')];
  const collected = {id:'the-invisibles-collected',title:'The Invisibles · Deluxe Edition',
    children,books:children.flatMap(child => child.books)};
  return series ? [series,collected] : [collected];
}

function readingTree(board,edition) {
  const routes = invisiblesRoutes(board);
  if (!routes.length) return board;
  const selected = routes.find(node => 'local:'+node.id === invisiblesEdition(edition)) || routes[0];
  const children = [];
  for (const node of board.children) {
    if (node.id === 'the-invisibles' || node.id === 'the-invisibles-deluxe') {
      if (!children.includes(selected)) children.push(selected);
    } else children.push(node);
  }
  return {...board,children,books:children.flatMap(child => child.books)};
}

function arcCatalog(guide,local,edition = invisibles.key) {
  function route(node,name) {
    return {...node,id:name+':'+node.id,children:node.children.map(child => route(child,name))};
  }
  const doom = route(arcTree(guide),'doom');
  doom.title = 'Думсдей';
  const board = arcTree(local);
  const extended = extendedArc(board);
  const children = [];
  if (doom.books.length) {
    if (extended) doom.related = [route(extended,'local')];
    children.push(doom);
  } else if (extended) children.push(route(extended,'local'));
  const editions = invisiblesRoutes(board).map(node => route(node,'local'));
  const selected = editions.find(item => item.id === invisiblesEdition(edition)) || editions[0];
  for (const node of board.children) {
    if (!bookArcs.some(arc => arc.id === node.id)) continue;
    if (node.id === 'the-invisibles' || node.id === 'the-invisibles-deluxe') {
      if (!children.some(entry => entry.id === invisibles.key)) {
        children.push({...selected,id:invisibles.key,title:'The Invisibles',readingKey:selected.id,editions});
      }
    } else children.push(route(node,'local'));
  }
  return {id:'catalog',title:'Все арки',children};
}

export { arcTree, arcCatalog, extendedArc, invisiblesRoutes, readingTree };
