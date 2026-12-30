import * as jsx from '@reatom/jsx';
import { computed } from '@reatom/core';
import { Icon } from '../shared/book-controls';
import { shelfCover } from '../library/book-card';
import type { CoverModel } from '../shared/cover';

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

export interface Card {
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

export function ArcTrack({ track }: { track: () => Track }) {
  const hasNext = computed(() => !!track().next, 'library.track.hasNext');
  return (
    <div class="arcTrack">
      <button class="arcResume" on:click={() => track().onResume()} disabled={() => track().done}>
        {shelfCover(track)}
        <span class="arcInfo">
          <strong>{() => track().title}</strong>
          <span>{() => track().subtitle}</span>
          {() => <ArcProgress progress={track().progress} />}
        </span>
      </button>
      <button
        class="arcSettings"
        aria-haspopup="dialog"
        aria-label={() => 'Настройки арки «' + track().title + '»'}
        on:click={() => track().onSettings()}
      >
        <span>{() => track().mode}</span>
        <Icon id="dots" />
      </button>
      {() =>
        hasNext() && (
          <button class="arcNext" on:click={() => track().next?.onStart()}>
            {() => 'Дальше · ' + track().next?.title}
            <Icon id="next" />
          </button>
        )
      }
    </div>
  );
}

export function ArcCard({ card }: { card: () => Card }) {
  return (
    <article class="arcCard">
      <button
        class="book"
        data-arc={card().id}
        aria-label={() => card().title}
        aria-description={() => card().progress?.caption || ''}
        on:click={() => card().onOpen()}
      >
        {shelfCover(card)}
        <span class="caption">
          <h3>{() => card().title}</h3>
          {() => card().caption && <small class="arcFormat">{card().caption}</small>}
          {() => <ArcProgress progress={card().progress} />}
        </span>
        <Icon id="next" />
      </button>
    </article>
  );
}

function Editions({ picker, copies = false }: { picker: () => EditionPicker; copies?: boolean }) {
  return (
    <div class={copies ? 'arcEditions arcCopies' : 'arcEditions'}>
      <strong>{() => picker().title}</strong>
      <div class="arcModes" role="group" aria-label="Издание">
        {picker().options.map((option, index) => (
          <button
            aria-pressed={option.selected}
            data-copy={copies ? option.id : undefined}
            on:click={() => picker().options[index].onSelect()}
          >
            {() => picker().options[index].label}
          </button>
        ))}
      </div>
      {() => picker().note && <p class="arcEditionNote">{picker().note}</p>}
      {() =>
        picker().otherTitle && (
          <p class="arcEditionNotice">
            {'Сейчас активна арка «' +
              picker().otherTitle +
              '». При запуске этого издания прежняя очередь остановится, закладка сохранится.'}
          </p>
        )
      }
    </div>
  );
}

// Выбранное издание должно быть отмечено уже при возврате из show():
// обработчик выбора сразу переводит на него фокус.
function samePicker(previous?: EditionPicker, next?: EditionPicker) {
  if (!previous || !next) return previous === next;
  return (
    previous.options.length === next.options.length &&
    previous.options.every(({ id, selected }, index) => {
      const option = next.options[index];
      return id === option.id && selected === option.selected;
    })
  );
}

export function sameControls(previous: Header, next: Header) {
  return (
    previous.path.length === next.path.length &&
    previous.path.every(({ id }, index) => id === next.path[index].id) &&
    !!previous.onMode === !!next.onMode &&
    samePicker(previous.editions, next.editions) &&
    previous.copies.length === next.copies.length &&
    previous.copies.every((picker, index) => samePicker(picker, next.copies[index]))
  );
}

export function ArcHeader({ header }: { header: () => Header }) {
  const { path, editions, copies, onMode } = header();
  const canResume = computed(() => !!header().onResume, 'library.arc.canResume');
  return (
    <>
      <nav class="arcPath" aria-label="Путь к арке">
        <button class="arcBack" on:click={() => header().path.at(-1)!.onBack()}>
          <Icon id="next" />
          Назад
        </button>
        {path.map((_, i) => (
          <>
            <button on:click={() => header().path[i].onBack()}>
              {() => header().path[i].title}
            </button>
            {i < path.length - 1 && <Icon id="next" />}
          </>
        ))}
      </nav>
      <div class="arcHeading">
        <div class="arcDetail">
          <h2 tabindex={-1}>{() => header().title}</h2>
          {() => <ArcProgress progress={header().progress} />}
        </div>
        <div class="arcActions">
          {() =>
            canResume() && (
              <button class="arcStart" on:click={() => header().onResume?.()}>
                <Icon id="pages" />
                Продолжить
              </button>
            )
          }
          <button
            class={() => (header().active ? 'arcManage' : 'arcStart')}
            aria-haspopup="dialog"
            on:click={() => header().onSettings()}
          >
            {() => <Icon id={header().active ? 'dots' : 'pages'} />}
            {() => (header().active ? 'Настройки арки' : 'Начать арку')}
          </button>
        </div>
      </div>
      {editions && <Editions picker={() => header().editions!} />}
      {copies.map((_, index) => (
        <Editions picker={() => header().copies[index]} copies />
      ))}
      {onMode && (
        <div class="arcModes" role="group" aria-label="Показать выпуски">
          <button aria-pressed={() => !header().flat} on:click={() => header().onMode?.(false)}>
            Под-арки
          </button>
          <button aria-pressed={() => header().flat} on:click={() => header().onMode?.(true)}>
            Все подряд
          </button>
        </div>
      )}
    </>
  );
}
