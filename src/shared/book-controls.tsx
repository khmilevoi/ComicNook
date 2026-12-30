import * as jsx from '@reatom/jsx';
import { atom, bind } from '@reatom/core';

export function Icon({ id, className = '' }: { id: string; className?: string }) {
  return (
    <svg:svg class={className ? 'i ' + className : 'i'} aria-hidden="true">
      <svg:use href={'#' + id} />
    </svg:svg>
  );
}

export function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button class="close" aria-label="Закрыть" on:click={onClose}>
      <svg:svg class="i">
        <svg:use href="#cross" />
      </svg:svg>
    </button>
  );
}

export interface DownloadAction {
  status: () => { completed: boolean; title: string; label: string; text: string };
  register: (button: HTMLButtonElement, refresh: () => void) => void;
  onClick: () => void;
}

export function DownloadButton({
  action,
  compact,
}: {
  action?: DownloadAction;
  compact?: boolean;
}) {
  if (!action) return <></>;
  const status = atom(action.status(), 'downloadButton.status');
  return (
    <button
      ref={(button) =>
        action.register(
          button,
          bind(() => status.set(action.status())),
        )
      }
      class={() => (compact ? '' : 'action ') + 'getCopy' + (status().completed ? ' saved' : '')}
      title={() => status().title}
      aria-label={() => status().label}
      on:click={action.onClick}
    >
      {() => <Icon id={status().completed ? 'done' : 'getIcon'} />}
      {!compact && (() => status().text)}
    </button>
  );
}
