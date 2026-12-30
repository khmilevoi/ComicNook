const { component } = require('./component.cjs');

// VM читалки даёт полям и кнопкам постоянные объекты. Применяем к ним свойства
// настоящих компонентов, а не дублируем здесь расчёт доступности, текста и действий.
const fixtures = new WeakMap();
const { mountReader } = component('reader-view', {
  preact: {
    ...require('preact'),
    render(tree, root) { fixtures.get(root)(tree); },
  },
  'preact/hooks': { useMemo: create => create() },
});

function readerView($) {
  const previous = new WeakMap();
  function apply(element, props) {
    const old = previous.get(element) ?? {};
    for (const name of new Set([...Object.keys(old), ...Object.keys(props)])) {
      const value = props[name];
      if (name === 'class') {
        for (const cls of (old.class || '').split(/\s+/).filter(Boolean)) element.classList.remove(cls);
        for (const cls of (value || '').split(/\s+/).filter(Boolean)) element.classList.add(cls);
      } else if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (value == null) delete element.dataset[key];
        else element.dataset[key] = value;
      } else if (name.startsWith('on')) {
        element[name.toLowerCase()] = value;
      } else if (name === 'hidden' || name === 'disabled') {
        element[name] = !!value;
      } else if (value == null) {
        element.removeAttribute(name);
      } else {
        element.setAttribute(name, value);
      }
    }
    previous.set(element, props);
  }

  function visit(node, parent) {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node !== 'object') return String(node);
    if (Array.isArray(node)) return node.map(child => visit(child, parent)).join('');
    const { type, props } = node;
    if (typeof type === 'function') return visit(type(props), parent);
    const { children, ref = node.ref, ...attributes } = props;
    const selector = props.id ? '#' + props.id :
      type === 'span' && parent?.id === 'folio' ? '#folio span' :
      type === 'strong' || type === 'small' ? type : null;
    if (!selector) {
      // Заглушка иконки в VM хранит идентификатор символа вместо SVG-дерева.
      if (type === 'use' && parent) parent.firstChild = { id: props.href.slice(1) };
      return visit(children, parent);
    }
    const element = $(selector);
    apply(element, attributes);
    element.firstChild = null;
    element.textContent = visit(children, element);
    ref?.(element);
    return element.textContent;
  }
  return (panel, ...args) => {
    fixtures.set(panel, visit);
    return mountReader(panel, ...args);
  };
}

module.exports = { readerView };
