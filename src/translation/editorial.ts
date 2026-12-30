import { reviewedLayout, type Region } from './reviewed-layout';

interface Book {
  id: string;
  pages: number;
  local?: boolean;
}

interface PageOptions {
  ordered?: boolean;
  cover?: boolean;
  editorial?: boolean;
}

type EditionPage = [sha256: string, frames: Region[], text: Region[], options?: PageOptions];

interface Edition {
  version: 1;
  id: string;
  count: number;
  pages: Partial<Record<number, EditionPage>>;
}

interface EditorialEnvironment {
  navigator?: Pick<Navigator, 'onLine'>;
  PanelDownloads?: { offline?: boolean };
  location?: Pick<Location, 'protocol'>;
  caches?: Pick<CacheStorage, 'open'>;
  fetch?: typeof fetch;
}

export function editorialLayout(book: Book, page: number, sha256?: string, remote?: Edition) {
  if (!Number.isInteger(page) || page < 1 || page > book.pages) return;
  const row = remote?.id === book.id && remote.count === book.pages && remote.pages[page];
  if (!row || (sha256 && row[0] !== sha256)) return;
  const [, frames, text, { ordered = true, cover = page === 1, editorial = true } = {}] = row;
  const layout = reviewedLayout([frames, text]);
  if (ordered) {
    layout.dialogues.forEach((box, index) => {
      box.readingIndex = index;
    });
  }
  return editorial ? { ...layout, editorial: book.id, cover } : { ...layout, cover };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10000;
}

function validRegion(row: unknown, frame: boolean): row is Region {
  if (!isList(row) || row.length < 4 || row.length > 132 || !row.every(isCoordinate)) return false;
  const [l, t, r, b] = row;
  if (l >= r || t >= b) return false;
  if (row.length === 4) return true;
  if (!frame) return row.length === 8 && row[4] < row[6] && row[5] < row[7];
  if (row.length < 10 || row.length % 2) return false;
  let area = 0;
  for (let i = 4, j = row.length - 2; i < row.length; j = i, i += 2) {
    const x = row[i],
      y = row[i + 1];
    if (x < l || x > r || y < t || y > b) return false;
    area += x * row[j + 1] - y * row[j];
  }
  return area !== 0;
}

function validPage(row: unknown): row is EditionPage {
  if (!isList(row) || (row.length !== 3 && row.length !== 4)) return false;
  const [sha, frames, text, options = {}] = row;
  if (
    !isRecord(options) ||
    Object.entries(options).some(
      ([name, value]) =>
        !['ordered', 'editorial', 'cover'].includes(name) || typeof value !== 'boolean',
    )
  )
    return false;
  return (
    typeof sha === 'string' &&
    /^[a-f0-9]{64}$/.test(sha) &&
    isList(frames) &&
    frames.length <= 128 &&
    frames.every((box) => validRegion(box, true)) &&
    isList(text) &&
    (frames.length > 0 || text.length === 0) &&
    text.length <= 512 &&
    text.every((box) => validRegion(box, false))
  );
}

function validEdition(data: unknown, book: Book): data is Edition {
  if (
    !isRecord(data) ||
    data.version !== 1 ||
    data.id !== book.id ||
    data.count !== book.pages ||
    data.count > 10000 ||
    !isRecord(data.pages)
  )
    return false;
  for (const [key, row] of Object.entries(data.pages)) {
    if (!/^[1-9]\d*$/.test(key) || Number(key) > book.pages || !validPage(row)) return false;
  }
  return true;
}

async function readEdition(response: Response, book: Book) {
  const max = 2 * 1024 * 1024;
  if (
    response.status !== 200 ||
    response.redirected ||
    Number(response.headers.get('Content-Length')) > max
  )
    return;
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > max) return;
  const data: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (validEdition(data, book)) return data;
}

// Снимок переживает обновление оболочки. Никогда не заменяем его ответом с ошибкой.
export function createEditorialStore(env: EditorialEnvironment, changed: (id: string) => void) {
  const snapshots = new Map<string, { data: Edition; etag: string | null }>();
  const pending = new Map<string, Promise<void>>();
  const expires = new Map<string, number>();
  const online = () => env.navigator?.onLine !== false && !env.PanelDownloads?.offline;

  async function load(book: Book) {
    const id = book.id;
    const url = '/api/translation/' + id + '/layout';
    const accept = (data: Edition, etag: string | null) => {
      snapshots.set(id, { data, etag });
      changed(id);
    };
    let cache: Cache | undefined;
    let etag = snapshots.get(id)?.etag;
    try {
      cache = await env.caches?.open('panel-editorial-v1');
      const cached = !snapshots.has(id) && (await cache?.match(url));
      const saved = cached && (await readEdition(cached, book));
      if (saved) {
        etag = cached.headers.get('ETag');
        accept(saved, etag);
      }
    } catch {
      // Память браузера недоступна, пробуем сервер.
    }
    if (!online() || !env.fetch) return;
    const headers: Record<string, string> = {};
    if (etag && /^"[a-f0-9]{64}"$/.test(etag)) headers['If-None-Match'] = etag;
    const response = await env.fetch(url, {
      headers,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
    });
    if (response.status !== 304) {
      const latest = await readEdition(cache ? response.clone() : response, book);
      if (!latest) return;
      accept(latest, response.headers.get('ETag'));
      if (cache) await cache.put(url, response);
    }
  }

  const supported = (book: Book) =>
    book.local &&
    env.fetch &&
    /^https?:$/.test(env.location?.protocol ?? '') &&
    /^[a-z0-9][a-z0-9-]{0,80}$/.test(book.id);
  const known = (book: Book | undefined) =>
    !book || !supported(book) || snapshots.get(book.id)?.data.count === book.pages;

  function prepare(book: Book | undefined) {
    if (!book || !supported(book)) return;
    const id = book.id;
    const current = pending.get(id);
    if (current) return current;
    const expiry = expires.get(id);
    if (expiry !== undefined && expiry > Date.now()) return;
    expires.set(id, Date.now() + 60000);
    const job = load(book)
      .catch(() => {})
      .finally(() => pending.delete(id));
    pending.set(id, job);
    return job;
  }
  return {
    prepare,
    known,
    get: (id: string) => snapshots.get(id)?.data,
    invalidate: () => expires.clear(),
  };
}
