import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function read(directory, filename) {
  return JSON.parse(readFileSync(join(directory, filename), 'utf8').replace(/^\uFEFF/, ''), (key, value) => {
    if (key === '__proto__') throw Error('Недопустимый ключ в ' + filename);
    return value;
  });
}

export function readProfile(directory) {
  if (!directory) return {};
  const data = read(directory, 'profile.json');
  const arrays = ['defaults', 'volumes', 'extraAliases', 'curatedArcs', 'synonyms',
    'volumeGroups', 'catalogOrder', 'skipCovers', 'routeGroups'];
  const records = ['guide', 'chapterStarts', 'nextStory', 'collectedEnds', 'labels',
    'extraChapters', 'coverPages'];
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      Object.entries(data).some(([key, value]) => arrays.includes(key) ? !Array.isArray(value) :
        !records.includes(key) || !value || typeof value !== 'object' || Array.isArray(value))) {
    throw Error('Неверные поля в profile.json');
  }
  if (Object.entries(data.coverPages || {}).some(([id, page]) =>
    !/^[a-z0-9][a-z0-9-]{0,80}$/.test(id) || !Number.isSafeInteger(page) || page < 1)) {
    throw Error('Неверная обложка в profile.json');
  }
  return data;
}

export function readMaps(directory) {
  const has = (file) => directory && existsSync(join(directory, file));
  const map = has('page-matches.json') ? read(directory, 'page-matches.json') : null;
  const sizes = has('page-sizes.json') ? read(directory, 'page-sizes.json') : null;
  if ((map && (!/^[0-9a-f]{64}$/.test(map.catalog) || ![map.exact, map.visual].every(Array.isArray))) ||
      (sizes && (!/^[0-9a-f]{64}$/.test(sizes.catalog) || !sizes.sizes ||
        typeof sizes.sizes !== 'object' || Array.isArray(sizes.sizes))) ||
      (map && sizes && map.catalog !== sizes.catalog)) throw Error('Invalid offline page map');
  return {map:map || {catalog:sizes?.catalog || '',exact:[],visual:[]},sizes};
}
