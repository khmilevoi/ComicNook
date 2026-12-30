import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { bookArcs, wholeBookIds } from '../src/book-arcs.js';
import { validArc } from '../src/arc-metadata.js';
import { extraChapters } from '../src/extra-chapters.js';

// Сборники «Думсдея», у которых нет дополнительных глав в extraChapters.
const annotated = new Set([
  ...wholeBookIds, ...Object.keys(extraChapters),
  'new-avengers-vol-1', 'new-avengers-vol-2', 'battleworld-2025-tpb',
  'hickman-avengers-2', 'hickman-avengers-3', 'hickman-avengers-4', 'hickman-avengers-5',
]);

export function assignArcs(existing, additions) {
  const known = new Map(existing.map(book => [book.id, book]));
  const titles = new Map([...existing, ...additions].map(book => [book.id, book.title]));
  const arcs = new Map();
  function register({id, title, books, children}) {
    if (children) {
      arcs.set(id, null);
      children.forEach(register);
    } else {
      arcs.set(id, {
        title: title ?? titles.get(books[0]), fixed: books.length, last: books.length, slots: new Map(),
      });
    }
  }
  bookArcs.forEach(register);

  function place(book, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).some(key => !['id', 'title', 'order', 'edition'].includes(key))) {
      throw Error('Неверные поля арки: ' + book.id);
    }
    const {id} = input;
    const state = arcs.get(id);
    if (state === null) throw Error('Укажите вложенную арку: ' + id);
    const arc = {title: state?.title ?? book.title.trim(), order: (state?.last ?? 0) + 1, ...input};
    if (!validArc(arc) || (state?.title && state.title !== arc.title)) {
      throw Error('Неверная арка или конфликт названий: ' + book.id);
    }
    const group = state ?? {fixed: 0, last: 0, slots: new Map()};
    const editions = group.slots.get(arc.order) ?? new Set();
    if (arc.order <= group.fixed || (editions.size &&
        (!arc.edition || editions.has(arc.edition)))) {
      throw Error('Позиция в арке занята: ' + book.id);
    }
    editions.add(arc.edition ?? book.title);
    group.slots.set(arc.order, editions);
    group.last = Math.max(group.last, arc.order);
    group.title = arc.title;
    arcs.set(id, group);
    return arc;
  }

  for (const book of existing) {
    if (book.arc) place(book, {order: 1, ...book.arc});
  }
  return additions.map(book => {
    const previous = known.get(book.id);
    if (previous) {
      // Повторная подготовка того же манифеста сохраняет назначенную позицию.
      if (!previous.arc) return book;
      return {...book, arc: {...previous.arc, ...book.arc}};
    }
    if (annotated.has(book.id)) {
      if ('arc' in book) throw Error('У книги уже есть ручная разметка: ' + book.id);
      return book;
    }
    return {...book, arc: place(book, 'arc' in book ? book.arc : {id: book.id})};
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {existing, additions} = JSON.parse(readFileSync(0, 'utf8'));
  process.stdout.write(JSON.stringify(assignArcs(existing, additions)));
}
