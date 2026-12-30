import {readProfile} from './library-profile.mjs';
import {scriptSource} from './script-source.cjs';
// Reuse the same chapter ranges as the reader, including aliases for local extras.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url));
const index = read('.panel-stage/library/index.json');
const catalog = createHash('sha256').update(index).digest('hex');
const directory = process.argv[2] || process.env.PANEL_LIBRARY_PROFILE;
if (!directory) throw Error('Укажите папку профиля библиотеки');
const profile = readProfile(directory);
const sources = ['arcs/book-arcs', 'books/editions']
  .map(scriptSource).join('\n');
const ranges = runInNewContext(sources + `
  const defaults = profile.defaults || [];
  connectEditions();
  [...pagesForIssue.values()]
    .filter(copies => copies.length > 1)
    .map(copies => copies.map(({book, page, last}) => [book.id, page, last]));
`, {localBooks: JSON.parse(index), profile}, {timeout: 3000});

if (!ranges.length || ranges.some(pair => pair.length !== 2 || pair[0][0] === pair[1][0])) {
  throw new Error('Review the chapter layout before matching this catalog');
}
console.log(JSON.stringify({catalog, ranges}));
