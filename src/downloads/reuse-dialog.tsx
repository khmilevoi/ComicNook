import { atom, type Atom } from '@reatom/core';
import * as jsx from '@reatom/jsx';
import { mountPanel } from '../shared/mount-panel';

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

function planNote({ full, plan, reuse }: ReuseDialogProps) {
  return full.visual
    ? reuse
      ? 'На телефоне есть ' +
        plan.visual +
        ' стр. с тем же рисунком. Мелкие детали могут отличаться. Остальные возьмём из выбранного издания.'
      : 'Похожие страницы скачаем заново. Точные копии останутся общими.'
    : plan.saved || plan.exact
      ? 'Уже сохранённые страницы не займут дополнительного места.'
      : 'Выпуски пересекаются, но подходящих страниц на устройстве не нашлось.';
}

function planAction(plan: DownloadPlan) {
  return plan.missing === 0
    ? 'Сохранить без скачивания'
    : plan.missing === plan.total
      ? 'Скачать полностью'
      : 'Скачать недостающие';
}

function ReuseDialog({ state }: { state: Atom<ReuseDialogProps> }) {
  return (
    <form method="dialog">
      <div class="row">
        <h2 id="reuseTitle">Скачать на устройство</h2>
        <button class="close" type="button" aria-label="Закрыть" on:click={() => state().onClose()}>
          <svg:svg class="i">
            <svg:use href="#cross" />
          </svg:svg>
        </button>
      </div>
      <div class="planBook">
        <img alt="" src={() => state().cover} />
        <div>
          <strong>{() => state().title}</strong>
          <p id="planTotal">{() => 'Всего ' + state().full.total + ' стр.'}</p>
        </div>
      </div>
      <dl aria-live="polite">
        <div id="planSaved" hidden={() => !state().plan.saved}>
          <dt>Уже на устройстве</dt>
          <dd>{() => state().plan.saved + ' стр.'}</dd>
        </div>
        <div id="planShared" class="sharedCount" hidden={() => !state().plan.reused}>
          <dt>Общие страницы</dt>
          <dd>{() => state().plan.reused + ' стр.'}</dd>
        </div>
        <div id="planNeeded">
          <dt>Осталось скачать</dt>
          <dd>{() => state().plan.missing + ' стр.'}</dd>
        </div>
      </dl>
      <label id="planVisual" hidden={() => !state().full.visual}>
        <input
          id="useShared"
          type="checkbox"
          checked={() => state().reuse}
          on:change={(event) => state().onChange(event.currentTarget.checked)}
        />
        <span>Использовать похожие страницы из других изданий</span>
      </label>
      <p id="planNote">{() => planNote(state())}</p>
      <button id="downloadMissing" class="primary" value="save">
        {() => planAction(state().plan)}
      </button>
      <button class="cancelPlan" value="cancel">
        Отмена
      </button>
    </form>
  );
}

const plans = new WeakMap<HTMLDialogElement, Atom<ReuseDialogProps>>();

export function renderReuseDialog(dialog: HTMLDialogElement, props: ReuseDialogProps) {
  const current = plans.get(dialog);
  if (current) {
    current.set(props);
    return;
  }
  const state = atom(props, 'reuseDialog.plan');
  plans.set(dialog, state);
  mountPanel(dialog, <ReuseDialog state={state} />);
}
