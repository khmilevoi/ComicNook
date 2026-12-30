const {createHash,randomUUID} = require('node:crypto');
const {dirname} = require('node:path');
const {idOK} = require('./client.js');
const {source} = require('./jev.cjs');

function reply(res,code,body) {
  res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(body));
}

// Keep only geometry and reading state. The browser never supplies a path,
// image, translation, model prompt or arbitrary diagnostic text.
function snapshot(reader) {
  const {mode,step,russian,reviewed,panels,dialogues} = reader;
  if (!['page','width','panels'].includes(mode) || !Number.isSafeInteger(step) || step<0 ||
      typeof russian!=='boolean' || typeof reviewed!=='boolean') throw Error();
  function rect({x,y,w,h}) {
    if (![x,y,w,h].every(Number.isFinite) || x<0 || y<0 || w<=0 || h<=0 ||
        x+w>1.00001 || y+h>1.00001) throw Error();
    return {x,y,w,h};
  }
  function boxes(list,max) {
    if (list===null) return null;
    if (!Array.isArray(list) || list.length>max) throw Error();
    return list.map(box=>box.bubble ? {...rect(box),bubble:rect(box.bubble)} : rect(box));
  }
  return {mode,step,russian,reviewed,panels:boxes(panels,128),dialogues:boxes(dialogues,512)};
}

module.exports = function analysis(db,catalog,readCatalog,jev,translation) {
  db.exec(`CREATE TABLE IF NOT EXISTS page_analysis_requests(
    request_id TEXT PRIMARY KEY, book_id TEXT NOT NULL, page INTEGER NOT NULL,
    requested_at INTEGER NOT NULL, finished_at INTEGER, status TEXT NOT NULL,
    source_sha256 TEXT, reader_json TEXT NOT NULL, layout_json TEXT, translation_json TEXT
  );
  CREATE INDEX IF NOT EXISTS analysis_by_page ON page_analysis_requests(book_id,page,requested_at);`);
  // Never replay potentially billed work after restarting the service.
  db.prepare("UPDATE page_analysis_requests SET status='interrupted',finished_at=? WHERE status='pending'").run(Date.now());
  const insert = db.prepare(`INSERT INTO page_analysis_requests
    (request_id,book_id,page,requested_at,status,reader_json) VALUES(?,?,?,?,'pending',?)`);
  const get = db.prepare('SELECT * FROM page_analysis_requests WHERE request_id=?');
  const setHash = db.prepare('UPDATE page_analysis_requests SET source_sha256=? WHERE request_id=?');
  const setLayout = db.prepare('UPDATE page_analysis_requests SET layout_json=? WHERE request_id=?');
  const setTranslation = db.prepare('UPDATE page_analysis_requests SET translation_json=? WHERE request_id=?');
  const finish = db.prepare('UPDATE page_analysis_requests SET status=?,finished_at=? WHERE request_id=?');
  const pending = new Map();
  let closed = false;

  async function run(request,id,page,expected,readerPanels) {
    const bytes = await source(dirname(catalog),id,page);
    if (closed) return;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    setHash.run(sha256,request);
    if (expected && sha256!==expected) return finish.run('changed',Date.now(),request);
    // Older readers can still submit a request for a reviewed page.
    // Neither provider should receive it or replace the editorial result.
    const reviewed = await translation.reviewed?.(id,page);
    if (closed) return;
    if (reviewed) {
      if (reviewed.source!==sha256) return finish.run('changed',Date.now(),request);
      const {dialogues,revision} = reviewed;
      setTranslation.run(JSON.stringify({algorithm:'reviewed',after:{dialogues,revision}}),request);
      return finish.run('reviewed',Date.now(),request);
    }
    const input = {id,page,sha256};
    async function stage(work,save,params=input) {
      let result;
      try { result = await work(params); }
      catch { result = {error:'failed'}; }
      if (!closed) save.run(JSON.stringify(result),request);
      return result;
    }
    const layout = await stage(jev.detailed,setLayout);
    if (closed) return;
    // Уточнённые кадры нужны до составления контекста перевода. Снимок
    // читалки годится как запасной вариант только для того же оригинала.
    const text = await stage(translation.refine,setTranslation,{...input,panels:layout.panels,
      readerPanels:expected ? readerPanels : undefined});
    if (closed) return;
    const status = layout.panels && text.after?.revision && text.after.dialogues ? 'ready' :
      layout.panels || text.after?.dialogues || text.after?.revision ? 'partial' : 'failed';
    finish.run(status,Date.now(),request);
  }

  function submit(res,body) {
    const {id,page,sha256,reader} = body || {};
    if (!idOK(id) || !Number.isSafeInteger(page) || page<1 ||
        (sha256!==undefined && (typeof sha256!=='string' || !/^[a-f0-9]{64}$/.test(sha256))) ||
        Object.keys(body).some(k=>!['id','page','sha256','reader'].includes(k))) return reply(res,400);
    let before;
    try { before = snapshot(reader); } catch { return reply(res,400); }
    if (!(page<=readCatalog()?.get(id))) return reply(res,400);
    const key = id+'/'+page;
    const current = pending.get(key);
    if (current) return current.sha256===sha256 ? reply(res,202,{request:current.request}) : reply(res,409);
    if (pending.size>=4) return reply(res,429);
    const request = randomUUID();
    insert.run(request,id,page,Date.now(),JSON.stringify(before));
    pending.set(key,{request,sha256});
    run(request,id,page,sha256,before.panels).catch(()=>{
      if (!closed) finish.run('failed',Date.now(),request);
    }).finally(()=>pending.delete(key)).catch(()=>console.error('Panel analysis storage unavailable'));
    reply(res,202,{request});
  }

  function status(res,request) {
    const row = get.get(request);
    if (!row) return reply(res,404);
    if (row.status==='pending') return reply(res,202,{status:'pending'});
    const layout = JSON.parse(row.layout_json), text = JSON.parse(row.translation_json);
    reply(res,200,{id:row.book_id,page:row.page,status:row.status,sha256:row.source_sha256,
      panels:layout?.panels,version:layout?.version,
      dialogues:layout?.editorial ? layout.dialogues : text?.after?.dialogues,
      revision:text?.after?.revision,error:text?.error});
  }
  return {submit,status,close(){ closed = true; }};
};
