import { atom, type Atom } from '@reatom/core';

// Сразу после show() навигация переводит фокус и восстанавливает прокрутку.
// Вставляем новые узлы синхронно и перемещаем только изменившие порядок.
export function keyedRows<T>(parent: Element, name: string, render: (current: Atom<T>) => Element) {
  interface Row {
    current: Atom<T>;
    element: Element;
  }
  let rows = new Map<string, Row[]>();
  return (items: T[], key: (item: T) => string) => {
    const next = new Map<string, Row[]>();
    const ordered: Element[] = [];
    for (const item of items) {
      const id = key(item);
      const group = next.get(id) ?? [];
      let row = rows.get(id)?.[group.length];
      if (row) {
        row.current.set(item);
      } else {
        const current = atom(item, name + '.' + id);
        row = { current, element: render(current) };
      }
      group.push(row);
      next.set(id, group);
      ordered.push(row.element);
    }
    for (const [id, group] of rows) {
      const length = next.get(id)?.length ?? 0;
      for (let i = length; i < group.length; i++) group[i].element.remove();
    }
    let before = parent.firstElementChild;
    for (const element of ordered) {
      if (element === before) before = before.nextElementSibling;
      else if (element.isConnected && parent.moveBefore) parent.moveBefore(element, before);
      else parent.insertBefore(element, before);
    }
    rows = next;
  };
}
