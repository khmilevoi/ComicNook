import * as jsx from '@reatom/jsx';
import { action, atom, batch, bind, computed, type Atom } from '@reatom/core';
import {
  ArcCard,
  ArcHeader,
  ArcTrack,
  sameControls,
  type Card,
  type Cards,
  type Header,
  type Track,
} from '../arcs/arc-components';
import { BookCard, type BookCardProps } from './book-card';
import { Icon } from '../shared/book-controls';
import { keyedRows } from './library-rows';
import { mountPanel } from '../shared/mount-panel';

export const orders = {
  default: 'По порядку',
  recent: 'Недавно открытые',
  name: 'По названию',
  new: 'Новые в библиотеке',
};

export const syncLabels = {
  ok: ['connected', 'Прогресс сохранён на плате'],
  offline: ['disconnected', 'Нет связи с синхронизацией. Изменения остались на устройстве'],
  waiting: ['reconcile', 'Сохраняем изменения'],
  busy: ['reconcile', 'Проверяем прогресс на плате'],
} as const;

type SyncState = keyof typeof syncLabels;
type Group = 'all' | 'fav' | 'read';
type View = 'list' | 'grid';
type Mode = 'issues' | 'volumes';

interface LibraryActions {
  onAdd: () => void;
  onSearch: (query: string) => void;
  onFilter: (filter: Group) => void;
  onView: (view: View) => void;
  onOrder: (order: keyof typeof orders) => void;
  onCollection: (local: boolean) => void;
  onMode: (mode: Mode) => void;
  onSaved: () => void;
  onReset: () => void;
  onSync: () => void;
}

interface LibraryModel {
  query: string;
  view: View;
  order: keyof typeof orders;
  group: Group;
  local: boolean;
  mode: Mode;
  savedOnly: boolean;
  volumes?: number;
  issues?: number;
  canSync: boolean;
  total: number;
  emptyLibrary: boolean;
  resume?: { href: string; label: string; cover: string; title: string; detail: string };
  active: Track[];
  header: Header | null;
  cards?: Cards;
  books: BookCardProps[];
}

interface Downloads {
  label: string;
  busy: boolean;
  offline: boolean;
  open: () => void;
}

function libraryState(actions: LibraryActions) {
  return {
    actions,
    model: atom<LibraryModel | null>(null, 'library.model'),
    hasLocal: atom(false, 'library.hasLocal'),
    warning: atom('', 'library.warning'),
    sync: atom<SyncState | undefined>(undefined, 'library.sync'),
    downloads: atom<Downloads | undefined>(undefined, 'library.downloads'),
  };
}

type LibraryState = ReturnType<typeof libraryState>;

function Brand() {
  return (
    <svg:svg class="brand" role="img" aria-label="Panel" viewBox="0 0 188 57">
      <svg:path
        fill="currentColor"
        d="M0 43 16 11 51 1 35 33ZM5 50 8 44 37 36 50 10 57 8 41 40ZM11 57 14 51 43 43 56 17 63 15 47 47Z"
      />
      <svg:g fill="#fff" fill-rule="evenodd" transform="translate(74 9) skewX(-15)">
        <svg:path d="M0 0H15Q22 0 22 7V16Q22 24 14 24H9V39H0ZM9 7V17H11Q13 17 13 15V9Q13 7 11 7Z" />
        <svg:path d="M18 39 25 0H39L42 39H32.5L32.3 32H28L27 39ZM29 25H32L31.5 8Z" />
        <svg:path d="M44 39V0H53L59 19V0H67V39H58L52 20V39Z M70 0H89V8H79V15H87V23H79V31H89V39H70Z M92 0H101V31H111V39H92Z" />
      </svg:g>
    </svg:svg>
  );
}

function LibraryHeader({ model, actions, downloads }: LibraryState) {
  const open = atom(false, 'library.searchOpen');
  const input = (
    <input
      id="query"
      type="text"
      inputmode="search"
      autocomplete="off"
      placeholder={() =>
        !model()
          ? 'Поиск по библиотеке'
          : model()?.local
            ? 'Поиск по названию или номеру'
            : 'Поиск по аркам и выпускам'
      }
      aria-label="Поиск по библиотеке"
      value={() => model()?.query ?? ''}
      on:input={(event) => actions.onSearch(event.currentTarget.value)}
    />
  );
  const showDownloads = () => downloads()?.open();
  return (
    <>
      <header>
        <div class="wrap bar">
          <Brand />
          <button
            id="openDownloads"
            attr:class={() => (downloads()?.busy ? 'busy' : undefined)}
            aria-label="Загрузки"
            aria-haspopup="dialog"
            title="Загрузки"
            hidden={() => !downloads()}
            on:click={showDownloads}
          >
            <Icon id="getIcon" />
            <span>{() => downloads()?.label ?? 'Загрузки'}</span>
          </button>
          <button
            id="find"
            class="iconBtn"
            aria-expanded={open}
            aria-label="Поиск"
            on:click={() => {
              open.set(!open());
              if (open()) queueMicrotask(() => input.focus());
              else actions.onSearch('');
            }}
          >
            <Icon id="search" />
          </button>
          <div class={() => (open() ? 'searchbox open' : 'searchbox')} role="search">
            <Icon id="search" />
            {input}
            <button
              id="clear"
              hidden={() => !model()?.query}
              aria-label="Очистить поиск"
              on:click={() => {
                actions.onSearch('');
                input.focus();
              }}
            >
              <Icon id="cross" />
            </button>
          </div>
          <button class="primary" id="add" aria-label="Добавить" on:click={actions.onAdd}>
            <Icon id="plus" />
            <span>Добавить</span>
          </button>
        </div>
      </header>
      <button
        id="networkNote"
        hidden={() => !downloads()?.offline}
        aria-haspopup="dialog"
        on:click={showDownloads}
      >
        <Icon id="disconnected" />
        <span>{() => downloads() && 'Нет связи с платой · Загрузки'}</span>
        <Icon id="next" />
      </button>
    </>
  );
}

function libraryTools({ model, actions, sync }: LibraryState) {
  const group = () => model()?.group ?? 'all';
  const view = () => model()?.view ?? 'grid';
  const status = computed(() => {
    const state = sync();
    return state ? syncLabels[state] : (['reconcile', undefined] as const);
  }, 'library.syncStatus');

  function show(shelf: LibraryModel) {
    const label =
      shelf.local && shelf.mode === 'volumes'
        ? 'Все тома'
        : shelf.cards
          ? shelf.header
            ? 'Все ветки'
            : 'Все арки'
          : 'Все выпуски';
    // При смене полки Chromium перерисовывает скругления вместе с текстовым узлом.
    all.replaceChildren(document.createTextNode(label));
  }

  const all = (
    <button
      data-filter="all"
      aria-pressed={() => group() === 'all'}
      on:click={() => actions.onFilter('all')}
    >
      Все выпуски
    </button>
  );
  const content = (
    <div class="tools">
      <div class="group" aria-label="Фильтры" role="group">
        {all}
        <button
          data-filter="fav"
          aria-pressed={() => group() === 'fav'}
          on:click={() => actions.onFilter('fav')}
        >
          <Icon id="heart" />
          Избранное
        </button>
        <button
          data-filter="read"
          aria-pressed={() => group() === 'read'}
          on:click={() => actions.onFilter('read')}
        >
          <Icon id="done" />
          Прочитано
        </button>
      </div>
      <button
        id="syncNow"
        hidden={() => !model()?.canSync}
        type="button"
        attr:data-state={sync}
        attr:title={() => status()[1]}
        aria-label={() =>
          status()[1] ? status()[1] + '. Синхронизировать сейчас' : 'Синхронизировать прогресс'
        }
        on:click={actions.onSync}
      >
        {() => <Icon id={status()[0]} />}
      </button>
      <label class="order">
        <Icon id="sort" />
        <span id="orderText">
          {() => {
            const shelf = model();
            return shelf && orders[shelf.order];
          }}
        </span>
        <svg:svg class="i arrow">
          <svg:use href="#chevron" />
        </svg:svg>
        <select
          id="order"
          aria-label="Сортировка"
          value={() => model()?.order ?? 'default'}
          on:change={(event) => actions.onOrder(event.currentTarget.value as keyof typeof orders)}
        >
          {Object.entries(orders).map(([id, title]) => (
            <option value={id}>{title}</option>
          ))}
        </select>
      </label>
      <div class="views" role="group" aria-label="Вид библиотеки">
        <button
          data-view="grid"
          aria-pressed={() => view() === 'grid'}
          aria-label="Сетка"
          on:click={() => actions.onView('grid')}
        >
          <Icon id="tiles" />
        </button>
        <button
          data-view="list"
          aria-pressed={() => view() === 'list'}
          aria-label="Список"
          on:click={() => actions.onView('list')}
        >
          <Icon id="lines" />
        </button>
      </div>
    </div>
  );
  return { content, show };
}

function Navigation({ model, actions, hasLocal }: LibraryState) {
  const mode = () => model()?.mode ?? 'volumes';
  return (
    <div class="shelfNav">
      <div class="series" role="group" aria-label="Коллекции">
        {() =>
          hasLocal() && (
            <button
              data-series="@local"
              aria-pressed={() => model()?.local}
              on:click={() => actions.onCollection(true)}
            >
              <Icon id="pages" />
              На плате
            </button>
          )
        }
        <button
          data-series=""
          aria-pressed={() => (model() ? !model()?.local : undefined)}
          on:click={() => actions.onCollection(false)}
        >
          <Icon id="bolt" />
          Арки
        </button>
      </div>
      <div id="localShelf" hidden={() => !model()?.local}>
        <div class="modes" role="group" aria-label="Содержимое полки">
          <button
            data-mode="volumes"
            aria-pressed={() => mode() === 'volumes'}
            aria-controls="shelf"
            on:click={() => actions.onMode('volumes')}
          >
            Тома <span>{() => model()?.volumes}</span>
          </button>
          <button
            data-mode="issues"
            aria-pressed={() => mode() === 'issues'}
            aria-controls="shelf"
            on:click={() => actions.onMode('issues')}
          >
            Выпуски <span>{() => model()?.issues}</span>
          </button>
        </div>
        <button
          id="savedOnly"
          aria-pressed={() => model()?.savedOnly ?? false}
          aria-controls="shelf"
          on:click={actions.onSaved}
        >
          <Icon id="getIcon" />
          Скачано
        </button>
      </div>
    </div>
  );
}

function emptyMessage(model: LibraryModel) {
  const { local, mode, group, emptyLibrary, savedOnly, cards } = model;
  const volumes = local && mode === 'volumes';
  let title = 'Ничего не найдено',
    hint = 'Попробуй другое название или сбрось фильтры.';
  if (emptyLibrary) {
    title = 'Библиотека пуста';
    hint = 'Добавь первый выпуск по ссылке Marvel или его ID.';
  } else if (!model.query.trim() && group === 'all' && local && savedOnly) {
    title = volumes ? 'Нет скачанных томов' : 'Нет скачанных выпусков';
    hint = volumes
      ? 'Отдельно скачанные главы ищи в разделе «Выпуски».'
      : 'Скачай выпуск через меню «…» или из оглавления тома.';
  } else if (!model.query.trim() && group !== 'all') {
    title =
      group === 'fav'
        ? 'Здесь пока нет избранного'
        : volumes
          ? 'Нет прочитанных томов'
          : 'Нет прочитанных выпусков';
    hint = 'Нажми «…» рядом с названием и выбери нужную отметку.';
  }
  const action = emptyLibrary
    ? 'Добавить выпуск'
    : volumes
      ? 'Показать все тома'
      : cards
        ? 'Показать все арки'
        : 'Показать все выпуски';
  return { title, hint, action };
}

type ShelfItem = BookCardProps | Card | 'divider';

function shelfKey(item: ShelfItem) {
  if (item === 'divider') return item;
  if (!('label' in item)) return 'arc:' + item.id;
  return ['book', !!item.onOpen, item.id].join(':');
}

function shelfView({ model, actions }: LibraryState) {
  const resume = computed(() => model()?.resume, 'library.resume');
  const empty = computed(() => {
    const shelf = model();
    if (!shelf) return null;
    const { cards, books } = shelf;
    const size = cards ? cards.folders.length + cards.related.length : books.length;
    return size ? null : emptyMessage(shelf);
  }, 'library.empty');

  const tracks = <div class="arcTracks" />;
  const activeArcs = <section id="activeArcs" aria-label="Активные арки" hidden />;
  const arcView = <div id="arcView" hidden />;
  let currentHeader: Atom<Header> | undefined;
  const shelf = (
    <section
      id="shelf"
      aria-label={() => {
        const current = model();
        return current?.local && current.mode === 'volumes'
          ? 'Тома'
          : current?.cards
            ? 'Арки'
            : 'Выпуски';
      }}
      hidden={() => !!empty()}
    />
  );
  const showTracks = keyedRows<Track>(tracks, 'library.track', (current) => (
    <ArcTrack track={current} />
  ));
  const showRows = keyedRows<ShelfItem>(shelf, 'library.row', (current) => {
    const item = current();
    if (item === 'divider') return <h3 class="arcDivider">Читать отдельно</h3>;
    if ('label' in item) return <BookCard {...item} current={() => current() as BookCardProps} />;
    return <ArcCard card={() => current() as Card} />;
  });

  function show({ active, header, cards, books, view }: LibraryModel) {
    if (active.length && !tracks.isConnected) {
      activeArcs.replaceChildren(<h2>Активные арки</h2>, tracks);
    }
    showTracks(active, (track) => track.id);
    if (!active.length) activeArcs.replaceChildren();
    activeArcs.toggleAttribute('hidden', !active.length);

    arcView.toggleAttribute('hidden', !header);
    if (!header) {
      currentHeader = undefined;
      arcView.replaceChildren();
    } else if (currentHeader && sameControls(currentHeader(), header)) {
      currentHeader.set(header);
    } else {
      currentHeader = atom(header, 'library.arcHeader');
      arcView.replaceChildren(<ArcHeader header={currentHeader} />);
    }

    // Сразу задаём раскладку: она определяет размеры ленивых обложек
    // при их вставке и положение карточек при возврате из арки.
    if (view === 'list') shelf.classList.add('list');
    else shelf.removeAttribute('class');

    if (cards) {
      const { folders, related } = cards;
      showRows(related.length ? [...folders, 'divider', ...related] : folders, shelfKey);
    } else {
      showRows(books, shelfKey);
    }
  }

  const content = (
    <>
      <div class="resuming" hidden={() => !resume()}>
        <a id="resume" attr:href={() => resume()?.href} aria-label={() => resume()?.label}>
          <img alt="" attr:src={() => resume()?.cover} />
          <div>
            <strong>{() => resume()?.title}</strong>
            <span>{() => resume()?.detail}</span>
          </div>
          <Icon id="next" />
        </a>
      </div>
      {activeArcs}
      {arcView}
      {shelf}
      <section class="empty" hidden={() => !empty()}>
        <Icon id="search" />
        <h2>{() => empty()?.title}</h2>
        <p>{() => empty()?.hint}</p>
        <button class="secondary" on:click={actions.onReset}>
          {() => empty()?.action}
        </button>
      </section>
    </>
  );
  return { content, show };
}

export function mountLibrary(reader: Element, profile: Element, actions: LibraryActions) {
  const state = libraryState(actions);
  const { model, warning, hasLocal, sync, downloads } = state;
  const tools = libraryTools(state);
  const shelf = shelfView(state);
  const message = atom({ text: '', hidden: true }, 'library.toast');
  const toast = (
    <div role="status" id="toast" hidden={() => message().hidden}>
      {() => message().text}
    </div>
  );

  // Селекторы читалки требуют прямых детей body. Общий наблюдатель
  // подключаем до вставки соседних элементов с подписками.
  const main = document.createElement('main');
  main.className = 'wrap';
  reader.before(main);
  mountPanel(
    main,
    <>
      <p id="storageNote" hidden={() => !warning()} role="alert">
        {warning}
      </p>
      <div class="title">
        <h1>Моя библиотека</h1>
        <span id="total" aria-live="polite">
          {() => model()?.total}
        </span>
      </div>
      {tools.content}
      <Navigation {...state} />
      {shelf.content}
    </>,
  );
  main.before(<LibraryHeader {...state} />);
  profile.before(toast);

  let timer: number;
  return {
    show: action((next: LibraryModel) => {
      // Применяем видимость полки и состояние фильтров до вставки карточек.
      // Иначе браузер рассчитывает раскладку обложек на ещё скрытой полке.
      batch(() => model.set(next), true);
      tools.show(next);
      shelf.show(next);
    }, 'library.show'),
    enableLocal: () => hasLocal.set(true),
    sync: sync.set,
    downloads: downloads.set,
    storageWarning: warning.set,
    notify(text: string) {
      clearTimeout(timer);
      message.set({ text, hidden: false });
      timer = window.setTimeout(
        bind(() => message.set({ text, hidden: true })),
        2800,
      );
    },
  };
}
