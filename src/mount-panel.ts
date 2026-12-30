import { mount, type JSX } from '@reatom/jsx';

// Библиотека, читалка и диалоги — соседи в body. mount наблюдает за всем поддеревом
// родителя, поэтому одного наблюдателя достаточно и при повторном открытии.
const observed = new WeakSet<HTMLElement>();

export function mountPanel(panel: HTMLElement, view: JSX.Element) {
  const parent = panel.parentElement;
  if (parent && !observed.has(parent)) {
    panel.replaceChildren();
    mount(panel, view);
    observed.add(parent);
  } else {
    panel.replaceChildren(view);
  }
  return () => panel.replaceChildren();
}
