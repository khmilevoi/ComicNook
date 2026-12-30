import { render } from 'preact';

interface ConfirmRemovalProps {
  title: string;
  onCancel: () => void;
  onRemove: () => void;
}

function ConfirmRemoval({ title, onCancel, onRemove }: ConfirmRemovalProps) {
  return (
    <>
      <div class="row">
        <h2 id="removeTitle">Удалить выпуск?</h2>
      </div>
      <p id="removeName">{title}</p>
      <div class="foot">
        <button class="secondary closeDialog" onClick={onCancel}>
          Отмена
        </button>
        <button class="primary" id="confirmRemove" onClick={onRemove}>
          Удалить
        </button>
      </div>
    </>
  );
}

export function renderConfirmRemoval(dialog: HTMLDialogElement, props: ConfirmRemovalProps) {
  render(<ConfirmRemoval {...props} />, dialog);
}
