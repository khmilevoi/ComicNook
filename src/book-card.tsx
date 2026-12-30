import { Icon } from './book-controls';
import { Cover, type CoverModel } from './cover';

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

export function BookCard(props: BookCardProps) {
  const {
    title,
    detail,
    source,
    issue,
    first,
    last,
    label,
    cover,
    href,
    onRead,
    onOpen,
    onOptions,
    contents,
    onBoard,
    downloaded,
    progress,
    favorite,
    read,
  } = props;
  const attributes = {
    class: 'book',
    'aria-label': label,
    'aria-description': downloaded ? 'Скачано' : undefined,
  };
  const main = (
    <>
      <Cover model={cover}>
        {onBoard && <Status />}
        {progress && (
          <span class={progress.issue ? 'progress issueProgress' : 'progress'} aria-hidden="true">
            <span style={{ width: (100 * progress.current) / progress.total + '%' }} />
          </span>
        )}
        {(favorite || read) && (
          <span class="flags">
            {favorite && <Icon id="heart" className="liked" />}
            {read && <Icon id="done" />}
          </span>
        )}
        {downloaded && <Status downloaded />}
      </Cover>
      <div class="caption">
        <h3>{title}</h3>
        <span class="meta">{detail}</span>
      </div>
    </>
  );
  return (
    <article data-issue={issue} data-source={source} data-first={first} data-last={last}>
      {onOpen ? (
        <button {...attributes} aria-haspopup="dialog" onClick={onOpen}>
          {main}
        </button>
      ) : (
        <a {...attributes} href={href} onClick={onRead}>
          {main}
        </a>
      )}
      <button
        class="more"
        aria-label={'Действия · ' + title}
        aria-haspopup="dialog"
        onClick={onOptions}
      >
        <Icon id="dots" />
      </button>
      {contents && (
        <button
          class="contentsButton"
          aria-label={contents.label}
          aria-haspopup="dialog"
          onClick={contents.onOpen}
        >
          <Icon id="pages" />В томе
          <Icon id="next" />
        </button>
      )}
    </article>
  );
}
