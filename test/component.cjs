const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

// Node умеет загружать .ts, а для JSX нужен тот же runtime Preact, что и при сборке.
function component(name, bindings = {}) {
  const fileName = join(__dirname, '..', 'src', name + '.tsx');
  const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      jsxImportSource: 'preact',
    },
  });
  const result = {};
  runInNewContext(
    outputText,
    {
      exports: result,
      require: (specifier) =>
        bindings[specifier] ??
        (specifier.startsWith('./') ? component(specifier.slice(2), bindings) : require(specifier)),
    },
    { filename: fileName },
  );
  return result;
}

module.exports = { component };
