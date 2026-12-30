import { defaults } from '../app/app';
import { bookArcs, routeByKey, routeEdition } from './book-arcs';
import type { BookArc, ReadingRoute, RouteGroup } from './book-arcs';
import { guideConfig } from '../app/profile';

interface ArcIssue {
  id: string;
  title: string;
  series?: string;
  localIssue?: boolean;
}

type GuideNode = {
  id: string;
  title?: string;
  before?: string[];
} & (
  | { children: GuideNode[]; chapter?: never; extra?: never }
  | { chapter: string; children?: never; extra?: never }
  | { extra: string; children?: never; chapter?: never }
);

interface GuideConfig {
  key: string;
  title: string;
  extended: string;
  tree: GuideNode[];
}

interface ArcNode<Issue> {
  id: string;
  title?: string;
  books: Issue[];
  children: ArcNode<Issue>[];
}

interface CatalogNode<Issue> extends ArcNode<Issue> {
  children: CatalogNode<Issue>[];
  related?: CatalogNode<Issue>[];
  editions?: CatalogNode<Issue>[];
  heading?: string;
  readingKey?: string;
  label?: string;
  caption?: string;
  note?: string;
}

type RouteChoice = (group: RouteGroup) => string | undefined;

const arcGuide: GuideConfig = guideConfig;

// Порядок внутри главы задаёт путеводитель, в том числе для пересекающихся серий.
function arcTree<Issue extends ArcIssue>(books: readonly Issue[]): ArcNode<Issue> {
  const entries: readonly { id: string; chapter?: string }[] = defaults;
  const guide = new Map(entries.map((issue, index) => [issue.id, index]));
  const chapters = new Map<string, Issue[]>();
  const extras = new Map<string, Issue[]>();
  const other: Issue[] = [];
  for (const book of books) {
    const index = guide.get(String(book.id));
    const chapter = index === undefined ? undefined : entries[index]?.chapter;
    const local = /^local-(.+)-(\d+)$/.exec(book.id);
    const key = chapter || local?.[1];
    if (!key) {
      other.push(book);
      continue;
    }
    const map = chapter ? chapters : extras;
    const items = map.get(key);
    if (items) items.push(book);
    else map.set(key, [book]);
  }
  for (const issues of chapters.values()) {
    // В главы попадают только выпуски, найденные в путеводителе.
    issues.sort((a, b) => guide.get(String(a.id))! - guide.get(String(b.id))!);
  }
  const page = (issue: Issue) => Number(issue.id.split('-').pop());
  for (const issues of extras.values()) issues.sort((a, b) => page(a) - page(b));

  const leaf = (id: string, title: string | undefined, books: Issue[] = []): ArcNode<Issue> => ({
    id,
    title,
    books,
    children: [],
  });
  const branch = (id: string, title: string | undefined, ...items: ArcNode<Issue>[]) => {
    const children = items.filter((item) => item.books.length);
    return { id, title, children, books: children.flatMap((child) => child.books) };
  };
  function take(map: Map<string, Issue[]>, key: string | undefined) {
    if (key === undefined) return [];
    const items = map.get(key);
    map.delete(key);
    return items || [];
  }
  function guideNode({
    id,
    title,
    children,
    chapter,
    extra,
    before = [],
  }: GuideNode): ArcNode<Issue> {
    if (children) return branch(id, title, ...children.map(guideNode));
    const first = before.flatMap((key) => take(extras, key));
    const items = chapter ? take(chapters, chapter) : take(extras, extra);
    return leaf(id, title || chapter, [...first, ...items]);
  }
  function localArc({ id, title, children, books }: BookArc): ArcNode<Issue> {
    if (children) return branch(id, title, ...children.map(localArc));
    const items = books.flatMap((key) => take(extras, key));
    return leaf(id, title || items[0]?.title, items);
  }
  return branch(
    'root',
    'Все арки',
    ...arcGuide.tree.map(guideNode),
    ...Array.from(chapters, ([title, items]) => leaf('chapter-' + title, title, items)),
    ...bookArcs.map(localArc),
    ...Array.from(extras, ([key, items]) =>
      leaf('side-' + key, items[0].series || items[0].title, items),
    ),
    leaf('other', 'Вне арок', other),
  );
}

function extendedArc<Issue extends ArcIssue>(local: ArcNode<Issue>): ArcNode<Issue> | null {
  const children = local.children.filter((node) => !bookArcs.some((arc) => arc.id === node.id));
  const books = children.flatMap((child) => child.books);
  if (!books.some((issue) => issue.localIssue)) return null;
  return { id: 'extended', title: arcGuide.extended, children, books };
}

// Маршрут может заменить один том сборником, сохранив остальные тома серии.
function routesFor<Issue extends ArcIssue>(board: ArcNode<Issue>, group: RouteGroup) {
  const series = board.children.find((node) => node.id === group.id);
  return group.routes.flatMap<ArcNode<Issue> & ReadingRoute>((route) => {
    const source = board.children.find((node) => node.id === (route.source || route.id));
    if (!source) return [];
    if (!route.replace) return [{ ...source, ...route }];
    const prologue = (route.prepend || [])
      .map((id) => series?.books.find((issue) => issue.id === 'local-' + id + '-1'))
      .filter((issue) => issue !== undefined);
    const volume = {
      ...source,
      title: route.subtitle || source.title,
      books: [...prologue, ...source.books],
    };
    const children = [...(series?.children || [])];
    const index = children.findIndex((node) => node.id === route.replace);
    if (index < 0) children.unshift(volume);
    else children[index] = volume;
    return [{ ...route, children, books: children.flatMap((child) => child.books) }];
  });
}

function readingTree<Issue extends ArcIssue>(board: ArcNode<Issue>, choice: RouteChoice) {
  const seen = new Set<RouteGroup>();
  const children = board.children.flatMap((node) => {
    const group = routeByKey.get('local:' + node.id)?.group;
    if (!group) return [node];
    if (seen.has(group)) return [];
    seen.add(group);
    const routes = routesFor(board, group);
    const selected = routeEdition(choice(group));
    return routes.find((item) => 'local:' + item.id === selected) || routes[0] || [];
  });
  return { ...board, children, books: children.flatMap((child) => child.books) };
}

function arcCatalog<Issue extends ArcIssue>(
  issues: readonly Issue[],
  local: readonly Issue[],
  choice: RouteChoice = () => undefined,
) {
  function route(node: ArcNode<Issue>, name: string): CatalogNode<Issue> {
    return {
      ...node,
      id: name + ':' + node.id,
      children: node.children.map((child) => route(child, name)),
    };
  }
  const main = route(arcTree(issues), arcGuide.key);
  main.title = arcGuide.title;
  const board = arcTree(local);
  const extended = extendedArc(board);
  const children: CatalogNode<Issue>[] = [];
  if (main.books.length) {
    if (extended) main.related = [route(extended, 'local')];
    children.push(main);
  } else if (extended) children.push(route(extended, 'local'));
  for (const node of readingTree(board, choice).children) {
    const group = routeByKey.get('local:' + node.id)?.group;
    if (group) {
      const editions = routesFor(board, group).map((item) => route(item, 'local'));
      children.push({
        ...route(node, 'local'),
        id: 'local:' + group.id,
        title: group.title,
        heading: group.heading,
        readingKey: 'local:' + node.id,
        editions,
      });
    } else if (bookArcs.some((arc) => arc.id === node.id)) children.push(route(node, 'local'));
  }
  return { id: 'catalog', title: 'Все арки', children };
}

export { arcTree, arcCatalog, extendedArc, routesFor, readingTree };
