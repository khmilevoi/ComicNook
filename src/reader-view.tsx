import { render } from 'preact';
import { useMemo } from 'preact/hooks';

interface Heading {
  title: string;
  chapter?: { title: string; label: string };
}

interface Page {
  image: HTMLImageElement;
  alt: string;
  current: number;
  total: number;
  min: number;
  max: number;
  cover: boolean;
}

interface Frame {
  focused: boolean;
  hint: string;
  status: string;
  activity?: 'loading' | 'analysis';
  previous: string;
  next: string;
  previousSheet: string;
  disablePrevious: boolean;
  disableNext: boolean;
  disablePreviousSheet: boolean;
  disableNextSheet: boolean;
}

interface ReaderState {
  heading: Heading;
  page: Page;
  preview?: number;
  frame: Frame;
  guided: boolean;
  wide: boolean;
  loading: boolean;
  failure?: { message: string; saved: boolean };
  translation: {
    label: string;
    state: '' | 'pending' | 'ready' | 'shown';
    image?: HTMLImageElement;
  };
  translationDisabled: boolean;
  message: string;
  refinement: { hidden: boolean; disabled: boolean; busy: boolean };
  settings: boolean;
  fullscreen: boolean;
  jump: boolean;
}

interface Actions {
  onClose: () => void;
  onChapters: () => void;
  onRefine: () => void;
  onSettings: () => void;
  onSettingsClose: () => void;
  onBackdrop: (event: MouseEvent) => void;
  onFullscreen: () => void;
  onPaper: (event: MouseEvent) => void;
  onRetry: () => void;
  onDownloads: () => void;
  onStep: (direction: -1 | 1, sheet?: boolean) => void;
  onPreview: (value: number) => void;
  onSeek: (value: number) => void;
  onToggleJump: () => void;
  onCancelJump: () => void;
  onJump: (value: number) => void;
  onTranslate: () => void;
}

type Props = { state: ReaderState; actions: Actions };

function SymbolIcon({ id }: { id: string }) {
  return (
    <svg class="i">
      <use href={'#' + id} />
    </svg>
  );
}

function FrameStatus({ frame }: { frame: Frame }) {
  const loading = frame.activity === 'loading';
  const label = loading ? 'Загрузка страницы' : frame.activity ? 'Распознавание кадров' : undefined;
  return (
    <span id="frameStatus" role="status" aria-label={label} title={label}>
      {label ? (
        <svg class={loading ? 'i loadingIcon' : 'i'} aria-hidden="true">
          <use href={loading ? '#loadPage' : '#scanPage'} />
        </svg>
      ) : (
        frame.status
      )}
    </span>
  );
}

function TopBar({ state, actions }: Props) {
  const { heading, refinement, frame } = state;
  const { chapter } = heading;
  const refineLabel = refinement.busy
    ? 'Уточняем разметку и перевод…'
    : 'Уточнить разметку и перевод';
  return (
    <div class="readerBar top">
      <button
        id="returnBook"
        aria-label="В библиотеку"
        title="В библиотеку"
        onClick={actions.onClose}
      >
        <SymbolIcon id="back" />
      </button>
      <h2 id="readerTitle" hidden={!!chapter}>
        {heading.title}
      </h2>
      <button
        id="readerChapters"
        aria-label={
          chapter ? 'Оглавление тома · ' + chapter.title + ' · ' + chapter.label : 'Оглавление тома'
        }
        aria-haspopup="dialog"
        hidden={!chapter}
        onClick={actions.onChapters}
      >
        <span>
          <strong>{chapter?.title}</strong>
          <small>{chapter?.label}</small>
        </span>
        <SymbolIcon id="chevron" />
      </button>
      <FrameStatus frame={frame} />
      <button
        id="refinePage"
        aria-label={refineLabel}
        title={refineLabel}
        hidden={refinement.hidden}
        disabled={refinement.disabled}
        aria-busy={refinement.busy}
        onClick={actions.onRefine}
      >
        <svg class="i" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5" />
          <circle cx="11" cy="11" r="4.5" />
          <path d="m14.5 14.5 3 3" />
        </svg>
      </button>
      <button
        id="openReaderSettings"
        aria-label="Настройки чтения"
        title="Настройки чтения"
        aria-haspopup="dialog"
        aria-controls="readerSettings"
        aria-expanded={state.settings}
        onClick={actions.onSettings}
      >
        <svg class="i" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M10 2h4l.6 2.5 2.6 1.5 2.5-.7 2 3.4-1.9 1.8v3l1.9 1.8-2 3.4-2.5-.7-2.6 1.5L14 22h-4l-.6-2.5L6.8 18l-2.5.7-2-3.4 1.9-1.8v-3L2.3 8.7l2-3.4 2.5.7 2.6-1.5Z" />
          <circle cx="12" cy="12" r="3.3" />
        </svg>
      </button>
      <button
        id="expand"
        aria-label="Полный экран"
        title="Полный экран"
        hidden={!state.fullscreen}
        onClick={actions.onFullscreen}
      >
        <SymbolIcon id="full" />
      </button>
    </div>
  );
}

// Сохраняем объекты Image движка. Повторный <img src=...> мог бы начать ещё один
// запрос страницы без кеширования или обратиться к уже отозванному URL перевода.
function bindImages(page: Page, translation: ReaderState['translation'], failed: boolean) {
  return (paper: HTMLDivElement | null) => {
    if (!paper) return;
    const previous = paper.querySelector('#pageImage');
    const image = page.image;
    if (previous !== image) {
      image.id = 'pageImage';
      image.alt = page.alt;
      image.draggable = false;
      if (previous) previous.replaceWith(image);
      else paper.prepend(image);
    }
    image.hidden = failed;
    const shown = translation.state === 'shown';
    image.style.visibility = shown ? 'hidden' : '';
    const copy = translation.image;
    const oldCopy = paper.querySelector('.translatedPage');
    if (oldCopy !== copy) {
      oldCopy?.remove();
      if (copy) {
        copy.className = 'translatedPage';
        copy.draggable = false;
        copy.alt = page.alt + ' · Перевод';
        image.after(copy);
      }
    }
    if (copy) copy.hidden = !shown;
  };
}

function Paper({ state, actions }: Props) {
  const { frame, loading, guided, wide, failure, page, translation } = state;
  const images = useMemo(
    () => bindImages(page, translation, !!failure),
    [page, translation, failure],
  );
  const classes = [
    loading && 'loading',
    wide && 'wide',
    guided && 'guided',
    frame.focused && 'focusedPanel',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div
      id="paper"
      ref={images}
      class={classes || undefined}
      tabIndex={-1}
      aria-label={frame.hint}
      onClick={actions.onPaper}
    >
      <div id="pageFail" hidden={!failure}>
        <p role="status">{failure?.message ?? 'Не удалось загрузить страницу'}</p>
        <button id="retry" class="primary" onClick={actions.onRetry}>
          Повторить
        </button>
        <button
          id="savedPages"
          class="primary"
          hidden={!failure?.saved}
          onClick={actions.onDownloads}
        >
          Открыть загрузки
        </button>
      </div>
    </div>
  );
}

function JumpForm({ state: { page, jump }, actions }: Props) {
  return (
    <form
      id="jumpForm"
      hidden={!jump}
      onSubmit={(event) => {
        event.preventDefault();
        const input = event.currentTarget.elements.namedItem('jump') as HTMLInputElement;
        actions.onJump(input.valueAsNumber);
      }}
    >
      <label for="jump">Страница</label>
      <input
        id="jump"
        inputMode="numeric"
        type="number"
        min={page.min}
        max={page.max}
        required
        value={page.current}
      />
      <button class="primary">Перейти</button>
      <button type="button" id="cancelJump" aria-label="Отмена" onClick={actions.onCancelJump}>
        <SymbolIcon id="cross" />
      </button>
    </form>
  );
}

// Мобильный браузер может перенаправить касание зазора соседней кнопке.
function guardGap(event: TouchEvent & { currentTarget: HTMLButtonElement }) {
  const { clientX } = event.changedTouches[0];
  const { left, right } = event.currentTarget.getBoundingClientRect();
  if (clientX < left || clientX >= right) event.preventDefault();
}

function BottomBar({ state, actions }: Props) {
  const { page, preview, frame, translation } = state;
  const folio =
    page.cover && preview == null ? 'Обложка' : (preview ?? page.current) + ' / ' + page.total;
  return (
    <div class="readerBar bottom">
      <button
        id="prevSheet"
        class="sheetArrow"
        aria-label={frame.previousSheet}
        title={frame.previousSheet}
        disabled={frame.disablePreviousSheet}
        onClick={() => actions.onStep(-1, true)}
      >
        <svg class="i" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m11 5-7 7 7 7m9-14-7 7 7 7" />
        </svg>
      </button>
      <button
        id="prevPage"
        aria-label={frame.previous}
        disabled={frame.disablePrevious}
        onClick={() => actions.onStep(-1)}
      >
        <SymbolIcon id="prev" />
      </button>
      <input
        id="seek"
        type="range"
        min={page.min}
        max={page.max}
        step="1"
        aria-label="Выбрать страницу"
        value={String(preview ?? page.current)}
        onInput={(event) => actions.onPreview(event.currentTarget.valueAsNumber)}
        onChange={(event) => actions.onSeek(event.currentTarget.valueAsNumber)}
      />
      <button
        id="folio"
        aria-label="Перейти к странице"
        title="Перейти к странице"
        onClick={actions.onToggleJump}
      >
        <span>{folio}</span>
        <SymbolIcon id="chevron" />
      </button>
      <button
        id="nextPage"
        aria-label={frame.next}
        disabled={frame.disableNext}
        onClick={() => actions.onStep(1)}
        onTouchStart={guardGap}
      >
        <SymbolIcon id="next" />
      </button>
      <button
        id="nextSheet"
        class="sheetArrow"
        aria-label="Следующая страница"
        title="Следующая страница"
        disabled={frame.disableNextSheet}
        onClick={() => actions.onStep(1, true)}
        onTouchStart={guardGap}
      >
        <svg class="i" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m4 5 7 7-7 7m9-14 7 7-7 7" />
        </svg>
      </button>
      <button
        id="translatePage"
        aria-label={translation.label}
        aria-pressed={translation.state === 'shown'}
        title={translation.label}
        data-state={translation.state}
        disabled={state.translationDisabled}
        onClick={actions.onTranslate}
        onTouchStart={guardGap}
      >
        <svg class="i" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M2 5h12M8 2v3M5 8c1 3 3.5 6 6 7.5M12 5c-.9 5-4 9-9 12M12 21l5-12 5 12M14 17h6" />
        </svg>
      </button>
    </div>
  );
}

function Reader({ state, actions }: Props) {
  const {
    heading,
    frame,
    refinement,
    settings,
    fullscreen,
    loading,
    wide,
    guided,
    failure,
    page,
    jump,
    preview,
    translation,
    translationDisabled,
  } = state;
  // Превью ползунка не затрагивает изображение и диалог. При обновлении статусов
  // сохраняем незавершённый ввод номера страницы и нативное выделение текста.
  const top = useMemo(
    () => <TopBar state={state} actions={actions} />,
    [actions, heading, frame, refinement, settings, fullscreen],
  );
  const paper = useMemo(
    () => <Paper state={state} actions={actions} />,
    [actions, frame, loading, wide, guided, failure, page, translation],
  );
  const form = useMemo(() => <JumpForm state={state} actions={actions} />, [actions, page, jump]);
  const bottom = useMemo(
    () => <BottomBar state={state} actions={actions} />,
    [actions, page, frame, preview, translation, translationDisabled],
  );
  return (
    <>
      {top}
      <dialog
        id="readerSettings"
        aria-labelledby="readerSettingsTitle"
        onClose={actions.onSettingsClose}
        onClick={actions.onBackdrop}
      />
      {paper}
      {form}
      {bottom}
      <div id="translationStatus" role="status">
        {state.message}
      </div>
    </>
  );
}

export function mountReader(
  panel: HTMLElement,
  actions: Actions,
  fullscreen: boolean,
  placeholder: HTMLImageElement,
) {
  let state: ReaderState = {
    heading: { title: '' },
    page: { image: placeholder, alt: '', current: 1, total: 1, min: 1, max: 1, cover: false },
    frame: {
      focused: false,
      hint: 'Смахни для смены страницы, нажми для показа или скрытия меню',
      status: '',
      previous: 'Назад на страницу',
      next: 'Вперёд на страницу',
      previousSheet: 'Предыдущая страница',
      disablePrevious: false,
      disableNext: false,
      disablePreviousSheet: false,
      disableNextSheet: false,
    },
    guided: false,
    wide: false,
    loading: false,
    translation: { label: 'Перевести на русский', state: '' },
    translationDisabled: false,
    message: '',
    refinement: { hidden: true, disabled: false, busy: false },
    settings: false,
    fullscreen,
    jump: false,
  };
  function update(patch: Partial<ReaderState>) {
    state = { ...state, ...patch };
    render(<Reader state={state} actions={actions} />, panel);
  }
  update({});
  return {
    update,
    get state(): Readonly<ReaderState> {
      return state;
    },
  };
}
