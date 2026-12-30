import { atom, computed } from '@reatom/core';
import * as jsx from '@reatom/jsx';
import { CloseButton, DownloadButton, Icon, type DownloadAction } from '../shared/book-controls';
import { mountPanel } from '../shared/mount-panel';

interface Chapter {
  title: string;
  category: string;
  current: boolean;
  focused: boolean;
  href: string;
  detail: string;
  download?: DownloadAction;
  onOptions: () => void;
}

interface ContentsProps {
  title: string;
  cover: string;
  meta: string;
  id: string;
  volumes: { id: string; label: string }[];
  copies: { label: string; onChoose: () => void }[];
  start: { label: string; href: string; onRead: (event: MouseEvent) => void };
  download?: DownloadAction;
  chapters: Chapter[];
  onVolume: (id: string) => void;
  onChapter: (event: MouseEvent) => void;
  onClose: () => void;
}

function chapterWord(n: number) {
  return n % 10 === 1 && n % 100 !== 11
    ? 'глава'
    : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)
      ? 'главы'
      : 'глав';
}

function VolumeContents({
  title,
  cover,
  meta,
  start,
  download,
  copies,
  chapters,
  onChapter,
}: ContentsProps) {
  const filter = atom('', 'contents.filter');
  const categories = new Set(chapters.map((chapter) => chapter.category));
  const filters =
    categories.size > 1 ? ['', ...categories].filter((name) => name !== 'Другие') : [];
  if (filters.length && categories.has('Другие')) filters.push('Другие');
  const visible = (chapter: Chapter) => !filter() || chapter.category === filter();
  const count = computed(() => {
    const n = chapters.filter(visible).length;
    return n + ' ' + chapterWord(n);
  }, 'contents.chapterCount');
  return (
    <>
      <div class="volumeInfo">
        <img alt="" src={cover} />
        <div>
          <h3 id="volumeTitle">{title}</h3>
          <p>
            <span id="chapterCount">{count}</span> · <span id="volumeMeta">{meta}</span>
          </p>
        </div>
      </div>
      <div class="volumeTools">
        <a class="volumeStart primary" href={start.href} on:click={start.onRead}>
          <Icon id="pages" />
          {start.label}
        </a>
        <DownloadButton action={download} compact />
      </div>
      <div id="copies">
        {copies.length > 0 && (
          <details class="altEditions">
            <summary>
              <Icon id="lines" />
              Другие издания
            </summary>
            {copies.map((copy) => (
              <button class="action" on:click={copy.onChoose}>
                {copy.label}
              </button>
            ))}
          </details>
        )}
      </div>
      <div id="chapterFilters" role="group" aria-label="Серии в томе">
        {filters.map((name) => (
          <button
            aria-pressed={() => name === filter()}
            on:click={(event) => {
              filter.set(name);
              event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }}
          >
            {name || 'Все'}
          </button>
        ))}
      </div>
      <div id="chapters">
        {chapters.map((chapter, index) => (
          <div
            class={chapter.focused ? 'chapter focusIssue' : 'chapter'}
            aria-current={chapter.current ? 'page' : undefined}
            hidden={() => !visible(chapter)}
          >
            <a href={chapter.href} on:click={onChapter}>
              <span class="seq">{String(index + 1).padStart(2, '0')}</span>
              <span>
                {chapter.title}
                <small>{chapter.detail}</small>
              </span>
            </a>
            <DownloadButton action={chapter.download} compact />
            <button
              class="chapterOptions"
              aria-label={'Действия · ' + chapter.title}
              aria-haspopup="dialog"
              on:click={chapter.onOptions}
            >
              <Icon id="dots" />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

function mountContents(dialog: HTMLDialogElement) {
  let current: ContentsProps;
  const picker = (
    <select
      id="volumePicker"
      aria-label="Перейти к тому"
      on:change={(event) => current.onVolume(event.currentTarget.value)}
    />
  ) as HTMLSelectElement;
  const header = (
    <div class="row">
      <h2>Оглавление</h2>
      {picker}
      <CloseButton onClose={() => current.onClose()} />
    </div>
  );
  mountPanel(dialog, header);

  return (props: ContentsProps) => {
    current = props;
    picker.hidden = props.volumes.length < 2;
    picker.replaceChildren(
      ...props.volumes.map((volume) => <option value={volume.id}>{volume.label}</option>),
    );
    picker.value = props.id;
    // Сохраняем фокус на select. Контроллер сразу измеряет главы для прокрутки,
    // поэтому новое тело со сброшенным фильтром вставляем синхронно.
    while (header.nextSibling) header.nextSibling.remove();
    dialog.append(<VolumeContents {...props} />);
  };
}

const views = new WeakMap<HTMLDialogElement, ReturnType<typeof mountContents>>();

export function renderContents(dialog: HTMLDialogElement, props: ContentsProps) {
  let update = views.get(dialog);
  if (!update) {
    update = mountContents(dialog);
    views.set(dialog, update);
  }
  update(props);
}
