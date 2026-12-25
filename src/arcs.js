import { defaults } from './app.js';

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
  return branch('root','Все арки',opening,countdown,wars,
    ...Array.from(chapters,([title,items]) => leaf('chapter-'+title,title,items)),
    ...Array.from(extras,([key,items]) => leaf('side-'+key,items[0].series || items[0].title,items)),
    leaf('other','Вне арок',other));
}

export { arcTree };
