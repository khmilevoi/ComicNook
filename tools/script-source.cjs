const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// The VM fixtures supply their own catalog, UI and storage bindings. Keep the
// module bodies in the same realm as those fixtures without starting the app.
exports.scriptSource = (name) =>
  readFileSync(join(__dirname, '..', 'src', name + '.js'), 'utf8')
    .replace(/^import \{[^}]*\} from ['"][^'"]+['"];\s*/gm, '')
    .replace(/^export \{[^}]*\};/gm, '')
    .replace(/^export const /gm, 'const ');
