import { render } from 'preact';
import { CloseButton, DownloadButton, Icon, type DownloadAction } from './book-controls';
import { Cover, type CoverModel } from './cover';

interface Edition {
  label: string;
  href: string;
  volume?: { title: string; onOpen: () => void };
}

interface ActionsProps {
  title: string;
  meta: string;
  cover: CoverModel;
  favorite: boolean;
  read: boolean;
  choices?: {
    main: Edition;
    download?: DownloadAction;
    others: Edition[];
    web?: string;
    onRead: (event: MouseEvent) => void;
  };
  onFavorite: () => void;
  onRead: () => void;
  onEdit?: () => void;
  onRemove?: () => void;
  onRestart?: () => void;
  onClose: () => void;
}

function VolumeButton({ volume }: Pick<Edition, 'volume'>) {
  return (
    volume && (
      <button class="action inVolume" onClick={volume.onOpen}>
        <Icon id="lines" />
        <span>
          Оглавление<small>{volume.title}</small>
        </span>
        <Icon id="next" />
      </button>
    )
  );
}

function Choices({ choices, onClose }: Pick<ActionsProps, 'choices' | 'onClose'>) {
  if (!choices) return null;
  const { main, download, others, web, onRead } = choices;
  const link = (edition: Edition) => (
    <a class="action localChoice" href={edition.href} onClick={onRead}>
      <Icon id="pages" />
      {edition.label}
    </a>
  );
  return (
    <>
      {link(main)}
      <DownloadButton action={download} />
      <VolumeButton volume={main.volume} />
      {others.length > 0 && (
        <details class="altEditions">
          <summary>
            <Icon id="lines" />
            Другие издания
          </summary>
          {others.map((edition) => [link(edition), <VolumeButton volume={edition.volume} />])}
        </details>
      )}
      {web && (
        <a class="action" href={web} onClick={onClose}>
          <Icon id="next" />
          Открыть в Marvel
        </a>
      )}
    </>
  );
}

function Actions(props: ActionsProps) {
  return (
    <>
      <div class="editTop">
        <Cover model={props.cover} />
        <div>
          <h2 id="bookName">{props.title}</h2>
          <p class="meta">{props.meta}</p>
        </div>
        <CloseButton onClose={props.onClose} />
      </div>
      <div class="choiceLinks">
        <Choices choices={props.choices} onClose={props.onClose} />
      </div>
      <button class="action" id="favorite" onClick={props.onFavorite}>
        <Icon id="heart" />
        <span>{props.favorite ? 'Убрать из избранного' : 'В избранное'}</span>
      </button>
      <button class="action" id="readIt" onClick={props.onRead}>
        <Icon id="done" />
        <span>{props.read ? 'Снять отметку о прочтении' : 'Отметить прочитанным'}</span>
      </button>
      <button class="action" id="edit" hidden={!props.onEdit} onClick={props.onEdit}>
        <Icon id="pen" />
        Изменить
      </button>
      <button class="action danger" id="remove" hidden={!props.onRemove} onClick={props.onRemove}>
        <Icon id="trash" />
        Удалить из библиотеки
      </button>
      {props.onRestart && (
        <button class="action" id="restartBook" onClick={props.onRestart}>
          <Icon id="pages" />
          Читать сначала
        </button>
      )}
    </>
  );
}

export function renderBookActions(dialog: HTMLDialogElement, props: ActionsProps) {
  render(null, dialog);
  render(<Actions {...props} />, dialog);
}
