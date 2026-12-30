import { action, atom, bind, wrap } from '@reatom/core';
import { $ } from '../shared/dom';
import { notify } from '../app/app';
import { bestCopy } from '../books/editions';
import { issueChoice } from './downloads';
import type { SmartControls } from './download-panel';

interface Arc {
  key: string;
  title: string;
  mode: 'all' | 'smart';
  cursor: number;
  books: readonly { id: string; title: string }[];
}

interface RangeInfo {
  issueId: string;
  bookId: string;
  first: number;
  last: number;
}

type Managed = RangeInfo & ({ smart: true; arc?: never } | { arc: true; smart?: never });
type Manual = Omit<RangeInfo, 'issueId'> & { issueId?: string; smart?: false; arc?: false };

type Entry = (Managed | Manual) & {
  id: string;
  title: string;
  reuse?: boolean;
  cancelled?: boolean;
};

type Download = Entry &
  (
    | { status: 'waiting'; retry: { token: string } }
    | { status?: 'ready' | 'downloading' | 'paused' | 'error'; retry?: never }
  );

interface Job {
  item: Download & Managed;
  key: string;
  title: string;
  cancelled?: boolean;
}

type ReadIssue = (issue: { id: string }) => boolean;
type Copy = { book: { id: string }; page: number; last: number };

// Состав арки и позицию берём из полного дерева независимо от фильтров полки.
// «Целиком» имеет приоритет над окном «По пять» для любого пересечения арок.
export function plan(
  arcs: readonly Arc[],
  read: ReadIssue,
  copy: (id: string) => Copy | null | undefined,
  items: readonly Download[],
  choice: (id: string, items: readonly Download[]) => Download | undefined,
  open: (item: Download) => boolean,
  previous?: string,
) {
  const pinned = new Set<string>();
  const managed = new Set<string>();
  for (const arc of arcs) {
    const ids = arc.mode === 'all' ? pinned : managed;
    for (const issue of arc.books) ids.add(String(issue.id));
  }
  const automatic = items.filter((item) => item.smart === true);
  const promote = new Set(automatic.filter((i) => pinned.has(i.issueId)).map((i) => i.issueId));
  const remove = automatic.filter(
    (i) => managed.has(i.issueId) && !pinned.has(i.issueId) && !open(i) && read({ id: i.issueId }),
  );

  // После передачи начинаем со следующей арки, даже если выпуск входил в несколько.
  const start = arcs.findIndex((arc) => arc.key === previous) + 1;
  const pending = new Set<string>();
  const windowIds = new Set<string>();
  const windows = new Map<string, RangeInfo[]>();
  let next: Job | undefined;
  let cancelled: Download | undefined;
  for (const arc of [...arcs.slice(start), ...arcs.slice(0, start)]) {
    const smart = arc.mode === 'smart';
    const seen = new Set<string>();
    const ranges: RangeInfo[] = [];
    if (smart) windows.set(arc.key, ranges);
    for (const issue of arc.books.slice(smart ? Math.max(0, arc.cursor || 0) : 0)) {
      const id = String(issue.id);
      if (seen.has(id) || (smart && read(issue))) continue;
      const source = copy(id);
      if (!source) continue;
      seen.add(id);
      const { book, page: first, last } = source;
      if (smart && !pinned.has(id)) {
        windowIds.add(id);
        ranges.push({ issueId: id, bookId: book.id, first, last });
      }
      const existing = choice(id, items);
      if (existing?.cancelled && existing.status === 'error') cancelled ??= existing;
      if (
        !existing ||
        ((existing.smart || existing.arc) &&
          existing.status !== 'ready' &&
          existing.status !== 'error')
      ) {
        pending.add(id);
        next ??= {
          key: arc.key,
          title: arc.title,
          item: existing ?? {
            id: book.id + ':' + first + '-' + last,
            bookId: book.id,
            first,
            last,
            title: issue.title,
            issueId: id,
            reuse: false,
            ...(pinned.has(id) ? { arc: true } : { smart: true }),
          },
        };
      }
      if (smart && seen.size === 5) break;
    }
  }
  if (cancelled) {
    next = undefined;
    windowIds.clear();
    windows.clear();
  }
  return { remove, promote, next, remaining: pending.size, windowIds, windows, pinned, cancelled };
}

type Background = Entry & ({ managed: true; issueId: string } | { managed?: false });

interface Snapshot {
  active: string | null;
  background: Background | null;
  items: Download[];
}

type Reserved = (entry: Entry, signal?: AbortSignal) => Promise<void>;
type Start = (
  item: Job['item'],
  existing: (items: Entry[]) => Entry | undefined,
  token: string | undefined,
  reserved: Reserved | undefined,
  shouldStart: () => boolean,
) => Promise<void>;

interface OfflineStore {
  ready: Promise<boolean>;
  snapshot(): Snapshot;
  background(): Background | null;
  subscribe(listener: (state: Snapshot) => void): () => void;
  cancel(id: string): void;
  pinArc(ids: Set<string>): Promise<void>;
  remove(id: string, issueId: string): Promise<void>;
  download: Start;
}

interface Downloads {
  readonly offline: boolean;
  setSmartControls(next: SmartControls): void;
}

interface SmartQueue {
  refresh(): void;
  pause(): void;
  resume(): void;
  canRetry(item: { id: string }): boolean;
  windowIds(): Set<string>;
  readingWindow(key: string): RangeInfo[];
  retry(token: string): Promise<void>;
  libraryReady(): void;
}

interface SmartEnvironment {
  PanelOffline?: OfflineStore;
  PanelDownloads?: Downloads;
  PanelSmart?: SmartQueue;
  PanelArcs?: { queues(): Arc[] };
  PanelTransfers?: { start: Start; stop(id: string): Promise<void> };
  PanelTranslations?: {
    smart(entry: Entry, signal: AbortSignal | undefined, selected: () => boolean): Promise<void>;
    refresh?(): void;
  };
  smartIsRead: ReadIssue;
}

const root = globalThis as typeof globalThis & SmartEnvironment;

function isOpen(item: Download) {
  const reader = $('#reader') as HTMLElement;
  if (reader.hidden) return false;
  // До отпускания ползунка открыта прежняя страница, даже если изменился предпросмотр.
  const book = reader.dataset?.bookId ?? location.hash.split('/')[1];
  const page = Number(reader.dataset?.page ?? ($('#seek') as HTMLInputElement).value);
  return book === item.bookId && page >= item.first && page <= item.last;
}

function backgroundStatus(job: Background) {
  return job.title + ' · В фоне только этот выпуск. Для следующих оставь Panel открытым.';
}

function errorMessage(error: unknown) {
  return error && typeof error === 'object' && 'message' in error
    ? String(error.message)
    : String(error);
}

function install(store: OfflineStore, downloads: Downloads) {
  const key = 'panel-arcs-paused-v1';
  const loaded = atom(false, 'downloads.smart.loaded');
  const paused = atom(false, 'downloads.smart.paused');
  const previous = atom<string | undefined>(undefined, 'downloads.smart.previous');
  const status = atom('', 'downloads.smart.status');
  const enabled = atom(false, 'downloads.smart.enabled');

  // Один проход владеет резервированием. Обновления во время передачи
  // требуют повторного расчёта сразу после завершения прохода.
  let running = false;
  let dirty = false;
  let active: Job | undefined;
  let timer: number | undefined;

  const queues = () => root.PanelArcs?.queues() || [];

  function planQueue(arcs: Arc[], items: Download[], after?: string) {
    return plan(arcs, root.smartIsRead, bestCopy, items, issueChoice, isOpen, after);
  }

  function showStatus(message = status()) {
    status.set(message);
    downloads.setSmartControls({
      enabled: enabled(),
      paused: paused(),
      status: message,
      pause,
      resume,
    });
  }

  function restore() {
    try {
      paused.set(localStorage.getItem(key) === '1');
    } catch {
      // При недоступном хранилище оставляем текущее значение вкладки.
    }
  }

  const setPaused = action((value: boolean) => {
    paused.set(value);
    try {
      localStorage.setItem(key, value ? '1' : '0');
    } catch {
      notify('Настройки загрузок действуют до закрытия страницы.');
    }
    refresh();
    if (!paused()) root.PanelTranslations?.refresh?.();
  }, 'downloads.smart.setPaused');

  function pause() {
    setPaused(true);
  }
  function resume() {
    setPaused(false);
  }

  function refresh() {
    clearTimeout(timer);
    if (!loaded()) return;
    const arcs = queues();
    enabled.set(arcs.length > 0);
    if (running) dirty = true;
    const job = store.background?.();
    if (active || job?.managed) {
      // Настройки могут измениться ещё при резервировании или после перезагрузки.
      // Ручное возобновление передачи не подчиняется паузе арок.
      const { windowIds, pinned } = planQueue(arcs, store.snapshot().items);
      const wanted = (id: string) => !paused() && (pinned.has(id) || windowIds.has(id));
      if (active && !wanted(active.item.issueId)) {
        active.cancelled = true;
        store.cancel(active.item.id);
      }
      if (job?.managed && !wanted(job.issueId)) {
        root.PanelTransfers?.stop(job.id).catch((error: unknown) => notify(errorMessage(error)));
      }
    }
    if (!enabled() || paused()) return showStatus(enabled() ? 'Загрузка арок приостановлена.' : '');
    showStatus();
    if (!running) timer = setTimeout(scheduledRun, 250);
  }

  const waiting = 'Продолжим после подключения к библиотеке.';
  function requestRetry() {
    showStatus(waiting);
    root.dispatchEvent(new Event('panel:retry-arc'));
  }

  async function run(retryToken?: string) {
    if (running) return;
    running = true;
    dirty = false;
    try {
      if (!(await wrap(store.ready))) return;
      while (!paused() && !dirty) {
        const state = store.snapshot();
        if (state.active) {
          showStatus(
            state.background?.managed
              ? backgroundStatus(state.background)
              : 'Ждём завершения загрузки.',
          );
          return;
        }
        const arcs = queues();
        if (!arcs.length) return;
        const { remove, promote, next, remaining, cancelled } = planQueue(
          arcs,
          state.items,
          previous(),
        );
        if (cancelled) {
          showStatus(
            'Загрузка арок остановлена. Нажми «Продолжить» у выпуска «' + cancelled.title + '».',
          );
          return;
        }
        if (promote.size) {
          await wrap(store.pinArc(promote));
          continue;
        }
        for (const item of remove) {
          if (paused() || dirty) return;
          if (!isOpen(item)) await wrap(store.remove(item.id, item.issueId));
        }
        if (paused() || dirty) return;
        if (!next) return showStatus('Очередь арок обновлена.');
        const { item } = next;
        if (item.status === 'waiting' && item.retry.token !== retryToken) return requestRetry();
        if (retryToken && item.retry?.token !== retryToken) return;
        if (!navigator.onLine || (!retryToken && downloads.offline)) return showStatus(waiting);

        showStatus(next.title + ' · ' + item.title + ' · Осталось ' + remaining);
        active = next;
        const translations = root.PanelTranslations;
        let translate: Reserved | undefined;
        if (item.smart && !item.status && translations) {
          const selected = bind(() => !next.cancelled && windowIds().has(item.issueId));
          translate = (entry, signal) => translations.smart(entry, signal, selected);
        }
        const start = root.PanelTransfers?.start || store.download;
        await wrap(
          start(
            item,
            (items) => issueChoice(item.issueId, items),
            retryToken,
            translate,
            bind(() => !paused() && !next.cancelled),
          ),
        );
        if (next.cancelled) return;
        previous.set(next.key);
        retryToken = undefined;
        active = undefined;
        const updated = store.snapshot();
        if (updated.background?.managed) showStatus(backgroundStatus(updated.background));
        if (updated.items.find((i) => i.id === item.id)?.status !== 'ready') return;
      }
    } catch (error) {
      if (!paused() && store.snapshot().items.some((i) => i.id === active?.item.id && i.retry)) {
        requestRetry();
      } else if (!paused()) showStatus(errorMessage(error));
      dirty = false;
    } finally {
      active = undefined;
      running = false;
      if (dirty) refresh();
    }
  }

  const scheduledRun = bind(() => run());

  // Снимок хранилища и открытая страница меняются независимо от настроек арки.
  function currentPlan() {
    if (!paused() && loaded()) {
      return planQueue(queues(), store.snapshot().items, previous());
    }
  }

  const windowIds = () => currentPlan()?.windowIds ?? new Set<string>();
  root.PanelSmart = {
    refresh,
    pause,
    resume,
    windowIds,
    canRetry: (item) => currentPlan()?.next?.item.id === item.id,
    readingWindow: (key) => currentPlan()?.windows.get(key) ?? [],
    retry: run,
    libraryReady: action(() => {
      loaded.set(true);
      refresh();
      root.PanelTranslations?.refresh?.();
    }, 'downloads.smart.libraryReady'),
  };

  restore();
  root.addEventListener(
    'storage',
    bind((event: StorageEvent) => {
      if (event.key === key || event.key === null) {
        restore();
        refresh();
      }
    }),
  );
  const onRefresh = bind(refresh);
  root.addEventListener('online', onRefresh);
  root.addEventListener('pageshow', onRefresh);
  root.addEventListener('panel:arcs', onRefresh);
  root.addEventListener(
    'panel:downloads',
    bind(() => {
      if (!running) refresh();
    }),
  );
  let busy = false;
  store.subscribe(
    bind((state: Snapshot) => {
      if (busy && !state.active && !running) refresh();
      busy = !!state.active;
    }),
  );
}

if (root.PanelOffline && root.PanelDownloads) install(root.PanelOffline, root.PanelDownloads);
