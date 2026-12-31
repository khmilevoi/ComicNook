export interface MatchData {
  catalog: string;
  exact: readonly string[][];
  visual: readonly string[][];
}

interface MatchGroup {
  keys: readonly string[];
  visual: boolean;
}

interface CatalogRecord {
  id: string;
  pages: number;
}

// Подключаем совпадения только для проверенного каталога.
// Отключение карты не затрагивает уже сохранённые страницы.
function createPanelMatches(data: MatchData) {
  let groups = new Map<string, MatchGroup>();
  let catalog = '';

  function peers(key: string, allowVisual = true): string[] {
    const group = groups.get(key);
    if (!group || (group.visual && !allowVisual)) return [];
    return group.keys.filter((k) => k !== key);
  }

  async function connect(bytes: BufferSource, records: readonly CatalogRecord[]): Promise<boolean> {
    groups = new Map();
    catalog = '';
    try {
      const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
      const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
      if (hex !== data.catalog) return false;
      const sizes = new Map(records.map((book) => [book.id, book.pages]));
      const next = new Map<string, MatchGroup>();
      for (const kind of ['exact', 'visual'] as const) {
        for (const keys of data[kind]) {
          if (!Array.isArray(keys) || keys.length < 2) return false;
          const group = { keys, visual: kind === 'visual' };
          for (const key of keys) {
            const parts = /^([a-z0-9][a-z0-9-]{0,80})\/([1-9]\d*)$/.exec(key);
            if (!parts || next.has(key) || !sizes.has(parts[1]) || +parts[2] > sizes.get(parts[1])!)
              return false;
            next.set(key, group);
          }
        }
      }
      groups = next;
      catalog = hex;
      return true;
    } catch {
      return false;
    }
  }

  return {
    connect,
    peers,
    get catalog() {
      return catalog;
    },
  };
}

type MatchEnvironment = typeof globalThis & { PanelMatches: ReturnType<typeof createPanelMatches> };
declare const module: { exports: { createPanelMatches: typeof createPanelMatches } };
const emptyMap: MatchData = { catalog: '', exact: [], visual: [] };

if (typeof module !== 'undefined') module.exports = { createPanelMatches };
else (globalThis as MatchEnvironment).PanelMatches = createPanelMatches(/* MATCH_DATA */ emptyMap);
