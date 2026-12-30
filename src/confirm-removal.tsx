/** @jsxRuntime classic */
/** @jsx jsx.h */
import { action, atom, bind, computed } from '@reatom/core';
import * as jsx from '@reatom/jsx';

interface Issue {
  id: string;
  title: string;
}

export function createConfirmRemoval(dialog: HTMLDialogElement, remove: (id: string) => void) {
  const selected = atom<Issue | null>(null, 'confirmRemoval.selected');
  const title = computed(() => selected()?.title ?? '', 'confirmRemoval.title');
  let view: ReturnType<typeof jsx.mount> | undefined;

  dialog.addEventListener(
    'close',
    bind(() => {
      // После close() пользователь мог уже открыть диалог для другого выпуска.
      if (dialog.open) return;
      view?.unmount();
      view = undefined;
      selected.set(null);
    }),
  );

  function onRemove() {
    const issue = selected();
    if (dialog.open && issue) remove(issue.id);
  }

  const ConfirmRemoval = () => (
    <div>
      <div class="row">
        <h2 id="removeTitle">Удалить выпуск?</h2>
      </div>
      <p id="removeName">{title}</p>
      <div class="foot">
        <button class="secondary closeDialog" on:click={() => dialog.close()}>
          Отмена
        </button>
        <button class="primary" id="confirmRemove" on:click={onRemove}>
          Удалить
        </button>
      </div>
    </div>
  );

  return action(({ id, title }: Issue) => {
    selected.set({ id, title });
    view ??= jsx.mount(dialog, <ConfirmRemoval />);
    dialog.showModal();
  }, 'confirmRemoval.open');
}
