import { atom, batch, computed } from '@reatom/core';
import * as jsx from '@reatom/jsx';
import { mountPanel } from '../shared/mount-panel';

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

type Props = { state: () => ReaderState; actions: Actions };

function SymbolIcon({ id }: { id: string }) {
  return (
    <svg:svg class="i">
      <svg:use href={'#' + id} />
    </svg:svg>
  );
}

function FrameStatus({ state }: Pick<Props, 'state'>) {
  const activity = computed(() => state().frame.activity, 'reader.activity');
  const label = () =>
    activity() === 'loading'
      ? 'Загрузка страницы'
      : activity()
        ? 'Распознавание кадров'
        : undefined;
  return (
    <span id="frameStatus" role="status" aria-label={label} attr:title={label}>
      {() => {
        if (!activity()) return state().frame.status;
        const loading = activity() === 'loading';
        return (
          <svg:svg class={loading ? 'i loadingIcon' : 'i'} aria-hidden="true">
            <svg:use href={loading ? '#loadPage' : '#scanPage'} />
          </svg:svg>
        );
      }}
    </span>
  );
}

function TopBar({ state, actions }: Props) {
  const chapter = () => state().heading.chapter;
  const chapterLabel = () => {
    const current = chapter();
    return current
      ? 'Оглавление тома · ' + current.title + ' · ' + current.label
      : 'Оглавление тома';
  };
  const refineLabel = () =>
    state().refinement.busy ? 'Уточняем разметку и перевод…' : 'Уточнить разметку и перевод';
  return (
    <div class="readerBar top">
      <button
        id="returnBook"
        aria-label="В библиотеку"
        title="В библиотеку"
        on:click={actions.onClose}
      >
        <SymbolIcon id="back" />
      </button>
      <h2 id="readerTitle" hidden={() => !!chapter()}>
        {() => state().heading.title}
      </h2>
      <button
        id="readerChapters"
        aria-label={chapterLabel}
        aria-haspopup="dialog"
        hidden={() => !chapter()}
        on:click={actions.onChapters}
      >
        <span>
          <strong>{() => chapter()?.title}</strong>
          <small>{() => chapter()?.label}</small>
        </span>
        <SymbolIcon id="chevron" />
      </button>
      <FrameStatus state={state} />
      <button
        id="refinePage"
        aria-label={refineLabel}
        title={refineLabel}
        hidden={() => state().refinement.hidden}
        disabled={() => state().refinement.disabled}
        aria-busy={() => state().refinement.busy}
        on:click={actions.onRefine}
      >
        <svg:svg class="i" viewBox="0 0 24 24" aria-hidden="true">
          <svg:path d="M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5" />
          <svg:circle cx="11" cy="11" r="4.5" />
          <svg:path d="m14.5 14.5 3 3" />
        </svg:svg>
      </button>
      <button
        id="openReaderSettings"
        aria-label="Настройки чтения"
        title="Настройки чтения"
        aria-haspopup="dialog"
        aria-controls="readerSettings"
        aria-expanded={() => state().settings}
        on:click={actions.onSettings}
      >
        <svg:svg class="i" viewBox="0 0 24 24" aria-hidden="true">
          <svg:path d="M10 2h4l.6 2.5 2.6 1.5 2.5-.7 2 3.4-1.9 1.8v3l1.9 1.8-2 3.4-2.5-.7-2.6 1.5L14 22h-4l-.6-2.5L6.8 18l-2.5.7-2-3.4 1.9-1.8v-3L2.3 8.7l2-3.4 2.5.7 2.6-1.5Z" />
          <svg:circle cx="12" cy="12" r="3.3" />
        </svg:svg>
      </button>
      <button
        id="expand"
        aria-label="Полный экран"
        title="Полный экран"
        hidden={() => !state().fullscreen}
        on:click={actions.onFullscreen}
      >
        <SymbolIcon id="full" />
      </button>
    </div>
  );
}

// Сохраняем объекты Image движка. Повторный <img src=...> мог бы начать ещё один
// запрос страницы без кеширования или обратиться к уже отозванному URL перевода.
function bindImages(paper: HTMLDivElement, { page, translation, failure }: ReaderState) {
  const previous = paper.querySelector('#pageImage');
  const image = page.image;
  if (previous !== image) {
    image.id = 'pageImage';
    image.alt = page.alt;
    image.draggable = false;
    if (previous) previous.replaceWith(image);
    else paper.prepend(image);
  }
  image.hidden = !!failure;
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
}

function Paper({ state, actions }: Props) {
  const classes = () => {
    const { loading, wide, guided, frame } = state();
    return [
      loading && 'loading',
      wide && 'wide',
      guided && 'guided',
      frame.focused && 'focusedPanel',
    ]
      .filter(Boolean)
      .join(' ');
  };
  return (
    <div
      id="paper"
      class={classes}
      tabindex={-1}
      aria-label={() => state().frame.hint}
      on:click={actions.onPaper}
    >
      <div id="pageFail" hidden={() => !state().failure}>
        <p role="status">{() => state().failure?.message ?? 'Не удалось загрузить страницу'}</p>
        <button id="retry" class="primary" on:click={actions.onRetry}>
          Повторить
        </button>
        <button
          id="savedPages"
          class="primary"
          hidden={() => !state().failure?.saved}
          on:click={actions.onDownloads}
        >
          Открыть загрузки
        </button>
      </div>
    </div>
  );
}

function JumpForm({ state, actions }: Props) {
  return (
    <form
      id="jumpForm"
      hidden={() => !state().jump}
      on:submit={(event) => {
        event.preventDefault();
        const input = event.currentTarget.elements.namedItem('jump') as HTMLInputElement;
        actions.onJump(input.valueAsNumber);
      }}
    >
      <label for="jump">Страница</label>
      <input
        id="jump"
        inputmode="numeric"
        type="number"
        min={() => state().page.min}
        max={() => state().page.max}
        required
      />
      <button class="primary">Перейти</button>
      <button type="button" id="cancelJump" aria-label="Отмена" on:click={actions.onCancelJump}>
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
  const folio = () => {
    const { page, preview } = state();
    return page.cover && preview == null
      ? 'Обложка'
      : (preview ?? page.current) + ' / ' + page.total;
  };
  return (
    <div class="readerBar bottom">
      <button
        id="prevSheet"
        class="sheetArrow"
        aria-label={() => state().frame.previousSheet}
        title={() => state().frame.previousSheet}
        disabled={() => state().frame.disablePreviousSheet}
        on:click={() => actions.onStep(-1, true)}
      >
        <svg:svg class="i" viewBox="0 0 24 24" aria-hidden="true">
          <svg:path d="m11 5-7 7 7 7m9-14-7 7 7 7" />
        </svg:svg>
      </button>
      <button
        id="prevPage"
        aria-label={() => state().frame.previous}
        disabled={() => state().frame.disablePrevious}
        on:click={() => actions.onStep(-1)}
      >
        <SymbolIcon id="prev" />
      </button>
      <input
        id="seek"
        type="range"
        min={() => state().page.min}
        max={() => state().page.max}
        step="1"
        aria-label="Выбрать страницу"
        value={() => String(state().preview ?? state().page.current)}
        on:input={(event) => actions.onPreview(event.currentTarget.valueAsNumber)}
        on:change={(event) => actions.onSeek(event.currentTarget.valueAsNumber)}
      />
      <button
        id="folio"
        aria-label="Перейти к странице"
        title="Перейти к странице"
        on:click={actions.onToggleJump}
      >
        <span>{folio}</span>
        <SymbolIcon id="chevron" />
      </button>
      <button
        id="nextPage"
        aria-label={() => state().frame.next}
        disabled={() => state().frame.disableNext}
        on:click={() => actions.onStep(1)}
        on:touchstart={guardGap}
      >
        <SymbolIcon id="next" />
      </button>
      <button
        id="nextSheet"
        class="sheetArrow"
        aria-label="Следующая страница"
        title="Следующая страница"
        disabled={() => state().frame.disableNextSheet}
        on:click={() => actions.onStep(1, true)}
        on:touchstart={guardGap}
      >
        <svg:svg class="i" viewBox="0 0 24 24" aria-hidden="true">
          <svg:path d="m4 5 7 7-7 7m9-14 7 7-7 7" />
        </svg:svg>
      </button>
      <button
        id="translatePage"
        aria-label={() => state().translation.label}
        aria-pressed={() => state().translation.state === 'shown'}
        title={() => state().translation.label}
        data-state={() => state().translation.state}
        disabled={() => state().translationDisabled}
        on:click={actions.onTranslate}
        on:touchstart={guardGap}
      >
        <svg:svg class="i" viewBox="0 0 24 24" aria-hidden="true">
          <svg:path d="M2 5h12M8 2v3M5 8c1 3 3.5 6 6 7.5M12 5c-.9 5-4 9-9 12M12 21l5-12 5 12M14 17h6" />
        </svg:svg>
      </button>
    </div>
  );
}

function Reader({ state, actions }: Props) {
  return (
    <>
      <TopBar state={state} actions={actions} />
      <dialog
        id="readerSettings"
        aria-labelledby="readerSettingsTitle"
        on:close={actions.onSettingsClose}
        on:click={actions.onBackdrop}
      />
      <Paper state={state} actions={actions} />
      <JumpForm state={state} actions={actions} />
      <BottomBar state={state} actions={actions} />
      <div id="translationStatus" role="status">
        {() => state().message}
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
  const state = atom<ReaderState>(
    {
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
    },
    'reader.view',
  );
  mountPanel(panel, <Reader state={state} actions={actions} />);
  const paper = panel.querySelector<HTMLDivElement>('#paper')!;
  const input = panel.querySelector<HTMLInputElement>('#jump')!;
  bindImages(paper, state());
  input.value = String(state().page.current);

  function update(patch: Partial<ReaderState>) {
    const previous = state();
    const next = { ...previous, ...patch };
    // Движок сразу измеряет страницу, а при открытии формы вызывает focus и select.
    // Остальные изменения не должны сбрасывать ввод или подменять слои страницы.
    batch(() => state.set(next), true);
    if (
      previous.page !== next.page ||
      previous.translation !== next.translation ||
      previous.failure !== next.failure
    )
      bindImages(paper, next);
    if (previous.page !== next.page || previous.jump !== next.jump) {
      input.value = String(next.page.current);
    }
  }

  return {
    update,
    get state(): Readonly<ReaderState> {
      return state();
    },
  };
}
