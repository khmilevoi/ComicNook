const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { compileFunction, createContext } = require('node:vm');
const ts = require('typescript');

// В изолированной VM нет BroadcastChannel. Иначе при импорте core открывает
// канал синхронизации вкладок и удерживает процесс Node после завершения тестов.
const parsingContext = createContext({
  Request, Response, Headers, AbortController, AbortSignal, URL, URLSearchParams,
  console, queueMicrotask, setTimeout, clearTimeout,
});
const modules = {};
function load(filename, source = readFileSync(filename, 'utf8')) {
  const exports = {};
  const init = compileFunction(source, ['exports', 'require'], { parsingContext, filename });
  init(exports, name => modules[name]);
  return exports;
}
for (const name of ['@reatom/core', '@reatom/jsx']) modules[name] = load(require.resolve(name));
const { DOM } = modules['@reatom/jsx'];
const { context, bind } = modules['@reatom/core'];

const { jsx, jsxFactory, jsxFragmentFactory, target } = ts.convertCompilerOptionsFromJson(
  require('../../tsconfig.json').compilerOptions, __dirname,
).options;
function component(name, extension = '.tsx') {
  const fileName = join(__dirname, '..', '..', 'src', name + extension);
  const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target, jsx, jsxFactory, jsxFragmentFactory,
    },
  });
  return load(fileName, outputText);
}

modules['../shared/mount-panel'] = component('shared/mount-panel', '.ts');
const { mountReader } = component('reader/reader-view');
const { mountReaderSettings } = component('reader/reader-settings');

// Настоящий @reatom/jsx работает с деревом VM. Изменения фрагментов между
// комментариями и замена Image должны быть видны тем же узлам, что и движку.
function readerView(element) {
  class Node {
    children = [];
    hidden = false;
    disabled = false;
    checked = false;
    value = '';

    constructor(name, data) {
      Object.assign(this, element());
      this.nodeName = name;
      this.data = data;
      // Тесты читают атрибуты через node[name]. Они не должны превращаться
      // в свойства DOM при проверке name in node в рантайме JSX.
      return new Proxy(this, {
        get: (node, key, self) =>
          key in node ? Reflect.get(node, key, self) : node.attributes[key],
      });
    }

    get firstChild() { return this.children[0]; }
    get index() { return this.parentNode.children.indexOf(this); }
    get nextSibling() { return this.parentNode?.children[this.index + 1]; }
    get textContent() { return this.data ?? this.children.map(node => node.textContent).join(''); }
    cloneNode() { return new Node(this.nodeName, this.data); }
    get className() { return this.classList.value; }
    set className(value) { this.classList.value = value; }

    querySelector(selector) {
      const [first, rest] = selector.split(' ');
      for (const child of this.children) {
        const found = first === '#' + child.id || first === child.nodeName ||
          first.startsWith('.') && child.classList.contains(first.slice(1));
        if (found) return rest ? child.querySelector(rest) : child;
        const nested = child.querySelector?.(selector);
        if (nested) return nested;
      }
      return null;
    }

    insert(index, node) {
      if (typeof node !== 'object') node = new Node('#text', String(node));
      if (node.nodeName === '#fragment') {
        for (const child of [...node.children]) this.insert(index++, child);
        return;
      }
      if (node.parentNode) node.remove();
      this.children.splice(index, 0, node);
      node.parentNode = this;
      if (this.isConnected) root.notify?.([{ removedNodes: [], addedNodes: [node] }]);
    }
    get isConnected() { return this === root || !!this.parentNode?.isConnected; }
    append(...nodes) { for (const node of nodes) this.insert(this.children.length, node); }
    replaceChildren(...nodes) {
      for (const child of [...this.children]) child.remove();
      this.append(...nodes);
    }
    prepend(node) { this.insert(0, node); }
    before(node) { this.parentNode.insert(this.index, node); }
    after(node) { this.parentNode.insert(this.index + 1, node); }
    replaceWith(node) { this.before(node); this.remove(); }
    remove() {
      if (this.parentNode) this.parentNode.children.splice(this.index, 1);
      this.parentNode = null;
    }
  }
  const root = new Node('section');
  root.parentElement = new Node('body');
  root.id = 'reader';
  const $ = selector => selector === '#reader' ? root : root.querySelector(selector);
  const dom = {
    HTMLElement: Node,
    MutationObserver: class {
      constructor(notify) { this.notify = notify; }
      observe() { root.notify = this.notify; }
    },
    document: {
      createElement: name => new Node(name),
      createElementNS: (_, name) => new Node(name),
      createTextNode: data => new Node('#text', data),
      createComment: () => new Node('#comment', ''),
      createDocumentFragment: () => new Node('#fragment'),
      createRange: () => ({
        setStartAfter(node) { this.start = node; },
        setEndBefore(node) { this.end = node; },
        deleteContents() {
          while (this.start.nextSibling !== this.end) this.start.nextSibling.remove();
        },
      }),
    },
  };
  // У каждого вызова openReader свой DOM и контекст, включая поздние ответы.
  return context.start(() => {
    DOM.set(dom);
    return {
      $, Node,
      mountReaderSettings: bind(mountReaderSettings),
      mountReader: bind((...args) => {
        const view = mountReader(...args);
        const read = bind(() => view.state);
        return { update: bind(view.update), get state() { return read(); } };
      }),
    };
  });
}

module.exports = { readerView };
