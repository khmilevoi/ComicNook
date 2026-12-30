import { Fragment, render } from 'preact';
import { useMemo } from 'preact/hooks';
import { CloseButton } from './book-controls';
import { bytes } from './download-presentation';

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

function RowContent({ row, actions }: { row: Row; actions: Actions }) {
  return (
    <>
      <strong>{row.label}</strong>
      <small>{row.text}</small>
      <progress
        aria-label={row.title}
        hidden={row.hidden}
        max={row.max}
        value={row.value ?? undefined}
      />
      <nav>
        {row.href ? (
          <a aria-label={'Читать · ' + row.title} href={row.href} onClick={actions.read}>
            <svg class="i" aria-hidden="true">
              <use href="#pages" />
            </svg>
            Читать
          </a>
        ) : row.pause !== undefined ? (
          <button disabled={row.disabled} onClick={() => actions.toggle(row.id)}>
            {row.pause ? 'Приостановить' : 'Продолжить'}
          </button>
        ) : null}
        {row.failedPage && (
          <a href={row.failedPage.href} onClick={actions.read}>
            Открыть стр. {row.failedPage.page}
          </a>
        )}
        {row.erase && (
          <button class="erase" disabled={row.erasing} onClick={() => actions.erase(row.id)}>
            <svg class="i" aria-hidden="true">
              <use href="#trash" />
            </svg>
            {row.erase}
          </button>
        )}
        {row.translationPaused !== undefined && (
          <button
            disabled={row.translationDisabled}
            onClick={() => actions.toggleTranslation(row.id)}
          >
            {row.translationPaused ? 'Возобновить перевод' : 'Остановить перевод'}
          </button>
        )}
      </nav>
    </>
  );
}

function DownloadGroup({
  group,
  actions,
  nested,
}: {
  group: Group;
  actions: Actions;
  nested?: boolean;
}) {
  const { row, copies, children, key } = group;
  const content = (
    <>
      <RowContent row={row} actions={actions} />
      {copies.length > 0 && (
        <details data-section={'savedCopies:' + key} class="savedCopies">
          <summary>Копии · {copies.length}</summary>
          {copies.map((copy) => (
            <div key={copy.id} class="savedCopy" data-download-id={copy.id}>
              <RowContent row={copy} actions={actions} />
            </div>
          ))}
        </details>
      )}
      {children.length > 0 && (
        <details data-section={'savedChapters:' + key} class="savedChapters">
          <summary>Сохранённые выпуски · {children.length}</summary>
          {children.map((child) => (
            <DownloadGroup key={child.key} group={child} actions={actions} nested />
          ))}
        </details>
      )}
    </>
  );
  const id = copies.length ? undefined : row.id;
  return nested ? (
    <div class="savedIssue" data-download-id={id}>
      {content}
    </div>
  ) : (
    <div class="savedBook">
      <img alt="" src={group.cover} />
      <div data-download-id={id}>{content}</div>
    </div>
  );
}

interface SmartControls {
  enabled: boolean;
  paused: boolean;
  status: string;
  pause: () => void;
  resume: () => void;
}

function ArcDownloads({ smart }: { smart?: SmartControls }) {
  return (
    <>
      <div class="smart">
        Загрузки арок
        <button
          id="smartPause"
          type="button"
          hidden={!smart?.enabled || smart.paused}
          onClick={smart?.pause}
        >
          Приостановить
        </button>
        <button
          id="smartResume"
          type="button"
          hidden={!smart?.enabled || !smart.paused}
          onClick={smart?.resume}
        >
          Возобновить
        </button>
      </div>
      <p class="smartInfo">
        Выбери режим в каждой арке. «По пять» заменяет прочитанные выпуски следующими. «Целиком»
        сохраняет все доступные выпуски. Для загрузки оставь Panel открытым.
      </p>
      <small id="smartStatus" role="status">
        {smart?.status}
      </small>
    </>
  );
}

function DownloadDetails(props: PanelProps) {
  const { groups, actions, ready, notice, secureLink, error } = props;
  return (
    <>
      <div id="downloadMeter" hidden={!ready}>
        <div id="downloadSpace">
          {/* При смене высоты диалога Chromium может сохранить прежнее округление
              координат текста. Обновляем обе подписи вместе, как в исходной панели. */}
          <strong>
            <Fragment key={props.revision}>{ready && 'Занято ' + bytes(props.used)}</Fragment>
          </strong>
          <span>
            <Fragment key={props.revision}>
              {ready && 'Доступно ' + bytes(props.available)}
            </Fragment>
          </span>
        </div>
        <progress aria-label="Место для загрузок" max={props.limit} value={props.used} />
      </div>
      <p id="downloadStatus" role="status">
        {notice}
        {secureLink && (
          <>
            {' '}
            <a href={secureLink}>Открыть защищённую версию</a>
          </>
        )}
      </p>
      <p id="downloadError" class="error" role="alert" hidden={!error}>
        {error}
      </p>
      <p id="downloadHint" hidden={!ready || groups.length > 0}>
        <strong>Читай без интернета</strong>В меню «…» на обложке выбери «Скачать книгу» или
        «Скачать выпуск». Здесь появятся сохранённые копии.
      </p>
      <div id="downloadList">
        {groups.map((group) => (
          <DownloadGroup key={group.key} group={group} actions={actions} />
        ))}
      </div>
      <div id="installPanel" hidden={!props.showInstall}>
        <button
          id="installApp"
          hidden={!props.canInstall}
          class="primary"
          onClick={actions.install}
        >
          <svg class="i">
            <use href="#installIcon" />
          </svg>
          Установить Panel
        </button>
        <details hidden={props.canInstall}>
          <summary>Как установить Panel</summary>
          <p id="installHelp">{props.help}</p>
        </details>
      </div>
    </>
  );
}

function DownloadPanel({ panel, smart }: { panel: PanelProps; smart?: SmartControls }) {
  // Очередь арок сообщает о ходе работы и при закрытом диалоге.
  // При смене одного статуса сохраняем прежний список и раскрытые разделы.
  const details = useMemo(() => <DownloadDetails {...panel} />, [panel]);
  return (
    <>
      <div class="row">
        <h2 id="downloadTitle">Загрузки</h2>
        <CloseButton onClose={panel.actions.close} />
      </div>
      <div class="downloadBody">
        <ArcDownloads smart={smart} />
        {details}
      </div>
    </>
  );
}

export function renderDownloadPanel(
  dialog: HTMLDialogElement,
  panel: PanelProps,
  smart?: SmartControls,
) {
  render(<DownloadPanel panel={panel} smart={smart} />, dialog);
}
