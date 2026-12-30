const { existsSync, readFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const {
  jsx: emit,
  jsxFactory,
  jsxFragmentFactory,
  target,
} = ts.convertCompilerOptionsFromJson(
  require('../../tsconfig.json').compilerOptions,
  __dirname,
).options;

// В Node канал синхронизации, который Reatom открывает при импорте,
// не должен удерживать завершившийся процесс тестов.
function loadCore() {
  const Channel = globalThis.BroadcastChannel;
  try {
    globalThis.BroadcastChannel = class extends Channel {
      constructor(name) {
        super(name);
        this.unref();
      }
    };
    return require('@reatom/core');
  } finally {
    globalThis.BroadcastChannel = Channel;
  }
}

// JSX также импортирует core, поэтому загружаем его первым.
const core = loadCore();

// Используем те же фабрики JSX, что и при сборке приложения.
function component(name, bindings = {}) {
  const path = join(__dirname, '..', '..', 'src', name);
  const fileName = existsSync(path + '.tsx') ? path + '.tsx' : path + '.ts';
  const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target,
      jsx: emit,
      jsxFactory,
      jsxFragmentFactory,
    },
  });
  const result = {};
  runInNewContext(
    outputText,
    {
      exports: result,
      require: (specifier) =>
        bindings[specifier] ??
        (specifier === '@reatom/core'
          ? core
          : specifier.startsWith('./') || specifier.startsWith('../')
            ? component(join(dirname(name), specifier), bindings)
            : require(specifier)),
    },
    { filename: fileName },
  );
  return result;
}

// В Node проверяем дерево и обработчики без браузера. Геттеры читают настоящие атомы.
const jsx = {
  hf: Symbol('Fragment'),
  h(type, props, ...children) {
    const attributes = { ...props };
    if (children.length)
      attributes.children =
        typeof type !== 'function' && children.length === 1 ? children[0] : children;
    return typeof type === 'function' ? type(attributes) : { type, props: attributes };
  },
};

module.exports = { component, core, jsx };
