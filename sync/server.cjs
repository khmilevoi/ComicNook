const {readFileSync} = require('node:fs');
const {createServer} = require('node:http');
const {DatabaseSync} = require('node:sqlite');
const {valid,idOK,fields} = require('./client.js');
const translations = require('./translation.cjs');

// The outer LAN proxy terminates TLS and preserves Host. Never infer the
// expected origin from client-controlled Forwarded or X-Forwarded-* headers.
const panelOrigins = new Map([
  ['192.168.50.10:8731','http://192.168.50.10:8731'],
  ['panelhost.local:8731','http://panelhost.local:8731'],
  ['panelhost:8731','http://panelhost:8731'],
  ['panel.lan.example.com','https://panel.lan.example.com']
]);

function sameOrigin(req) {
  const {host,origin} = req.headers;
  const expected = panelOrigins.get(host);
  if (expected) return origin === undefined || origin === expected;
  // Only for direct probes inside the API container and isolated tests.
  return origin === undefined && req.socket.remoteAddress === '127.0.0.1' &&
    host === '127.0.0.1:'+req.socket.localPort;
}

function readCatalog(path) {
  // Read a fresh snapshot after each POST body. The publisher replaces index.json atomically.
  if (path === undefined || path === null) return null;
  const records = JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
  if (!Array.isArray(records) || !records.length) throw Error('Empty catalog');
  const limits = new Map();
  for (const {id,title,pages} of records) {
    if (!idOK(id) || limits.has(id) || typeof title !== 'string' || !title.trim() ||
        !Number.isSafeInteger(pages) || pages < 1) throw Error('Invalid catalog entry');
    limits.set(id,pages);
  }
  return limits;
}

function allowed(limits,id,field,value) {
  return !limits || (limits.has(id) && (field !== 'page' || value <= limits.get(id)));
}

function validChanges(changes,limits) {
  const seen = new Set();
  return Array.isArray(changes) && changes.every(item => {
    if (!Array.isArray(item) || item.length !== 4) return false;
    const [id,f,v,r] = item;
    if (!idOK(id) || !fields.includes(f) || !valid(f,v) || !Number.isSafeInteger(r) ||
        r < 0 || !allowed(limits,id,f,v)) return false;
    const key = id + ':' + f;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function server(path,catalogPath = process.env.CATALOG,translationOptions,jevOptions) {
  let translation, jev, analysis;
  try {
    translation = translations(catalogPath,()=>readCatalog(catalogPath),
      {preparePanels:(body,signal)=>jev?.background?.(body,signal),
        ...translationOptions,cachedPanels:hash=>jev?.cachedPanels(hash)});
  } catch {
    // A missing volume or a queue owned by another instance must not take
    // the reader's progress API offline.
    console.error('Panel translation storage unavailable');
    translation = translations(null,null);
  }
  const db = new DatabaseSync(path);
  try {
    jev = require('./jev.cjs')(db,catalogPath,()=>readCatalog(catalogPath),
      {...jevOptions,pageLayout:translation.pageLayout});
    if (jev?.detailed) analysis = require('./analysis.cjs')(db,catalogPath,()=>readCatalog(catalogPath),jev,translation);
  } catch {
    console.error('Panel layout service unavailable');
  }
  db.exec('CREATE TABLE IF NOT EXISTS marks(id TEXT, field TEXT, value INTEGER, rev INTEGER, PRIMARY KEY(id,field))');
  const get = db.prepare('SELECT value,rev FROM marks WHERE id=? AND field=?');
  const put = db.prepare('INSERT OR REPLACE INTO marks VALUES(?,?,?,?)');
  const all = db.prepare('SELECT * FROM marks');
  function merge(changes,limits) {
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      // Capture both timestamps before any writes, even when opened precedes page.
      const pageOrder = new Map();
      for (const [id,f,v] of changes) {
        if (f !== 'opened' || !v) continue;
        const previous = get.get(id,'opened')?.value;
        if (previous > 0 && previous <= now) pageOrder.set(id,Math.min(v,now)-previous);
      }
      for (const [id,f,v,rev] of changes) {
        const old = get.get(id,f);
        const value = f === 'opened' ? Math.min(v,now) : Number(v);
        // A current revision permits rewinding or clearing a flag. On conflict,
        // prefer the latest page turn, falling back to the larger value on ties.
        if (old && allowed(limits,id,f,old.value) && (f !== 'opened' || old.value <= now) &&
            (old.rev !== rev || f === 'opened')) {
          const order = f === 'page' && pageOrder.get(id);
          if (order ? order < 0 : old.value >= value) continue;
        }
        if (old?.value !== value) put.run(id,f,value,(old?.rev ?? 0)+1);
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    const result = new Map();
    for (const {id,field,value,rev} of all.all()) {
      // Keep marks for temporarily missing editions in SQLite, out of the current response.
      if (!allowed(limits,id,field,value)) continue;
      const exposed = field === 'opened' ? Math.min(value,now) : value;
      if (!result.has(id)) result.set(id,{});
      result.get(id)[field] = [field === 'read' || field === 'fav' ? !!value : exposed,rev];
    }
    return [...result];
  }
  return createServer(async (req,res) => {
    const fail = code => res.writeHead(code).end();
    const report = req.method==='GET' && /^\/api\/analysis\/([a-f0-9-]{36})$/.exec(req.url);
    if (report) {
      if (!sameOrigin(req)) return fail(403);
      if (!analysis) return fail(503);
      try { return analysis.status(res,report[1]); } catch { return fail(503); }
    }
    if (req.method === 'GET' && /^\/api\/translation[/?]/.test(req.url)) {
      if (!sameOrigin(req)) return fail(403);
      return translation.handle(req,res);
    }
    const layout = req.url === '/api/jev/panels';
    const detailed = req.url === '/api/analysis';
    if ((!layout && !detailed && !['/api/progress','/api/translation','/api/translation/dialogues'].includes(req.url)) ||
        req.method !== 'POST') return fail(404);
    if (req.headers['x-panel'] !== '1' || req.headers['content-type'] !== 'application/json' ||
        !sameOrigin(req)) return fail(403);
    let body;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > (layout ? 1024 : detailed ? 131072 : 1048576)) return fail(413);
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { return fail(400); }
    if (detailed) {
      if (!analysis) return fail(503);
      try { return analysis.submit(res,body); } catch { return fail(503); }
    }
    if (layout) {
      if (!jev) return res.writeHead(503,{'Retry-After':'3600'}).end();
      return jev(res,body,req.headers);
    }
    if (req.url !== '/api/progress') return translation.handle(req,res,body);
    const changes = body?.changes;
    let limits;
    try {
      limits = readCatalog(catalogPath);
    } catch { return fail(503); }
    if (!validChanges(changes,limits)) return fail(400);
    try {
      const data = JSON.stringify(merge(changes,limits));
      if (analysis) res.setHeader('X-Panel-Analysis','1');
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(data);
    } catch (e) { console.error(e.message); fail(500); }
  }).on('close',()=>{
    analysis?.close();
    const drained = translation.close();
    if (drained) drained.then(()=>db.close());
    else db.close();
  });
}
module.exports = server;
if (require.main === module) server(process.env.DB || '/data/progress.sqlite').listen(8787,process.env.HOST || '127.0.0.1');
