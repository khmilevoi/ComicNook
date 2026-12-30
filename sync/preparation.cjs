'use strict';

// The reader sends the actual issue window, including already downloaded pages.
// This queue owns layout and geometry only. It never grants permission to translate.
module.exports = function preparation(db,{preparePanels,readCatalog,stamp,manual,signal,kick}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS preparation(
      id TEXT NOT NULL, n INTEGER NOT NULL, version TEXT NOT NULL, stage TEXT NOT NULL,
      PRIMARY KEY(id,n)
    );
    CREATE INDEX IF NOT EXISTS preparation_stage ON preparation(stage);
    CREATE TABLE IF NOT EXISTS preparation_attempts(
      id TEXT NOT NULL, n INTEGER NOT NULL, version TEXT NOT NULL, PRIMARY KEY(id,n)
    );
    UPDATE preparation SET stage='geometry' WHERE stage='running';
  `);
  const count = db.prepare('SELECT count(*) AS total FROM preparation');
  const get = db.prepare('SELECT version FROM preparation WHERE id=? AND n=?');
  const put = db.prepare(`INSERT INTO preparation(id,n,version,stage) VALUES(?,?,?,'layout')
    ON CONFLICT(id,n) DO UPDATE SET version=excluded.version,stage='layout'
    WHERE preparation.version<>excluded.version`);
  const next = db.prepare(`SELECT id,n,version FROM preparation WHERE stage=?
    AND id NOT IN (SELECT id FROM paused_books) ORDER BY rowid LIMIT 1`);
  const priority = db.prepare('SELECT id,n,version FROM preparation WHERE id=? AND n=? AND stage=?');
  const set = db.prepare('UPDATE preparation SET stage=? WHERE id=? AND n=? AND version=?');
  const remove = db.prepare('DELETE FROM preparation WHERE id=? AND n=? AND version=?');
  const paused = db.prepare('SELECT 1 FROM paused_books WHERE id=?');
  const claim = db.prepare(`INSERT INTO preparation_attempts(id,n,version) VALUES(?,?,?)
    ON CONFLICT(id,n) DO UPDATE SET version=excluded.version
    WHERE preparation_attempts.version<>excluded.version`);
  const release = db.prepare('DELETE FROM preparation_attempts WHERE id=? AND n=? AND version=?');
  let scheduled, active, retry, foreground;

  function fits(id,pages) {
    let size = count.get().total;
    if (size+pages.length<=4096) return true;
    return pages.every(n=>get.get(id,n) || ++size<=4096);
  }

  function add(id,pages,current) {
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const n of pages) {
        const version = stamp(id,n);
        if (version) put.run(id,n,version);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    if (current) foreground = {id,n:current};
    wake();
  }

  function take(stage) {
    if (foreground && !paused.get(foreground.id)) {
      const item = priority.get(foreground.id,foreground.n,stage);
      if (item) return item;
    }
    return next.get(stage);
  }

  function finishGeometry({id,n,version}) {
    if (!signal.aborted && !paused.get(id)) remove.run(id,n,version);
  }

  function nextGeometry() {
    const item = take('geometry');
    if (item) item.key = item.id+'/'+item.n+':'+item.version;
    return item;
  }

  async function processPage({id,n,version}) {
    const change = stage=>set.run(stage,id,n,version);
    if (!(readCatalog()?.get(id)>=n) || stamp(id,n)!==version ||
        await manual.pageLayout(id,n) || await manual.page(id,n)) {
      finishGeometry({id,n,version});
      return;
    }
    if (signal.aborted || paused.get(id) || stamp(id,n)!==version) {
      finishGeometry({id,n,version});
      return;
    }
    // A restart after a possible charge must not repeat the Jev request.
    // Only a rejection before submission can go back to the layout queue.
    if (!change('running').changes) return;
    if (!preparePanels || !claim.run(id,n,version).changes) {
      change('geometry');
      kick();
      return;
    }
    const result = await preparePanels({id,page:n},signal);
    if (signal.aborted) return;
    if (!result || result.status===200 || result.status===404 || result.seconds>0) {
      release.run(id,n,version);
    }
    if (result?.status===429 && result.seconds>0) {
      change('layout');
      retry = setTimeout(()=>{ retry=undefined; wake(); },result.seconds*1000);
      retry.unref();
      return;
    }
    // Missing credentials, an exhausted budget or a failed layout must never
    // prevent local OCR, or cause a second billable translation.
    change('geometry');
    kick();
  }

  function wake() {
    if (signal.aborted || scheduled || retry || active) return;
    scheduled = setImmediate(()=>{
      scheduled = undefined;
      if (signal.aborted) return;
      const item = take('layout');
      if (!item) return;
      active = processPage(item).catch(()=>{
        if (signal.aborted) return;
        set.run('geometry',item.id,item.n,item.version);
        kick();
      }).finally(()=>{
        active = undefined;
        wake();
      });
    });
  }

  wake();
  return {fits,add,wake,nextGeometry,finishGeometry,close() {
    clearImmediate(scheduled);
    clearTimeout(retry);
    return active;
  }};
};
