import * as jsx from '@reatom/jsx';

type Mode = 'smart' | 'all';

interface ArcOptionsProps {
  title: string;
  available: number;
  total: number;
  activeMode?: Mode;
  onChoose: (mode: Mode) => void;
  onClose: () => void;
  onStop: () => void;
}

const options = [
  {
    mode: 'smart',
    label: 'По пять выпусков',
    hint: 'Скачивать новые выпуски и удалять прочитанные автокопии. Если перевод включён, новые выпуски расходуют лимит DeepL.',
  },
  {
    mode: 'all',
    label: 'Всю арку',
    hint: 'Скачать все доступные выпуски и сохранить их после чтения.',
  },
] as const;

function ArcOptions({
  title,
  available,
  total,
  activeMode,
  onChoose,
  onClose,
  onStop,
}: ArcOptionsProps) {
  return (
    <>
      <div class="row">
        <h2 id="arcOptionsTitle">{title}</h2>
        <button class="close" aria-label="Закрыть" on:click={onClose}>
          <svg:svg class="i" aria-hidden="true">
            <svg:use href="#cross" />
          </svg:svg>
        </button>
      </div>
      {available > 0 ? (
        <>
          <p>
            {available === total
              ? 'Как скачивать выпуски этой арки?'
              : 'На плате доступно ' +
                available +
                ' из ' +
                total +
                '. Остальные открываются онлайн.'}
          </p>
          {options.map(({ mode, label, hint }) => (
            <button
              class="arcOption"
              aria-current={activeMode === mode ? 'true' : undefined}
              on:click={() => onChoose(mode)}
            >
              <span>
                <strong>{label}</strong>
                <small>{hint}</small>
              </span>
              <svg:svg class="i" aria-hidden="true">
                <svg:use href={activeMode === mode ? '#done' : '#next'} />
              </svg:svg>
            </button>
          ))}
        </>
      ) : (
        !activeMode && (
          <>
            <p>Выпуски этой арки открываются онлайн. Скачивание недоступно.</p>
            <button class="primary" on:click={() => onChoose('smart')}>
              Начать чтение
            </button>
          </>
        )
      )}
      {activeMode && (
        <button class="secondary" on:click={onStop}>
          Убрать из активных
        </button>
      )}
    </>
  );
}

export function mountArcOptions(dialog: HTMLDialogElement, props: ArcOptionsProps) {
  dialog.replaceChildren(<ArcOptions {...props} />);
  return () => dialog.replaceChildren();
}
