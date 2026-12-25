// Only enable the comparison results for the exact library we inspected.
// Switching the catalog off never invalidates an existing offline download.
function createPanelMatches(data) {
  let groups = new Map(), catalog = '';
  function peers(key, allowVisual = true) {
    const group = groups.get(key);
    if (!group || (group.visual && !allowVisual)) return [];
    return group.keys.filter(k => k !== key);
  }
  async function connect(bytes, records) {
    groups = new Map();
    catalog = '';
    try {
      const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes));
      const hex = Array.from(digest,b => b.toString(16).padStart(2,'0')).join('');
      if (hex !== data.catalog) return false;
      const sizes = new Map(records.map(book => [book.id,book.pages]));
      const next = new Map();
      for (const kind of ['exact','visual']) {
        for (const keys of data[kind]) {
          if (!Array.isArray(keys) || keys.length < 2) return false;
          const group = {keys,visual:kind === 'visual'};
          for (const key of keys) {
            const parts = /^([a-z0-9][a-z0-9-]{0,80})\/([1-9]\d*)$/.exec(key);
            if (!parts || next.has(key) || !sizes.has(parts[1]) || +parts[2] > sizes.get(parts[1])) return false;
            next.set(key,group);
          }
        }
      }
      groups = next;
      catalog = hex;
      return true;
    } catch { return false; }
  }
  return {connect,peers,get catalog(){return catalog;}};
}
if (typeof module !== 'undefined') module.exports = {createPanelMatches};
else globalThis.PanelMatches = createPanelMatches(/* MATCH_DATA */null);
