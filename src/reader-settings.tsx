import * as jsx from '@reatom/jsx';

interface ReaderSettingsProps {
  onClose: () => void;
  onModeChange: () => void;
  onMotionChange: () => void;
  onDialoguesChange: () => void;
  onDialogueMotionChange: () => void;
}

function ReaderSettings(props: ReaderSettingsProps) {
  return (
    <>
      <div class="row">
        <h2 id="readerSettingsTitle">Настройки чтения</h2>
        <button class="close" on:click={props.onClose} aria-label="Закрыть">
          <svg:svg class="i">
            <svg:use href="#cross" />
          </svg:svg>
        </button>
      </div>
      <label>
        Режим чтения
        <select id="readingMode" on:change={props.onModeChange} autofocus>
          <option value="page">Страница</option>
          <option value="width">По ширине</option>
          <option value="panels">По кадрам</option>
        </select>
        <svg:svg class="i" aria-hidden="true">
          <svg:use href="#chevron" />
        </svg:svg>
      </label>
      <label>
        Переход между кадрами
        <select id="readingMotion" on:change={props.onMotionChange} aria-describedby="motionHint">
          <option value="instant" selected>
            Без анимации
          </option>
          <option value="cinematic">Растворение</option>
          <option value="smooth">Плавный сдвиг</option>
        </select>
        <svg:svg class="i" aria-hidden="true">
          <svg:use href="#chevron" />
        </svg:svg>
      </label>
      <div id="motionHint">
        <p class="shift">
          Если кадры далеко друг от друга или сильно отличаются по размеру, они сменяются сразу.
        </p>
        <p class="reduced">
          На устройстве включено уменьшение движения. Переходы будут без анимации.
        </p>
      </div>
      <label class="dialogueOption">
        Умное приближение диалогов
        <input id="smartDialogues" on:change={props.onDialoguesChange} type="checkbox" checked />
      </label>
      <div id="dialogueOptions">
        <label class="dialogueOption">
          Плавное движение между репликами
          <input
            id="dialogueMotion"
            on:change={props.onDialogueMotionChange}
            type="checkbox"
            aria-describedby="dialogueMotionHint"
            checked
          />
        </label>
        <p id="dialogueMotionHint">
          Приближение и переходы между репликами настраиваются отдельно от смены кадров.
        </p>
      </div>
    </>
  );
}

// Читалка восстанавливает значения полей и использует их при каждом переходе.
// Монтируем один раз, чтобы при открытии диалога сохранялись выбор и прокрутка.
export function mountReaderSettings(dialog: HTMLDialogElement, props: ReaderSettingsProps) {
  dialog.append(<ReaderSettings {...props} />);
}
