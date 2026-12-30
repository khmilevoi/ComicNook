import { action, atom, reatomFieldSet, sleep, withAbort, withAsync, wrap } from '@reatom/core';
import * as jsx from '@reatom/jsx';
import { CloseButton } from '../shared/book-controls';
import { Cover } from '../shared/cover';
import { mountPanel } from '../shared/mount-panel';

interface Book {
  id: string;
  title: string;
  cover?: string;
}

interface EditorProps {
  book: Book | null;
  lookup: (address: string) => Book | undefined;
  safeImage: (url: string) => string;
  onSave: (address: string, title: string, url: string, fileCover: string) => string | undefined;
  onExport: () => void;
  onImport: (file: File) => Promise<void>;
  onClose: () => void;
}

async function readCover(file: File, input: HTMLInputElement) {
  if (!['image/jpeg', 'image/webp', 'image/png'].includes(file.type) || file.size > 16000000)
    throw Error();
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!input.closest('dialog')?.open) return;
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 480 / img.width, 720 / img.height);
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function takeFile(input: HTMLInputElement) {
  const file = input.files?.[0];
  input.value = '';
  return file;
}

const example = 'Например, New Avengers #1';

function Editor({ book, lookup, safeImage, onSave, onExport, onImport, onClose }: EditorProps) {
  const placeholder = atom(example, 'editor.placeholder');
  const error = atom('', 'editor.message');
  const fileCover = atom(book?.cover?.startsWith('data:') ? book.cover : '', 'editor.fileCover');
  const cover = atom(book?.cover, 'editor.cover');
  const { fields } = reatomFieldSet(
    {
      address: book?.id || '',
      title: book?.title || '',
      url: book?.cover && !fileCover() ? book.cover : '',
    },
    'editor.form',
  );

  function field(form: HTMLFormElement, id: string) {
    return form.elements.namedItem(id) as HTMLInputElement;
  }

  const changeAddress = action((input: HTMLInputElement) => {
    error.set('');
    if (book) return;
    const known = lookup(input.value);
    placeholder.set(known?.title || example);
    if (!fileCover() && !field(input.form!, 'coverUrl').value) cover.set(known?.cover);
  }, 'editor.changeAddress');
  const changeUrl = action(async (value: string) => {
    fileCover.set('');
    await wrap(sleep(450));
    cover.set(safeImage(value));
  }, 'editor.changeUrl').extend(withAbort());

  const changeFile = action(async (input: HTMLInputElement) => {
    const picked = takeFile(input);
    if (!picked) return;
    try {
      const jpeg = await wrap(readCover(picked, input));
      if (!jpeg) return;
      changeUrl.abort();
      fileCover.set(jpeg);
      field(input.form!, 'coverUrl').value = '';
      fields.url.change('');
      error.set('');
      cover.set(jpeg);
    } catch {
      error.set('Выбери изображение JPEG, PNG или WebP до 16 МБ.');
    }
  }, 'editor.changeFile').extend(withAsync());
  const importFile = action(async (input: HTMLInputElement) => {
    const picked = takeFile(input);
    if (!picked) return;
    try {
      await wrap(onImport(picked));
    } catch {
      error.set('Не удалось прочитать файл. Выбери JSON из экспорта Panel.');
    }
  }, 'editor.importFile').extend(withAsync());

  const file = (
    <input
      type="file"
      id="file"
      accept="image/png,image/jpeg,image/webp"
      hidden
      on:change={(event) => changeFile(event.currentTarget)}
    />
  ) as HTMLInputElement;
  const backup = (
    <input
      type="file"
      id="importFile"
      accept=".json,application/json"
      hidden
      on:change={(event) => importFile(event.currentTarget)}
    />
  ) as HTMLInputElement;

  return (
    <>
      <div class="row">
        <h2 id="editTitle">{book ? 'Изменить выпуск' : 'Добавить выпуск'}</h2>
        <CloseButton onClose={onClose} />
      </div>
      <form
        id="form"
        ref={() => () => changeUrl.abort()}
        on:submit={(event) => {
          event.preventDefault();
          // Автозаполнение может изменить поля без события input.
          const form = event.currentTarget;
          const message = onSave(
            field(form, 'address').value,
            field(form, 'name').value.trim(),
            field(form, 'coverUrl').value.trim(),
            fileCover(),
          );
          if (message) error.set(message);
        }}
      >
        <label class="field">
          Ссылка Marvel или ID выпуска
          <input
            id="address"
            model:field={fields.address}
            required
            maxlength={2000}
            autocomplete="off"
            placeholder="Ссылка на выпуск или его номер ID"
            autocapitalize="off"
            on:input={(event) => changeAddress(event.currentTarget)}
          />
        </label>
        <label class="field">
          Название <span>· необязательно</span>
          <input id="name" model:field={fields.title} maxlength={120} placeholder={placeholder} />
        </label>
        <div class="upload">
          {() => cover() && <Cover model={{ id: '1', title: '?', cover: cover() }} />}
          <label class="field">
            Обложка <span>· необязательно</span>
            <input
              id="coverUrl"
              model:field={fields.url}
              type="url"
              autocomplete="off"
              autocapitalize="off"
              placeholder={() => (fileCover() ? 'Файл выбран' : 'https://…')}
              on:input={(event) => changeUrl(event.currentTarget.value)}
            />
          </label>
          <button
            type="button"
            class="iconBtn"
            id="pick"
            aria-label="Выбрать обложку на устройстве"
            title="Выбрать обложку"
            on:click={() => file.click()}
          >
            <svg:svg class="i">
              <svg:use href="#photo" />
            </svg:svg>
          </button>
          {file}
        </div>
        <p role="alert" class="error" id="error">
          {error}
        </p>
        <div class="foot">
          <button type="button" class="secondary closeDialog" on:click={onClose}>
            Отмена
          </button>
          <button class="primary" id="save" disabled={() => !changeFile.ready()}>
            {book ? 'Сохранить' : 'Добавить'}
          </button>
        </div>
      </form>
      <div class="backup" hidden={!!book}>
        <button id="downloadData" on:click={onExport}>
          <svg:svg class="i">
            <svg:use href="#download" />
          </svg:svg>
          Экспорт
        </button>
        <button id="loadData" on:click={() => backup.click()}>
          <svg:svg class="i">
            <svg:use href="#upload" />
          </svg:svg>
          Импорт
        </button>
        {backup}
      </div>
    </>
  );
}

export function renderEditor(dialog: HTMLDialogElement, props: EditorProps) {
  mountPanel(dialog, <Editor {...props} />);
}
