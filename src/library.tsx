import { Fragment, render, type ContainerNode } from 'preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  ActiveArcs,
  ArcCards,
  ArcHeader,
  type Cards,
  type Header,
  type Track,
} from './arc-components';
import { BookCard, type BookCardProps } from './book-card';
import { Icon } from './book-controls';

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

interface LibraryProps {
  model: LibraryModel | null;
  revision: number;
  actions: LibraryActions;
  hasLocal: boolean;
  warning: string;
  sync?: SyncState;
  downloads?: Downloads;
}

function Brand() {
  return (
    <svg class="brand" role="img" aria-label="Panel" viewBox="0 0 188 57">
      <path
        fill="currentColor"
        d="M0 43 16 11 51 1 35 33ZM5 50 8 44 37 36 50 10 57 8 41 40ZM11 57 14 51 43 43 56 17 63 15 47 47Z"
      />
      <g fill="#fff" fill-rule="evenodd" transform="translate(74 9) skewX(-15)">
        <path d="M0 0H15Q22 0 22 7V16Q22 24 14 24H9V39H0ZM9 7V17H11Q13 17 13 15V9Q13 7 11 7Z" />
        <path d="M18 39 25 0H39L42 39H32.5L32.3 32H28L27 39ZM29 25H32L31.5 8Z" />
        <path d="M44 39V0H53L59 19V0H67V39H58L52 20V39Z M70 0H89V8H79V15H87V23H79V31H89V39H70Z M92 0H101V31H111V39H92Z" />
      </g>
    </svg>
  );
}

function LibraryHeader({ model, actions, downloads }: LibraryProps) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  return (
    <>
      <header>
        <div class="wrap bar">
          <Brand />
          <button
            id="openDownloads"
            class={downloads?.busy ? 'busy' : undefined}
            aria-label="Загрузки"
            aria-haspopup="dialog"
            title="Загрузки"
            hidden={!downloads}
            onClick={downloads?.open}
          >
            <Icon id="getIcon" />
            <span>{downloads?.label ?? 'Загрузки'}</span>
          </button>
          <button
            id="find"
            class="iconBtn"
            aria-expanded={open}
            aria-label="Поиск"
            onClick={() => {
              setOpen(!open);
              if (open) actions.onSearch('');
            }}
          >
            <Icon id="search" />
          </button>
          <div class={open ? 'searchbox open' : 'searchbox'} role="search">
            <Icon id="search" />
            <input
              id="query"
              ref={input}
              type="text"
              inputMode="search"
              autoComplete="off"
              placeholder={
                !model
                  ? 'Поиск по библиотеке'
                  : model.local
                    ? 'Поиск по названию или номеру'
                    : 'Поиск по аркам и выпускам'
              }
              aria-label="Поиск по библиотеке"
              value={model?.query ?? ''}
              onInput={(event) => actions.onSearch(event.currentTarget.value)}
            />
            <button
              id="clear"
              hidden={!model?.query}
              aria-label="Очистить поиск"
              onClick={() => {
                actions.onSearch('');
                input.current?.focus();
              }}
            >
              <Icon id="cross" />
            </button>
          </div>
          <button class="primary" id="add" aria-label="Добавить" onClick={actions.onAdd}>
            <Icon id="plus" />
            <span>Добавить</span>
          </button>
        </div>
      </header>
      <button
        id="networkNote"
        hidden={!downloads?.offline}
        aria-haspopup="dialog"
        onClick={downloads?.open}
      >
        <Icon id="disconnected" />
        <span>{downloads && 'Нет связи с платой · Загрузки'}</span>
        <Icon id="next" />
      </button>
    </>
  );
}

function Tools({ model, actions, sync, revision }: LibraryProps) {
  const group = model?.group ?? 'all';
  const view = model?.view ?? 'grid';
  const all =
    model?.local && model.mode === 'volumes'
      ? 'Все тома'
      : model?.cards
        ? model.header
          ? 'Все ветки'
          : 'Все арки'
        : 'Все выпуски';
  const [symbol, message] = sync ? syncLabels[sync] : ['reconcile', undefined];
  return (
    <div class="tools">
      <div class="group" aria-label="Фильтры" role="group">
        <button
          data-filter="all"
          aria-pressed={group === 'all'}
          onClick={() => actions.onFilter('all')}
        >
          {/* При полной смене полки обновляем текст, чтобы Chromium по-прежнему перерисовывал скругления фильтров. */}
          <Fragment key={revision}>{all}</Fragment>
        </button>
        <button
          data-filter="fav"
          aria-pressed={group === 'fav'}
          onClick={() => actions.onFilter('fav')}
        >
          <Icon id="heart" />
          Избранное
        </button>
        <button
          data-filter="read"
          aria-pressed={group === 'read'}
          onClick={() => actions.onFilter('read')}
        >
          <Icon id="done" />
          Прочитано
        </button>
      </div>
      <button
        id="syncNow"
        hidden={!model?.canSync}
        type="button"
        data-state={sync}
        title={message}
        aria-label={message ? message + '. Синхронизировать сейчас' : 'Синхронизировать прогресс'}
        onClick={actions.onSync}
      >
        <Icon id={symbol} />
      </button>
      <label class="order">
        <Icon id="sort" />
        <span id="orderText">{model && orders[model.order]}</span>
        <svg class="i arrow">
          <use href="#chevron" />
        </svg>
        <select
          id="order"
          aria-label="Сортировка"
          value={model?.order ?? 'default'}
          onChange={(event) => actions.onOrder(event.currentTarget.value as keyof typeof orders)}
        >
          {Object.entries(orders).map(([id, title]) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
      </label>
      <div class="views" role="group" aria-label="Вид библиотеки">
        <button
          data-view="grid"
          aria-pressed={view === 'grid'}
          aria-label="Сетка"
          onClick={() => actions.onView('grid')}
        >
          <Icon id="tiles" />
        </button>
        <button
          data-view="list"
          aria-pressed={view === 'list'}
          aria-label="Список"
          onClick={() => actions.onView('list')}
        >
          <Icon id="lines" />
        </button>
      </div>
    </div>
  );
}

function Navigation({ model, actions, hasLocal }: LibraryProps) {
  const mode = model?.mode ?? 'volumes';
  return (
    <div class="shelfNav">
      <div class="series" role="group" aria-label="Коллекции">
        {hasLocal && (
          <button
            data-series="@local"
            aria-pressed={model?.local}
            onClick={() => actions.onCollection(true)}
          >
            <Icon id="pages" />
            На плате
          </button>
        )}
        <button
          data-series=""
          aria-pressed={model ? !model.local : undefined}
          onClick={() => actions.onCollection(false)}
        >
          <Icon id="bolt" />
          Арки
        </button>
      </div>
      <div id="localShelf" hidden={!model?.local}>
        <div class="modes" role="group" aria-label="Содержимое полки">
          <button
            data-mode="volumes"
            aria-pressed={mode === 'volumes'}
            aria-controls="shelf"
            onClick={() => actions.onMode('volumes')}
          >
            Тома <span>{model?.volumes}</span>
          </button>
          <button
            data-mode="issues"
            aria-pressed={mode === 'issues'}
            aria-controls="shelf"
            onClick={() => actions.onMode('issues')}
          >
            Выпуски <span>{model?.issues}</span>
          </button>
        </div>
        <button
          id="savedOnly"
          aria-pressed={model?.savedOnly ?? false}
          aria-controls="shelf"
          onClick={actions.onSaved}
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

function Shelf({ model, actions }: Pick<LibraryProps, 'model' | 'actions'>) {
  const { resume, active = [], header = null, cards, books = [] } = model ?? {};
  const size = cards ? cards.folders.length + cards.related.length : books.length;
  const empty = model && !size ? emptyMessage(model) : null;
  const label = model?.local && model.mode === 'volumes' ? 'Тома' : cards ? 'Арки' : 'Выпуски';
  return (
    <>
      <div class="resuming" hidden={!resume}>
        <a id="resume" href={resume?.href} aria-label={resume?.label}>
          <img alt="" src={resume?.cover} />
          <div>
            <strong>{resume?.title}</strong>
            <span>{resume?.detail}</span>
          </div>
          <Icon id="next" />
        </a>
      </div>
      <section id="activeArcs" aria-label="Активные арки" hidden={!active.length}>
        <ActiveArcs tracks={active} />
      </section>
      <div id="arcView" hidden={!header}>
        <ArcHeader header={header} />
      </div>
      <section
        id="shelf"
        class={model?.view === 'list' ? 'list' : undefined}
        aria-label={label}
        hidden={!!empty}
      >
        {cards ? (
          <ArcCards {...cards} />
        ) : (
          books.map((book) => <BookCard key={book.id} {...book} />)
        )}
      </section>
      <section class="empty" hidden={!empty}>
        <Icon id="search" />
        <h2>{empty?.title}</h2>
        <p>{empty?.hint}</p>
        <button class="secondary" onClick={actions.onReset}>
          {empty?.action}
        </button>
      </section>
    </>
  );
}

function Library(props: LibraryProps) {
  const { model, actions, warning } = props;
  // Смена процента загрузки или статуса синхронизации не затрагивает карточки.
  const shelf = useMemo(() => <Shelf model={model} actions={actions} />, [model, actions]);
  return (
    <>
      <LibraryHeader {...props} />
      <main class="wrap">
        <p id="storageNote" hidden={!warning} role="alert">
          {warning}
        </p>
        <div class="title">
          <h1>Моя библиотека</h1>
          <span id="total" aria-live="polite">
            {model?.total}
          </span>
        </div>
        <Tools {...props} />
        <Navigation {...props} />
        {shelf}
      </main>
    </>
  );
}

// Селекторы режима чтения требуют прямых детей body. Ограничиваем корень
// узлами перед #reader, не отдавая Preact саму читалку и её диалоги.
function before(anchor: Element): ContainerNode {
  const parent: ContainerNode = anchor.parentNode!;
  return {
    nodeType: 1,
    parentNode: parent,
    firstChild: null,
    childNodes: [],
    insertBefore: (node, next) => parent.insertBefore(node, next ?? anchor),
    appendChild: (node) => parent.insertBefore(node, anchor),
    removeChild: (node) => parent.removeChild(node),
  };
}

export function mountLibrary(reader: Element, profile: Element, actions: LibraryActions) {
  const root = before(reader);
  const toast = before(profile);
  const props: LibraryProps = { model: null, revision: 0, hasLocal: false, warning: '', actions };
  function update(patch: Partial<LibraryProps>) {
    Object.assign(props, patch);
    render(<Library {...props} />, root);
  }
  function message(text: string, hidden: boolean) {
    render(
      <div role="status" id="toast" hidden={hidden}>
        {text}
      </div>,
      toast,
    );
  }
  update({});
  message('', true);
  let timer: number;
  return {
    show: (model: LibraryModel) => update({ model, revision: props.revision + 1 }),
    enableLocal: () => update({ hasLocal: true }),
    sync: (sync: SyncState) => update({ sync }),
    downloads: (downloads: Downloads) => update({ downloads }),
    storageWarning(warning: string) {
      if (warning !== props.warning) update({ warning });
    },
    notify(text: string) {
      clearTimeout(timer);
      message(text, false);
      timer = window.setTimeout(() => message(text, true), 2800);
    },
  };
}
