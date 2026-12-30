import * as jsx from '@reatom/jsx';
import { computed } from '@reatom/core';
import { Icon } from '../shared/book-controls';
import { Cover, type CoverModel } from '../shared/cover';

interface Position {
  current: number;
  total: number;
  issue: boolean;
}

export interface BookCardProps {
  id: string;
  title: string;
  detail: string;
  label: string;
  issue?: string;
  source?: string;
  first?: number;
  last?: number;
  cover: CoverModel;
  href?: string;
  onRead?: (event: MouseEvent) => void;
  onOpen?: () => void;
  onOptions: () => void;
  contents?: { label: string; onOpen: () => void };
  onBoard: boolean;
  downloaded: boolean;
  progress?: Position;
  favorite: boolean;
  read: boolean;
}

function Status({ downloaded = false }: { downloaded?: boolean }) {
  const title = downloaded ? 'Скачано' : 'На плате';
  return (
    <span
      class={'coverStatus ' + (downloaded ? 'downloaded' : 'onBoard')}
      title={title}
      role="img"
      aria-label={title}
    >
      <Icon id={downloaded ? 'download' : 'server'} />
    </span>
  );
}

// Новая модель полки даёт ещё одну попытку после ошибки. Уже загруженное
// изображение оставляем на месте при сортировке и смене вида.
export function shelfCover(
  current: () => { cover: CoverModel },
  render: (model: CoverModel) => jsx.JSX.Element = (model) => <Cover model={model} />,
) {
  let previous: CoverModel | undefined;
  let element: jsx.JSX.Element;
  return () => {
    const { cover } = current();
    if (
      !previous ||
      previous.cover !== cover.cover ||
      previous.fallback !== cover.fallback ||
      previous.id !== cover.id ||
      previous.title !== cover.title ||
      previous.number !== cover.number ||
      previous.badge !== cover.badge ||
      (previous !== cover &&
        cover.cover &&
        element.querySelector('img')?.getAttribute('src') !== cover.cover)
    ) {
      element = render(cover);
    }
    previous = cover;
    return element;
  };
}

export function BookCard(props: BookCardProps & { current?: () => BookCardProps }) {
  const book = props.current ?? (() => props);
  const hasContents = computed(() => !!book().contents, 'library.book.hasContents');
  const attributes = {
    class: 'book',
    'aria-label': () => book().label,
    'aria-description': () => (book().downloaded ? 'Скачано' : undefined),
  };
  const main = (
    <>
      {shelfCover(book, (cover) => (
        <Cover model={cover}>
          {() => book().onBoard && <Status />}
          {() => {
            const { progress } = book();
            return (
              progress && (
                <span
                  class={progress.issue ? 'progress issueProgress' : 'progress'}
                  aria-hidden="true"
                >
                  <span style:width={(100 * progress.current) / progress.total + '%'} />
                </span>
              )
            );
          }}
          {() => {
            const { favorite, read } = book();
            return (
              (favorite || read) && (
                <span class="flags">
                  {favorite && <Icon id="heart" className="liked" />}
                  {read && <Icon id="done" />}
                </span>
              )
            );
          }}
          {() => book().downloaded && <Status downloaded />}
        </Cover>
      ))}
      <div class="caption">
        <h3>{() => book().title}</h3>
        <span class="meta">{() => book().detail}</span>
      </div>
    </>
  );
  return (
    <article
      attr:data-issue={() => book().issue}
      attr:data-source={() => book().source}
      attr:data-first={() => book().first}
      attr:data-last={() => book().last}
    >
      {props.onOpen ? (
        <button {...attributes} aria-haspopup="dialog" on:click={() => book().onOpen?.()}>
          {main}
        </button>
      ) : (
        <a
          {...attributes}
          attr:href={() => book().href}
          on:click={(event) => book().onRead?.(event)}
        >
          {main}
        </a>
      )}
      <button
        class="more"
        aria-label={() => 'Действия · ' + book().title}
        aria-haspopup="dialog"
        on:click={() => book().onOptions()}
      >
        <Icon id="dots" />
      </button>
      {() =>
        hasContents() && (
          <button
            class="contentsButton"
            aria-label={() => book().contents?.label}
            aria-haspopup="dialog"
            on:click={() => book().contents?.onOpen()}
          >
            <Icon id="pages" />В томе
            <Icon id="next" />
          </button>
        )
      }
    </article>
  );
}
