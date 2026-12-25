const {execFile} = require('node:child_process');
const {createHash} = require('node:crypto');
const {existsSync,lstatSync,mkdirSync,accessSync,constants,readFileSync} = require('node:fs');
const {readFile} = require('node:fs/promises');
const {dirname,join,resolve} = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {idOK} = require('./client.js');

function runWorker(input,output,signal) {
  const python = process.env.PANEL_TRANSLATION_PYTHON || 'python3';
  const worker = process.env.PANEL_TRANSLATION_WORKER || join(__dirname,'../translation/worker.py');
  return new Promise((ok,fail)=>{
    execFile(python,['-B',worker,input,output],{
      windowsHide:true,timeout:180000,maxBuffer:65536,signal
    },(err,_,stderr)=>{
      if (!err) return ok();
      // Do not expose subprocess diagnostics, input or credentials.
      fail(Error(stderr.trim().split(/\r?\n/).at(-1)));
    });
  });
}

function json(res,code,body) {
  res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(body));
}

module.exports = function translations(catalogPath,readCatalog,options={}) {
  const dir = options.dir ?? process.env.PANEL_TRANSLATION_DIR;
  const keyFile = options.keyFile ?? process.env.DEEPL_AUTH_KEY_FILE;
  const enabled = dir && catalogPath && (keyFile || options.run || process.env.DEEPL_AUTH_KEY);
  if (!enabled) return {handle:(_,res)=>json(res,503,{status:'disabled'}),close(){}};
  const root = resolve(dirname(catalogPath));
  const cache = resolve(dir);
  const run = options.run || runWorker;
  mkdirSync(cache,{recursive:true,mode:0o700});
  const db = new DatabaseSync(join(cache,'queue.sqlite'));
  // A single owner for this directory. The marks DB remains independent.
  try {
    db.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;"+
      "CREATE TABLE IF NOT EXISTS jobs(id TEXT,n INTEGER,stamp TEXT,state TEXT,hash TEXT,error TEXT,PRIMARY KEY(id,n));"+
      "CREATE INDEX IF NOT EXISTS jobs_state ON jobs(state);"+
      "CREATE TABLE IF NOT EXISTS attempts(hash TEXT PRIMARY KEY,error TEXT);"+
      "UPDATE jobs SET state='queued' WHERE state='running'; COMMIT");
  } catch (e) { db.close();throw e; }
  const next = db.prepare("SELECT * FROM jobs WHERE state='queued' ORDER BY rowid LIMIT 1");
  const get = db.prepare('SELECT * FROM jobs WHERE id=? AND n=?');
  // Only the most recently requested foreground page jumps the queue.
  // Never interrupt a running call, requeue a failure or discard earlier work.
  let foreground;
  function takeNext() {
    if (foreground) {
      const current = get.get(foreground.id,foreground.n);
      foreground = undefined;
      if (current?.state==='queued') return current;
    }
    return next.get();
  }
  const list = db.prepare('SELECT * FROM jobs WHERE id=? ORDER BY n');
  const schedule = db.prepare("INSERT OR REPLACE INTO jobs VALUES(?,?,?,'queued',NULL,NULL)");
  const update = db.prepare('UPDATE jobs SET state=?,hash=?,error=? WHERE id=? AND n=? AND stamp=?');
  const claim = db.prepare("INSERT OR IGNORE INTO attempts VALUES(?,'interrupted')");
  const attempted = db.prepare('SELECT error FROM attempts WHERE hash=?');
  const record = db.prepare('UPDATE attempts SET error=? WHERE hash=?');
  const signal = new AbortController();
  const file = (id,n)=>join(root,id,n+'.jpg');
  const output = hash=>join(cache,hash+'.jpg');
  function stamp(id,n) {
    try {
      if (!lstatSync(join(root,id)).isDirectory()) return null;
      const st = lstatSync(file(id,n),{bigint:true});
      return st.isFile() && st.size > 0 ? [st.ino,st.size,st.mtimeNs,st.ctimeNs].join(':') : null;
    } catch { return null; }
  }
  // rpi secrets push --apply can replace the file without restarting Compose.
  // Only Python reads credentials. A configured file always outranks the env key.
  function credentialVersion() {
    if (!keyFile) return 'environment';
    try {
      const st = lstatSync(keyFile,{bigint:true});
      if (!st.isFile() || !st.size) return null;
      accessSync(keyFile,constants.R_OK);
      return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join(':');
    } catch { return null; }
  }
  let busy = false,blocked,blockedVersion;
  function canTranslate() {
    const version = credentialVersion();
    if (version && blocked && version !== blockedVersion) blocked = undefined;
    return version;
  }
  async function drain() {
    if (busy || signal.signal.aborted) return;
    busy = true;
    try {
      for (let job; !signal.signal.aborted && (job=takeNext());) {
        const keyVersion = canTranslate();
        if (!keyVersion || blocked) break;
        const {id,n,stamp:version} = job;
        const set = (state,hash=null,error=null)=>update.run(state,hash,error,id,n,version);
        set('running');
        let hash,claimed = false;
        try {
          if (!(readCatalog()?.get(id) >= n) || stamp(id,n)!==version) throw Error('invalid');
          const input = file(id,n);
          hash = createHash('sha256').update(await readFile(input)).digest('hex');
          if (signal.signal.aborted) return;
          if (stamp(id,n)!==version) throw Error('invalid');
          if (!existsSync(output(hash))) {
            // Write the guard *before* any possible billable call. Recovery
            // accepts an atomic output but never replays an ambiguous charge.
            claimed = !!claim.run(hash).changes;
            if (!claimed) throw Error(attempted.get(hash).error || 'missing');
            set('running',hash);
            await run(input,output(hash),signal.signal);
            if (!existsSync(output(hash))) throw Error('processing');
            record.run(null,hash);
          }
          set('ready',hash);
        } catch (e) {
          if (signal.signal.aborted) return;
          const error = ['auth','quota','unavailable','invalid','too_large','interrupted','missing'].includes(e.message)
            ? e.message : 'processing';
          if (claimed) record.run(error,hash);
          set('failed',hash || null,error);
          if (['auth','quota','unavailable'].includes(error)) {
            if (error!=='unavailable') {
              blocked = error;
              blockedVersion = keyVersion;
            }
            db.prepare("UPDATE jobs SET state='failed',error=? WHERE state='queued'").run(error);
          }
        }
      }
    } finally {
      busy = false;
      if (signal.signal.aborted) db.close();
    }
  }
  function kick() {
    setImmediate(()=>drain().catch(()=>console.error('Panel translation queue unavailable')));
  }
  kick();

  function enqueue(id,pages,retry) {
    const jobs = [];
    const reset = [];
    for (const n of pages) {
      const version = stamp(id,n);
      if (!version) return null;
      const old = get.get(id,n);
      if (old?.stamp !== version) jobs.push([id,n,version]);
      else if (retry && (old.state==='failed' || (old.state==='ready' && !existsSync(output(old.hash))))) {
        jobs.push([id,n,version]);
        if (old.hash) reset.push(old.hash);
      }
    }
    if (jobs.length) {
      if (blocked) return blocked;
      if (db.prepare("SELECT count(*) AS n FROM jobs WHERE state='queued'").get().n+jobs.length>4096) return false;
      db.exec('BEGIN');
      try {
        const forget = db.prepare("DELETE FROM attempts WHERE hash=? AND NOT EXISTS (SELECT 1 FROM jobs WHERE state='running' AND hash=?)");
        for (const hash of reset) forget.run(hash,hash);
        for (const job of jobs) schedule.run(...job);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK');throw e; }
    }
    return true;
  }

  function manifest(id,limit,pages) {
    const result = {ready:[],pending:[],failed:[]};
    // The catalog can change independently of the queue. Check only jobs
    // indexed under the requested books, never scan the library directory.
    const jobs = pages ? pages.map(n=>get.get(id,n)) : list.all(id);
    for (const job of jobs) {
      if (!pages && (job.n>limit || job.stamp!==stamp(id,job.n))) continue;
      const key = job.state==='ready' ? (existsSync(output(job.hash))?'ready':'failed') :
        job.state==='failed' ? 'failed' : 'pending';
      result[key].push(job.n);
      if (key==='ready') {
        const marker = output(job.hash)+'.sha256';
        try {
          const stat = lstatSync(marker,{throwIfNoEntry:false});
          if (!stat?.isFile() || stat.size>66) continue;
          const digest = readFileSync(marker,'ascii').trim();
          if (/^[a-f0-9]{64}$/.test(digest)) (result.revisions ??= {})[job.n] = digest;
        } catch { /* Optional repair metadata must not hide a ready translation. */ }
      }
    }
    return result;
  }

  async function handle(req,res,body) {
    const fail = code=>json(res,code,{status:'failed'});
    try {
      const post = req.method==='POST';
      if (!post && req.url.startsWith('/api/translation?')) {
        const query = new URLSearchParams(req.url.slice(req.url.indexOf('?')));
        const ids = query.get('ids')?.split(',');
        if (query.size!==1 || !ids || ids.length>64 || new Set(ids).size!==ids.length ||
            !ids.every(idOK)) return fail(400);
        const limits = readCatalog();
        if (ids.some(id=>!limits.has(id))) return fail(400);
        res.setHeader('X-Panel-Translation',canTranslate() && !blocked ? 'enabled' : 'disabled');
        return json(res,200,Object.fromEntries(ids.map(id=>[id,manifest(id,limits.get(id))])));
      }
      const match = !post && /^\/api\/translation\/([a-z0-9-]+)(?:\/([1-9]\d*)\.jpg(?:\?revision=[a-f0-9]{64})?)?$/.exec(req.url);
      if (!post && !match) return fail(404);
      const id = post ? body?.id : match[1];
      if (!idOK(id)) return fail(400);
      const limit = readCatalog()?.get(id);
      if (!limit) return fail(400);
      const single = post ? body.pages===undefined : !!match[2];
      // Cache discovery and image reads need no credentials. Keep this
      // single-book capability probe distinct from ?ids= cache lookups.
      if ((post || !single) && !canTranslate()) return json(res,503,{status:'disabled'});
      const pages = post ? (single ? [body.page] : body.pages) : (single ? [Number(match[2])] : null);
      if (pages!==null || post) {
        if (!Array.isArray(pages) || !pages.length || pages.length>4096 ||
            (post && !single && body.page!==undefined) || new Set(pages).size!==pages.length ||
            !pages.every(n=>Number.isSafeInteger(n) && n>=1 && n<=limit)) return fail(400);
      }
      if (post) {
        // Legacy clients submit arbitrary download ranges without intent.
        // Reject those old requests rather than billing on reconnect.
        if ((!single || body.intent!==undefined) && !['reading','smart'].includes(body.intent)) return fail(400);
        if (body.intent==='smart' && (single || body.retry || body.priority!==undefined)) return fail(400);
        if (body.retry!==undefined && typeof body.retry!=='boolean') return fail(400);
        if (body.priority!==undefined && !pages.includes(body.priority)) return fail(400);
        const accepted = enqueue(id,pages,body.retry);
        if (typeof accepted==='string') return json(res,503,{status:'failed',error:accepted});
        if (accepted===false) return json(res,429,{status:'busy'});
        if (!accepted) return fail(404);
        const n = single ? body.page : body.priority;
        if (n && get.get(id,n)?.state==='queued') foreground = {id,n};
        if (!busy && !blocked && next.get()) kick();
      }
      if (single) {
        const job = get.get(id,pages[0]);
        if (!job || job.stamp!==stamp(id,job.n)) return fail(404);
        if (job.state!=='ready') {
          if (!post) return fail(404);
          if (job.state==='failed') return json(res,503,{status:'failed',error:job.error});
          return json(res,202,{status:job.state});
        }
        const image = await readFile(output(job.hash));
        return res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'no-store',
          'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}).end(image);
      }
      json(res,200,manifest(id,limit,pages));
    } catch { fail(503); }
  }
  return {handle,close() {
    signal.abort();
    if (!busy) db.close();
  }};
};
