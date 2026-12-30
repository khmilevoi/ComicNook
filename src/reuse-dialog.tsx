import { render } from 'preact';

interface DownloadPlan {
  total: number;
  saved: number;
  exact: number;
  visual: number;
  reused: number;
  missing: number;
}

interface ReuseDialogProps {
  title: string;
  cover: string;
  full: DownloadPlan;
  plan: DownloadPlan;
  reuse: boolean;
  onChange: (checked: boolean) => void;
  onClose: () => void;
}

function ReuseDialog({ title, cover, full, plan, reuse, onChange, onClose }: ReuseDialogProps) {
  const note = full.visual
    ? reuse
      ? 'На телефоне есть ' +
        plan.visual +
        ' стр. с тем же рисунком. Мелкие детали могут отличаться. Остальные возьмём из выбранного издания.'
      : 'Похожие страницы скачаем заново. Точные копии останутся общими.'
    : plan.saved || plan.exact
      ? 'Уже сохранённые страницы не займут дополнительного места.'
      : 'Выпуски пересекаются, но подходящих страниц на устройстве не нашлось.';
  const action =
    plan.missing === 0
      ? 'Сохранить без скачивания'
      : plan.missing === plan.total
        ? 'Скачать полностью'
        : 'Скачать недостающие';
  return (
    <form method="dialog">
      <div class="row">
        <h2 id="reuseTitle">Скачать на устройство</h2>
        <button class="close" type="button" aria-label="Закрыть" onClick={onClose}>
          <svg class="i">
            <use href="#cross" />
          </svg>
        </button>
      </div>
      <div class="planBook">
        <img alt="" src={cover} />
        <div>
          <strong>{title}</strong>
          <p id="planTotal">{'Всего ' + full.total + ' стр.'}</p>
        </div>
      </div>
      <dl aria-live="polite">
        <div id="planSaved" hidden={!plan.saved}>
          <dt>Уже на устройстве</dt>
          <dd>{plan.saved + ' стр.'}</dd>
        </div>
        <div id="planShared" class="sharedCount" hidden={!plan.reused}>
          <dt>Общие страницы</dt>
          <dd>{plan.reused + ' стр.'}</dd>
        </div>
        <div id="planNeeded">
          <dt>Осталось скачать</dt>
          <dd>{plan.missing + ' стр.'}</dd>
        </div>
      </dl>
      <label id="planVisual" hidden={!full.visual}>
        <input
          id="useShared"
          type="checkbox"
          checked={reuse}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
        <span>Использовать похожие страницы из других изданий</span>
      </label>
      <p id="planNote">{note}</p>
      <button id="downloadMissing" class="primary" value="save">
        {action}
      </button>
      <button class="cancelPlan" value="cancel">
        Отмена
      </button>
    </form>
  );
}

export function renderReuseDialog(dialog: HTMLDialogElement, props: ReuseDialogProps) {
  render(<ReuseDialog {...props} />, dialog);
}
