import { profile } from '../app/profile';

interface ArcBase {
  id: string;
  title?: string;
  issuesOnly?: boolean;
}

interface BookLeaf extends ArcBase {
  books: string[];
  children?: never;
}

type BookArc = BookLeaf | (ArcBase & { children: BookArc[]; books?: never });

interface ReadingRoute {
  id: string;
  label: string;
  title?: string;
  caption?: string;
  note?: string;
  aliases?: string[];
  source?: string;
  replace?: string;
  subtitle?: string;
  prepend?: string[];
}

interface RouteGroup {
  id: string;
  title: string;
  heading?: string;
  storage?: string;
  legacy?: BookLeaf[];
  routes: ReadingRoute[];
}

interface ArcProfile {
  curatedArcs?: BookArc[];
  routeGroups?: RouteGroup[];
}

interface CatalogBook {
  id: string;
  arc?: {
    id: string;
    title: string;
    order?: number;
    edition?: string;
  };
}

const arcProfile: ArcProfile = profile;
const curatedArcs = arcProfile.curatedArcs || [];
const routeGroups = arcProfile.routeGroups || [];
const routeByKey = new Map<string, { group: RouteGroup; route: ReadingRoute }>();
for (const group of routeGroups) {
  for (const route of group.routes) {
    for (const id of [route.id, route.source, ...(route.aliases || [])]) {
      if (id) routeByKey.set('local:' + id, { group, route });
    }
  }
}

function routeEdition(key: string | undefined) {
  if (key === undefined) return;
  const match = routeByKey.get(key);
  if (match) return 'local:' + match.route.id;
}

const ids = (arc: BookArc): string[] => arc.books || arc.children.flatMap(ids);
const bookArcs = [...curatedArcs];
const wholeBookIds = new Set(bookArcs.flatMap(ids));
const issueOnlyIds = new Set(bookArcs.filter((arc) => arc.issuesOnly).flatMap(ids));

// Перестраиваем каталог с нуля, чтобы удалённые книги не оставались в очередях.
function connectBookArcs<Book extends CatalogBook>(books: readonly Book[]) {
  const branches = new Map<string, BookArc>();
  function clone(arc: BookArc, inherited = false): BookArc {
    const issuesOnly = inherited || arc.issuesOnly;
    const node: BookArc = arc.children
      ? { ...arc, issuesOnly, children: arc.children.map((child) => clone(child, issuesOnly)) }
      : { ...arc, issuesOnly, books: [...arc.books] };
    branches.set(node.id, node);
    return node;
  }
  bookArcs.splice(0, bookArcs.length, ...curatedArcs.map((arc) => clone(arc)));
  wholeBookIds.clear();
  issueOnlyIds.clear();
  for (const arc of curatedArcs) {
    for (const id of ids(arc)) {
      wholeBookIds.add(id);
      if (arc.issuesOnly) issueOnlyIds.add(id);
    }
  }
  const slots = new Map<BookLeaf, Map<number, Book[]>>();
  for (const book of books) {
    const { arc } = book;
    if (!arc || wholeBookIds.has(book.id)) continue;
    let node = branches.get(arc.id);
    if (!node) {
      node = { id: 'imported-' + arc.id, title: arc.title, books: [] };
      branches.set(arc.id, node);
      bookArcs.push(node);
    }
    const order = arc.order ?? 1;
    if (!node.books || order <= node.books.length) continue;
    let positions = slots.get(node);
    if (!positions) {
      positions = new Map<number, Book[]>();
      slots.set(node, positions);
    }
    const copies = positions.get(order);
    if (copies) copies.push(book);
    else positions.set(order, [book]);
  }
  const alternatives: { key: string; copies: Book[] }[] = [];
  for (const [node, positions] of slots) {
    for (const [order, copies] of [...positions].sort(([a], [b]) => a - b)) {
      for (const book of copies) {
        node.books.push(book.id);
        wholeBookIds.add(book.id);
        if (node.issuesOnly) issueOnlyIds.add(book.id);
      }
      if (
        copies.length > 1 &&
        new Set(copies.map((book) => book.arc?.edition)).size === copies.length
      ) {
        alternatives.push({ key: node.id + ':' + order, copies });
      }
    }
  }
  return alternatives;
}

export type { BookArc, ReadingRoute, RouteGroup };
export {
  bookArcs,
  wholeBookIds,
  issueOnlyIds,
  routeGroups,
  routeByKey,
  routeEdition,
  connectBookArcs,
};
