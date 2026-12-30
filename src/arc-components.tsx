import { Fragment } from 'preact';
import { Icon } from './book-controls';
import { Cover, type CoverModel } from './cover';

interface Progress {
  max: number;
  value: number;
  label: string;
  valueText: string;
  caption: string;
  complete: boolean;
}

export interface Track {
  id: string;
  title: string;
  subtitle: string;
  mode: string;
  done: boolean;
  cover: CoverModel;
  progress: Progress | null;
  onResume: () => void;
  onSettings: () => void;
  next?: { title: string; onStart: () => void };
}

interface Card {
  id: string;
  title: string;
  caption?: string;
  cover: CoverModel;
  progress: Progress | null;
  onOpen: () => void;
}

interface EditionPicker {
  title: string;
  note?: string;
  otherTitle?: string;
  options: { id: string; label: string; selected: boolean; onSelect: () => void }[];
}

export interface Header {
  title: string;
  path: { id: string; title: string; onBack: () => void }[];
  active: boolean;
  progress: Progress | null;
  onResume?: () => void;
  onSettings: () => void;
  editions?: EditionPicker;
  copies: EditionPicker[];
  flat: boolean;
  onMode?: (flat: boolean) => void;
}

export interface Cards {
  folders: Card[];
  related: Card[];
}

export function ArcProgress({ progress }: { progress: Progress | null }) {
  if (!progress) return <span class="arcProgress" />;
  return (
    <span class="arcProgress">
      <progress
        max={progress.max}
        value={progress.value}
        aria-label={progress.label}
        aria-valuetext={progress.valueText}
      />
      <small>
        {progress.complete && <Icon id="done" />}
        {progress.caption}
      </small>
    </span>
  );
}

export function ActiveArcs({ tracks }: { tracks: Track[] }) {
  if (!tracks.length) return null;
  return (
    <>
      <h2>Активные арки</h2>
      <div class="arcTracks">
        {tracks.map((track) => (
          <div key={track.id} class="arcTrack">
            <button class="arcResume" onClick={track.onResume} disabled={track.done}>
              <Cover model={track.cover} />
              <span class="arcInfo">
                <strong>{track.title}</strong>
                <span>{track.subtitle}</span>
                <ArcProgress progress={track.progress} />
              </span>
            </button>
            <button
              class="arcSettings"
              aria-haspopup="dialog"
              aria-label={'Настройки арки «' + track.title + '»'}
              onClick={track.onSettings}
            >
              <span>{track.mode}</span>
              <Icon id="dots" />
            </button>
            {track.next && (
              <button class="arcNext" onClick={track.next.onStart}>
                {'Дальше · ' + track.next.title}
                <Icon id="next" />
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

function ArcCard({ card }: { card: Card }) {
  return (
    <article class="arcCard">
      <button
        class="book"
        data-arc={card.id}
        aria-label={card.title}
        aria-description={card.progress?.caption || ''}
        onClick={card.onOpen}
      >
        <Cover model={card.cover} />
        <span class="caption">
          <h3>{card.title}</h3>
          {card.caption && <small class="arcFormat">{card.caption}</small>}
          <ArcProgress progress={card.progress} />
        </span>
        <Icon id="next" />
      </button>
    </article>
  );
}

export function ArcCards({ folders, related }: Cards) {
  return (
    <>
      {folders.map((card) => (
        <ArcCard key={card.id} card={card} />
      ))}
      {related.length > 0 && <h3 class="arcDivider">Читать отдельно</h3>}
      {related.map((card) => (
        <ArcCard key={card.id} card={card} />
      ))}
    </>
  );
}

function Editions({ picker, copies = false }: { picker: EditionPicker; copies?: boolean }) {
  return (
    <div class={copies ? 'arcEditions arcCopies' : 'arcEditions'}>
      <strong>{picker.title}</strong>
      <div class="arcModes" role="group" aria-label="Издание">
        {picker.options.map(({ id, label, selected, onSelect }) => (
          <button
            key={id}
            aria-pressed={selected}
            data-copy={copies ? id : undefined}
            onClick={onSelect}
          >
            {label}
          </button>
        ))}
      </div>
      {picker.note && <p class="arcEditionNote">{picker.note}</p>}
      {picker.otherTitle && (
        <p class="arcEditionNotice">
          {'Сейчас активна арка «' +
            picker.otherTitle +
            '». При запуске этого издания прежняя очередь остановится, закладка сохранится.'}
        </p>
      )}
    </div>
  );
}

export function ArcHeader({ header }: { header: Header | null }) {
  if (!header) return null;
  const { path, title, active, progress, onResume, onSettings, editions, copies, flat, onMode } =
    header;
  return (
    <>
      <nav class="arcPath" aria-label="Путь к арке">
        <button class="arcBack" onClick={path.at(-1)!.onBack}>
          <Icon id="next" />
          Назад
        </button>
        {path.map((ancestor, i) => (
          <Fragment key={ancestor.id}>
            <button onClick={ancestor.onBack}>{ancestor.title}</button>
            {i < path.length - 1 && <Icon id="next" />}
          </Fragment>
        ))}
      </nav>
      <div class="arcHeading">
        <div class="arcDetail">
          <h2 tabIndex={-1}>{title}</h2>
          <ArcProgress progress={progress} />
        </div>
        <div class="arcActions">
          {onResume && (
            <button class="arcStart" onClick={onResume}>
              <Icon id="pages" />
              Продолжить
            </button>
          )}
          <button
            class={active ? 'arcManage' : 'arcStart'}
            aria-haspopup="dialog"
            onClick={onSettings}
          >
            <Icon id={active ? 'dots' : 'pages'} />
            {active ? 'Настройки арки' : 'Начать арку'}
          </button>
        </div>
      </div>
      {editions && <Editions picker={editions} />}
      {copies.map((picker) => (
        <Editions key={picker.options[0].id} picker={picker} copies />
      ))}
      {onMode && (
        <div class="arcModes" role="group" aria-label="Показать выпуски">
          <button aria-pressed={!flat} onClick={() => onMode(false)}>
            Под-арки
          </button>
          <button aria-pressed={flat} onClick={() => onMode(true)}>
            Все подряд
          </button>
        </div>
      )}
    </>
  );
}
