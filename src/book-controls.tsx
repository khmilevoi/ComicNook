import { useState } from 'preact/hooks';

export function Icon({ id, className = '' }: { id: string; className?: string }) {
  return (
    <svg class={className ? 'i ' + className : 'i'} aria-hidden="true">
      <use href={'#' + id} />
    </svg>
  );
}

export function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button class="close" aria-label="Закрыть" onClick={onClose}>
      <svg class="i">
        <use href="#cross" />
      </svg>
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
  const [, refresh] = useState(0);
  if (!action) return null;
  const { completed, title, label, text } = action.status();
  return (
    <button
      ref={(button) => {
        if (button) action.register(button, () => refresh((version) => version + 1));
      }}
      class={(compact ? '' : 'action ') + 'getCopy' + (completed ? ' saved' : '')}
      title={title}
      aria-label={label}
      onClick={action.onClick}
    >
      <Icon id={completed ? 'done' : 'getIcon'} />
      {!compact && text}
    </button>
  );
}
