import { render } from 'preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { CloseButton } from './book-controls';
import { Cover } from './cover';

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
  const address = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const url = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const backup = useRef<HTMLInputElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [placeholder, setPlaceholder] = useState(example);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [fileCover, setFileCover] = useState(book?.cover?.startsWith('data:') ? book.cover : '');
  const [cover, setCover] = useState(book?.cover);
  const preview = useMemo(() => ({ id: '1', title: '?', cover }), [cover]);
  useLayoutEffect(() => () => clearTimeout(timer.current), []);

  function changeAddress(value: string) {
    setError('');
    if (book) return;
    const known = lookup(value);
    setPlaceholder(known?.title || example);
    if (!fileCover && !url.current!.value) setCover(known?.cover);
  }
  function changeUrl(value: string) {
    clearTimeout(timer.current);
    setFileCover('');
    timer.current = window.setTimeout(() => setCover(safeImage(value)), 450);
  }
  async function changeFile(input: HTMLInputElement) {
    const picked = takeFile(input);
    if (!picked) return;
    setBusy(true);
    try {
      const jpeg = await readCover(picked, input);
      if (!jpeg) return;
      clearTimeout(timer.current);
      setFileCover(jpeg);
      url.current!.value = '';
      setError('');
      setCover(jpeg);
    } catch {
      setError('Выбери изображение JPEG, PNG или WebP до 16 МБ.');
    } finally {
      setBusy(false);
    }
  }
  async function importFile(input: HTMLInputElement) {
    const picked = takeFile(input);
    if (!picked) return;
    try {
      await onImport(picked);
    } catch {
      setError('Не удалось прочитать файл. Выбери JSON из экспорта Panel.');
    }
  }

  return (
    <>
      <div class="row">
        <h2 id="editTitle">{book ? 'Изменить выпуск' : 'Добавить выпуск'}</h2>
        <CloseButton onClose={onClose} />
      </div>
      <form
        id="form"
        onSubmit={(event) => {
          event.preventDefault();
          const message = onSave(
            address.current!.value,
            title.current!.value.trim(),
            url.current!.value.trim(),
            fileCover,
          );
          if (message) setError(message);
        }}
      >
        <label class="field">
          Ссылка Marvel или ID выпуска
          <input
            id="address"
            ref={address}
            required
            maxLength={2000}
            autoComplete="off"
            placeholder="Ссылка на выпуск или его номер ID"
            autoCapitalize="off"
            defaultValue={book?.id || ''}
            onInput={(event) => changeAddress(event.currentTarget.value)}
          />
        </label>
        <label class="field">
          Название <span>· необязательно</span>
          <input
            id="name"
            ref={title}
            maxLength={120}
            placeholder={placeholder}
            defaultValue={book?.title || ''}
          />
        </label>
        <div class="upload">
          {cover && <Cover model={preview} />}
          <label class="field">
            Обложка <span>· необязательно</span>
            <input
              id="coverUrl"
              ref={url}
              type="url"
              autoComplete="off"
              autoCapitalize="off"
              placeholder={fileCover ? 'Файл выбран' : 'https://…'}
              defaultValue={book?.cover && !book.cover.startsWith('data:') ? book.cover : ''}
              onInput={(event) => changeUrl(event.currentTarget.value)}
            />
          </label>
          <button
            type="button"
            class="iconBtn"
            id="pick"
            aria-label="Выбрать обложку на устройстве"
            title="Выбрать обложку"
            onClick={() => file.current!.click()}
          >
            <svg class="i">
              <use href="#photo" />
            </svg>
          </button>
          <input
            type="file"
            id="file"
            ref={file}
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={(event) => changeFile(event.currentTarget)}
          />
        </div>
        <p role="alert" class="error" id="error">
          {error}
        </p>
        <div class="foot">
          <button type="button" class="secondary closeDialog" onClick={onClose}>
            Отмена
          </button>
          <button class="primary" id="save" disabled={busy}>
            {book ? 'Сохранить' : 'Добавить'}
          </button>
        </div>
      </form>
      <div class="backup" hidden={!!book}>
        <button id="downloadData" onClick={onExport}>
          <svg class="i">
            <use href="#download" />
          </svg>
          Экспорт
        </button>
        <button id="loadData" onClick={() => backup.current!.click()}>
          <svg class="i">
            <use href="#upload" />
          </svg>
          Импорт
        </button>
        <input
          type="file"
          id="importFile"
          ref={backup}
          accept=".json,application/json"
          hidden
          onChange={(event) => importFile(event.currentTarget)}
        />
      </div>
    </>
  );
}

export function renderEditor(dialog: HTMLDialogElement, props: EditorProps) {
  render(null, dialog);
  render(<Editor {...props} />, dialog);
}
