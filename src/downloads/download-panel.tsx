import { action, atom, batch, computed, withMemo } from '@reatom/core';
import * as jsx from '@reatom/jsx';
import { CloseButton, Icon } from '../shared/book-controls';
import { bytes } from './download-presentation';
import { mountPanel } from '../shared/mount-panel';

interface Row {
  id: string;
  title: string;
  label: string;
  text: string;
  hidden: boolean;
  max: number;
  value: number | null;
  href?: string;
  failedPage?: { href: string; page: number };
  pause?: boolean;
  translationPaused?: boolean;
  translationDisabled?: boolean;
  disabled: boolean;
  erase?: string;
  erasing: boolean;
}

interface Group {
  key: string;
  cover: string;
  row: Row;
  copies: Row[];
  children: Group[];
}

interface Actions {
  close: () => void;
  read: (event: Event & { currentTarget: HTMLAnchorElement }) => void;
  toggle: (id: string) => void;
  toggleTranslation: (id: string) => void;
  erase: (id: string) => void;
  install: () => void;
}

interface PanelProps {
  revision: number;
  groups: Group[];
  actions: Actions;
  ready: boolean;
  used: number;
  available: number;
  limit: number;
  notice: string;
  secureLink?: string;
  error: string;
  showInstall: boolean;
  canInstall: boolean;
  help: string;
}

export interface SmartControls {
  enabled: boolean;
  paused: boolean;
  status: string;
  pause: () => void;
  resume: () => void;
}

// Обновление прогресса не должно отсоединять кнопки с фокусом или закрывать details.
// Удалённые строки не переиспользуем: после размонтирования их подписки уже сняты.
function keyedRows<T>(
  name: string,
  rows: () => T[],
  key: (row: T) => string,
  view: (row: () => T, id: string) => jsx.JSX.Element,
) {
  const index = computed(() => new Map(rows().map((row) => [key(row), row])), name + '.index');
  const nodes = computed<Map<string, jsx.JSX.Element>>((previous) => {
    const next = new Map<string, jsx.JSX.Element>();
    for (const [id, initial] of index()) {
      const node = previous?.get(id) ?? view(() => index().get(id) ?? initial, id);
      next.set(id, node);
    }
    return next;
  }, name + '.nodes');
  return computed(() => [...nodes().values()], name).extend(withMemo());
}

function when(visible: () => boolean, view: () => jsx.JSX.Element) {
  const shown = computed(visible, 'downloads.visible');
  return () => shown() && view();
}

type ActionsSource = () => Actions;

function RowContent({ row, actions }: { row: () => Row; actions: ActionsSource }) {
  return (
    <>
      <strong>{() => row().label}</strong>
      <small>{() => row().text}</small>
      <progress
        aria-label={() => row().title}
        hidden={() => row().hidden}
        max={() => row().max}
        attr:value={() => row().value}
      />
      <nav>
        {when(
          () => !!row().href,
          () => (
            <a
              aria-label={() => 'Читать · ' + row().title}
              href={() => row().href}
              on:click={(event) => actions().read(event)}
            >
              <Icon id="pages" />
              Читать
            </a>
          ),
        )}
        {when(
          () => !row().href && row().pause !== undefined,
          () => (
            <button disabled={() => row().disabled} on:click={() => actions().toggle(row().id)}>
              {() => (row().pause ? 'Приостановить' : 'Продолжить')}
            </button>
          ),
        )}
        {when(
          () => !!row().failedPage,
          () => (
            <a href={() => row().failedPage?.href} on:click={(event) => actions().read(event)}>
              Открыть стр. {() => row().failedPage?.page}
            </a>
          ),
        )}
        {when(
          () => !!row().erase,
          () => (
            <button
              class="erase"
              disabled={() => row().erasing}
              on:click={() => actions().erase(row().id)}
            >
              <Icon id="trash" />
              {() => row().erase}
            </button>
          ),
        )}
        {when(
          () => row().translationPaused !== undefined,
          () => (
            <button
              disabled={() => row().translationDisabled}
              on:click={() => actions().toggleTranslation(row().id)}
            >
              {() => (row().translationPaused ? 'Возобновить перевод' : 'Остановить перевод')}
            </button>
          ),
        )}
      </nav>
    </>
  );
}

function downloadGroups(groups: () => Group[], actions: ActionsSource, nested = false) {
  return keyedRows(
    'downloads.groups',
    groups,
    (group) => group.key,
    (group, key) => {
      const copies = () => group().copies;
      const children = () => group().children;
      const content = (
        <>
          <RowContent row={() => group().row} actions={actions} />
          {when(
            () => copies().length > 0,
            () => (
              <details data-section={'savedCopies:' + key} class="savedCopies">
                <summary>Копии · {() => copies().length}</summary>
                {keyedRows(
                  'downloads.copies',
                  copies,
                  (copy) => copy.id,
                  (copy, id) => (
                    <div class="savedCopy" data-download-id={id}>
                      <RowContent row={copy} actions={actions} />
                    </div>
                  ),
                )}
              </details>
            ),
          )}
          {when(
            () => children().length > 0,
            () => (
              <details data-section={'savedChapters:' + key} class="savedChapters">
                <summary>Сохранённые выпуски · {() => children().length}</summary>
                {downloadGroups(children, actions, true)}
              </details>
            ),
          )}
        </>
      );
      const id = () => (copies().length ? undefined : group().row.id);
      return nested ? (
        <div class="savedIssue" data-download-id={id}>
          {content}
        </div>
      ) : (
        <div class="savedBook">
          <img alt="" src={() => group().cover} />
          <div data-download-id={id}>{content}</div>
        </div>
      );
    },
  );
}

function ArcDownloads({ smart }: { smart: () => SmartControls | undefined }) {
  return (
    <>
      <div class="smart">
        Загрузки арок
        <button
          id="smartPause"
          type="button"
          hidden={() => !smart()?.enabled || !!smart()?.paused}
          on:click={() => smart()?.pause()}
        >
          Приостановить
        </button>
        <button
          id="smartResume"
          type="button"
          hidden={() => !smart()?.enabled || !smart()?.paused}
          on:click={() => smart()?.resume()}
        >
          Возобновить
        </button>
      </div>
      <p class="smartInfo">
        Выбери режим в каждой арке. «По пять» заменяет прочитанные выпуски следующими. «Целиком»
        сохраняет все доступные выпуски. Для загрузки оставь Panel открытым.
      </p>
      <small id="smartStatus" role="status">
        {() => smart()?.status}
      </small>
    </>
  );
}

function DownloadDetails({ panel }: { panel: () => PanelProps }) {
  const actions = () => panel().actions;
  return (
    <>
      <div id="downloadMeter" hidden={() => !panel().ready}>
        <div id="downloadSpace">
          {/* Пересоздаём обе подписи вместе, чтобы Chromium округлял координаты
              текста заново при изменении высоты диалога. */}
          <strong>{() => panel().ready && <>{'Занято ' + bytes(panel().used)}</>}</strong>
          <span>{() => panel().ready && <>{'Доступно ' + bytes(panel().available)}</>}</span>
        </div>
        <progress
          aria-label="Место для загрузок"
          max={() => panel().limit}
          value={() => panel().used}
        />
      </div>
      <p id="downloadStatus" role="status">
        {() => panel().notice}
        {when(
          () => !!panel().secureLink,
          () => (
            <>
              {' '}
              <a href={() => panel().secureLink}>Открыть защищённую версию</a>
            </>
          ),
        )}
      </p>
      <p id="downloadError" class="error" role="alert" hidden={() => !panel().error}>
        {() => panel().error}
      </p>
      <p id="downloadHint" hidden={() => !panel().ready || panel().groups.length > 0}>
        <strong>Читай без интернета</strong>В меню «…» на обложке выбери «Скачать книгу» или
        «Скачать выпуск». Здесь появятся сохранённые копии.
      </p>
      <div id="downloadList">{downloadGroups(() => panel().groups, actions)}</div>
      <div id="installPanel" hidden={() => !panel().showInstall}>
        <button
          id="installApp"
          hidden={() => !panel().canInstall}
          class="primary"
          on:click={() => actions().install()}
        >
          <svg:svg class="i">
            <svg:use href="#installIcon" />
          </svg:svg>
          Установить Panel
        </button>
        <details hidden={() => panel().canInstall}>
          <summary>Как установить Panel</summary>
          <p id="installHelp">{() => panel().help}</p>
        </details>
      </div>
    </>
  );
}

function createPanel(dialog: HTMLDialogElement, initial: PanelProps, controls?: SmartControls) {
  // Очередь арок сообщает о ходе работы и при закрытом диалоге.
  const panel = atom(initial, 'downloads.panel');
  const smart = atom(controls, 'downloads.smart');
  mountPanel(
    dialog,
    <>
      <div class="row">
        <h2 id="downloadTitle">Загрузки</h2>
        <CloseButton onClose={() => panel().actions.close()} />
      </div>
      <div class="downloadBody">
        <ArcDownloads smart={smart} />
        <DownloadDetails panel={panel} />
      </div>
    </>,
  );
  return action((next: PanelProps, nextControls?: SmartControls) => {
    panel.set(next);
    smart.set(nextControls);
  }, 'downloads.update');
}

const panels = new WeakMap<HTMLDialogElement, ReturnType<typeof createPanel>>();

export function renderDownloadPanel(
  dialog: HTMLDialogElement,
  panel: PanelProps,
  smart?: SmartControls,
) {
  const update = panels.get(dialog);
  // Контроллер сразу после рендера восстанавливает раскрытые разделы в новой ветке.
  if (update) batch(() => update(panel, smart), true);
  else panels.set(dialog, createPanel(dialog, panel, smart));
}
