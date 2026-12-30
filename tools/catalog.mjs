import { existsSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { assignArcs } from './catalog-arcs.mjs';

const staging = '.panel-stage';
const partial = process.argv.includes('--preview');
const order = [
  'secret-wars','thors','secret-wars-journal','siege','inhumans','civil-war',
  'planet-hulk','armor-wars','marvel-zombies','ghost-racers','red-skull',
  'future-imperfect','marvel-1872','weirdworld','official-guide',
];
const entries = ['pdfs','archives'].flatMap(source => {
  const file = join(staging,source+'.json');
  if (partial && !existsSync(file)) return [];
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/,''));
});
const ids = new Set();
const catalog = entries.map(({id,title,pages,arc}) => {
  if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(id) || ids.has(id) || typeof title !== 'string'
      || !title.trim() || !Number.isInteger(pages) || pages <= 0) throw Error('Invalid entry: ' + id);
  ids.add(id);
  for (let i = 0; i <= pages; i++) {
    const file = join(staging,'library',id,(i || 'cover')+'.jpg');
    const stat = statSync(file);
    if (!stat.isFile() || !stat.size) throw Error('Missing page: ' + file);
  }
  return arc === undefined ? {id,title,pages} : {id,title,pages,arc};
});
if (!catalog.length || (!partial && !order.every(id => ids.has(id)))) throw Error('Incomplete library');
const rank = id => order.includes(id) ? order.indexOf(id) : order.length;
catalog.sort((a,b) => rank(a.id)-rank(b.id));
const indexed = assignArcs([], catalog);
writeFileSync(join(staging,'library','index.json'),JSON.stringify(indexed,null,2)+'\n');
console.log(catalog.length,'books,',catalog.reduce((n,b)=>n+b.pages,0),'pages');
