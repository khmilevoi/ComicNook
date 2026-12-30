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
  const slots = 2;
  const next = db.prepare(`SELECT id,n,version FROM preparation WHERE stage=?
    AND id NOT IN (SELECT id FROM paused_books) ORDER BY rowid LIMIT ?`);
  const priority = db.prepare('SELECT id,n,version FROM preparation WHERE id=? AND n=? AND stage=?');
  const set = db.prepare('UPDATE preparation SET stage=? WHERE id=? AND n=? AND version=?');
  const remove = db.prepare('DELETE FROM preparation WHERE id=? AND n=? AND version=?');
  const paused = db.prepare('SELECT 1 FROM paused_books WHERE id=?');
  const claim = db.prepare(`INSERT INTO preparation_attempts(id,n,version) VALUES(?,?,?)
    ON CONFLICT(id,n) DO UPDATE SET version=excluded.version
    WHERE preparation_attempts.version<>excluded.version`);
  const release = db.prepare('DELETE FROM preparation_attempts WHERE id=? AND n=? AND version=?');
  const active = new Map(), delayed = new Map();
  const key = item=>item.id+'/'+item.n;
  let scheduled, foreground, closed=false;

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
    const available = item=>stage!=='layout' || (!active.has(key(item)) && !delayed.has(key(item)));
    if (foreground && !paused.get(foreground.id)) {
      const item = priority.get(foreground.id,foreground.n,stage);
      if (item && available(item)) return item;
    }
    // При свободном слоте занята максимум одна из первых двух строк.
    return next.all(stage,stage==='layout' ? slots : 1).find(available);
  }

  function finishGeometry({id,n,version}) {
    if (!signal.aborted && !paused.get(id)) remove.run(id,n,version);
  }

  function nextGeometry() {
    const item = take('geometry');
    if (item) item.key = item.id+'/'+item.n+':'+item.version;
    return item;
  }

  async function processPage(item) {
    const {id,n,version}=item;
    const change = stage=>set.run(stage,id,n,version);
    if (!(readCatalog()?.get(id)>=n) || stamp(id,n)!==version ||
        await manual.pageLayout(id,n) || await manual.page(id,n)) {
      finishGeometry({id,n,version});
      return;
    }
    if (closed || signal.aborted) return;
    if (paused.get(id) || stamp(id,n)!==version) {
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
    if (closed || signal.aborted) return;
    if (!result || result.status===200 || result.status===404 || result.seconds>0) {
      release.run(id,n,version);
    }
    if (result?.status===429 && result.seconds>0) {
      if (!change('layout').changes) return;
      // Задержка касается одного слота. Не перебираем всю очередь при
      // ответе 429, не запускаем эту же страницу из соседнего слота.
      const timer=setTimeout(()=>{
        delayed.delete(key(item));
        wake();
      },result.seconds*1000);
      timer.unref();
      delayed.set(key(item),timer);
      return;
    }
    // Missing credentials, an exhausted budget or a failed layout must never
    // prevent local OCR, or cause a second billable translation.
    change('geometry');
    kick();
  }

  function wake() {
    if (closed || signal.aborted || scheduled || active.size+delayed.size>=slots) return;
    scheduled = setImmediate(()=>{
      scheduled = undefined;
      while (!closed && !signal.aborted && active.size+delayed.size<slots) {
        const item = take('layout');
        if (!item) return;
        // Резервируем страницу до первой асинхронной проверки разметки.
        // До перехода в running перезапуск не теряет неоплаченные задания.
        const task=Promise.resolve().then(()=>processPage(item)).catch(()=>{
          if (closed || signal.aborted) return;
          set.run('geometry',item.id,item.n,item.version);
          kick();
        }).finally(()=>{
          active.delete(key(item));
          wake();
        });
        active.set(key(item),task);
      }
    });
  }

  wake();
  return {fits,add,wake,nextGeometry,finishGeometry,close() {
    closed=true;
    clearImmediate(scheduled);
    for (const timer of delayed.values()) clearTimeout(timer);
    delayed.clear();
    if (active.size) return Promise.allSettled(active.values());
  }};
};
