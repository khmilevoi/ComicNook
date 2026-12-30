const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

function typescriptSource(fileName) {
  const ts = require('typescript');
  const { target } = ts.convertCompilerOptionsFromJson(
    require('../tsconfig.json').compilerOptions,
    __dirname,
  ).options;

  // В VM соседние модули и тест предоставляют привязки напрямую.
  // Убираем только границы модуля, не создавая обёртку CommonJS.
  const asScript = () => (file) => {
    const statements = file.statements
      .filter((node) => !ts.isImportDeclaration(node) && !ts.isExportDeclaration(node))
      .map((node) => {
        const flags = ts.getCombinedModifierFlags(node);
        return flags & ts.ModifierFlags.Export
          ? ts.factory.replaceModifiers(node, flags & ~ts.ModifierFlags.ExportDefault)
          : node;
      });
    return ts.factory.updateSourceFile(file, statements);
  };
  return ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: { target, module: ts.ModuleKind.ESNext, alwaysStrict: false },
    transformers: { after: [asScript] },
  }).outputText;
}

exports.scriptSource = (name) => {
  const path = join(__dirname, '..', 'src', name);
  if (existsSync(path + '.ts')) return typescriptSource(path + '.ts');
  return readFileSync(path + '.js', 'utf8')
    .replace(/^import \{[^}]*\} from ['"][^'"]+['"];\s*/gm, '')
    .replace(/^export \{[^}]*\};/gm, '')
    .replace(/^export const /gm, 'const ');
};
