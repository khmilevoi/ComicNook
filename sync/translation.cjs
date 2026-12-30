const {execFile} = require('node:child_process');
const {createHash,randomUUID} = require('node:crypto');
const {existsSync,lstatSync,mkdirSync,accessSync,constants,readFileSync,renameSync,rmSync,
  writeFileSync} = require('node:fs');
const files = require('node:fs/promises');
const {dirname,join,resolve} = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {idOK} = require('./client.js');
const reviewed = require('./reviewed.cjs');

// Keep the existing single-page error contract and cooldown. Only the download
// manifest receives the more specific, allowlisted diagnosis.
const serviceErrors = new Set(['network','rate_limit','temporary','bad_response']);
const failureCodes = new Set(['auth','quota','unavailable','invalid','too_large','interrupted',
  'missing','no_text',...serviceErrors]);
const failureReason = value=>failureCodes.has(value) ? value : 'processing';
const legacyError = reason=>serviceErrors.has(reason) ? 'unavailable' : reason;

function runWorker(input,output,signal,detailed=false,layout={},detectOnly=false) {
  const python = process.env.PANEL_TRANSLATION_PYTHON || 'python3';
  const worker = process.env.PANEL_TRANSLATION_WORKER || join(__dirname,'../translation/worker.py');
  return new Promise((ok,fail)=>{
    const args = [input,output];
    if (detectOnly) args.unshift(detailed?'--refine-dialogues':'--dialogues');
    else if (detailed) args.unshift('--refine');
    const env = {...process.env,PANEL_READING_LAYOUT:'stdin',PANEL_NODE:process.execPath};
    if (detectOnly) {
      delete env.DEEPL_AUTH_KEY;
      delete env.DEEPL_AUTH_KEY_FILE;
    }
    const child = execFile(python,['-B',worker,...args],{
      windowsHide:true,timeout:180000,maxBuffer:65536,signal,env
    },(err,_,stderr)=>{
      if (!err) return ok();
      // Do not expose subprocess diagnostics, input or credentials.
      fail(Error(stderr.trim().split(/\r?\n/).at(-1)));
    });
    // Геометрия может превышать предел аргументов процесса. Если воркер
    // завершился до чтения, ошибку обработает callback execFile.
    child.stdin?.on('error',()=>{}).end(JSON.stringify(layout));
  });
}

function json(res,code,body) {
  res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(body));
}

function bounds({x,y,w,h}) {
  if (![x,y,w,h].every(Number.isFinite) || x<0 || y<0 || w<=0 || h<=0 ||
      x+w>1 || y+h>1) throw Error('invalid');
  return {x,y,w,h};
}

function geometry(dialogues) {
  if (!Array.isArray(dialogues) || dialogues.length>512) throw Error('invalid');
  // Whitelist only numeric geometry, never OCR text or other worker data.
  return dialogues.map(box=>box.bubble===undefined ? bounds(box) :
    {...bounds(box),bubble:bounds(box.bubble)});
}

function readGeometry(marker,hash,counts) {
  try {
    const stat = lstatSync(marker,{throwIfNoEntry:false});
    if (!stat?.isFile() || stat.size>65536) return;
    const {sha256,dialogues,recognized,translated} = JSON.parse(readFileSync(marker,'utf8'));
    if (sha256!==hash) return;
    const boxes = geometry(dialogues);
    if (counts) {
      if (Number.isSafeInteger(recognized) && recognized>=0) counts.recognized = recognized;
      if (Number.isSafeInteger(translated) && translated>=0) counts.translated = translated;
    }
    return boxes;
  } catch { /* Older and repaired images remain readable without geometry. */ }
}

function dialogueHeader(boxes) {
  if (!boxes?.length) return;
  const rich = JSON.stringify(boxes);
  if (rich.length<=3072) return rich;
  const compact = JSON.stringify(boxes.map(bounds));
  if (compact.length<=3072) return compact;
}

function refinement() {
  return {algorithm:'tiles-context-v1',before:{dialogues:null,revision:null},
    after:{dialogues:null,revision:null,recognized:null,translated:null}};
}

function validPages(pages,limit) {
  return Array.isArray(pages) && pages.length<=4096 && new Set(pages).size===pages.length &&
    pages.every(n=>Number.isSafeInteger(n) && n>=1 && n<=limit);
}

// Подготовка разметки может охватывать уже переведённые страницы. Только
// верхний список pages даёт разрешение на новые обращения к переводчику.
function preparationPages({prepare,intent,pages,retry},limit) {
  if (!prepare || typeof prepare!=='object' || Array.isArray(prepare) || retry!==undefined) return;
  if (intent==='smart') {
    if (Object.keys(prepare).length!==1 || !validPages(prepare.pages,limit) || !prepare.pages.length) return;
    const allowed = new Set(prepare.pages);
    if (pages.every(n=>allowed.has(n))) return prepare.pages;
  } else if (intent==='reading') {
    const {first,last,current} = prepare;
    if (Object.keys(prepare).length!==3 || ![first,last,current].every(Number.isSafeInteger) ||
        first<1 || first>current || current>last || last>limit || last-first>=4096 ||
        !pages.every(n=>n>=first && n<=last)) return;
    const result = [current];
    for (let n=first;n<=last;n++) if (n!==current) result.push(n);
    return result;
  }
}

module.exports = function translations(catalogPath,readCatalog,options={}) {
  const dir = options.dir ?? process.env.PANEL_TRANSLATION_DIR;
  const keyFile = options.keyFile ?? process.env.DEEPL_AUTH_KEY_FILE;
  const enabled = keyFile || options.run || process.env.DEEPL_AUTH_KEY;
  if (!dir || !catalogPath) return {handle:(_,res)=>json(res,503,{status:'disabled'}),
    refine:async()=>({...refinement(),error:'disabled'}),close(){}};
  const root = resolve(dirname(catalogPath));
  const cache = resolve(dir);
  const manual = reviewed(root,cache,geometry);
  const run = options.run || runWorker;
  const detect = options.detect || ((input,dest,signal,detailed,layout)=>
    runWorker(input,dest,signal,detailed,layout,true));
  mkdirSync(cache,{recursive:true,mode:0o700});
  const queueFile = join(cache,'queue.sqlite');
  const db = new DatabaseSync(queueFile);
  // A single owner for this directory. The marks DB remains independent.
  try {
    db.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;"+
      "CREATE TABLE IF NOT EXISTS jobs(id TEXT,n INTEGER,stamp TEXT,state TEXT,hash TEXT,error TEXT,PRIMARY KEY(id,n));"+
      "CREATE INDEX IF NOT EXISTS jobs_state ON jobs(state);"+
      "CREATE TABLE IF NOT EXISTS attempts(hash TEXT PRIMARY KEY,error TEXT);"+
      "CREATE TABLE IF NOT EXISTS paused_books(id TEXT PRIMARY KEY);"+
      "UPDATE jobs SET state='queued' WHERE state='running'; COMMIT");
  } catch (e) { db.close();throw e; }
  const paused = db.prepare('SELECT 1 FROM paused_books WHERE id=?');
  const runnable = "state='queued' AND id NOT IN (SELECT id FROM paused_books)";
  const next = db.prepare("SELECT * FROM jobs WHERE "+runnable+" ORDER BY rowid LIMIT 1");
  const get = db.prepare('SELECT * FROM jobs WHERE id=? AND n=?');
  // Only the most recently requested foreground page jumps the queue.
  // Never interrupt a running call, requeue a failure or discard earlier work.
  let foreground;
  function takeNext() {
    if (foreground) {
      const current = get.get(foreground.id,foreground.n);
      foreground = undefined;
      if (current?.state==='queued' && !paused.get(current.id)) return current;
    }
    return next.get();
  }
  const list = db.prepare('SELECT * FROM jobs WHERE id=? ORDER BY n');
  const schedule = db.prepare("INSERT OR REPLACE INTO jobs VALUES(?,?,?,'queued',?,?)");
  const running = db.prepare("SELECT 1 FROM jobs WHERE hash=? AND state='running'");
  const consumeRetry = db.prepare("UPDATE jobs SET error=NULL WHERE hash=? AND state='queued' AND error='retry'");
  const unschedule = db.prepare("DELETE FROM jobs WHERE id=? AND n=? AND stamp=? AND state='queued'");
  const update = db.prepare('UPDATE jobs SET state=?,hash=?,error=? WHERE id=? AND n=? AND stamp=?');
  const claim = db.prepare("INSERT OR IGNORE INTO attempts VALUES(?,'interrupted')");
  const attempted = db.prepare('SELECT error FROM attempts WHERE hash=?');
  const record = db.prepare('UPDATE attempts SET error=? WHERE hash=?');
  const signal = new AbortController();
  const file = (id,n)=>join(root,id,n+'.jpg');
  const output = hash=>join(cache,hash+'.jpg');
  async function readingLayout(id,n,hash,panels,readerPanels) {
    const page = await manual.pageLayout(id,n);
    if (signal.signal.aborted) throw Error('interrupted');
    if (page?.sha256===hash) {
      return page.ordered ? {panels:page.panels,dialogues:page.dialogues} : {panels:page.panels};
    }
    const frames = panels ?? options.cachedPanels?.(hash) ?? readerPanels;
    return frames?.length ? {panels:frames} : {};
  }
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
  let busy,paidDrain = false,blocked,blockedVersion;
  // Only delay the next translation. A failed page keeps its durable claim,
  // while standalone geometry remains available during the provider outage.
  const scheduleResume = options.scheduleResume || setTimeout;
  let cooldown,delay = 30000;
  function deferTranslations() {
    cooldown = scheduleResume(()=>{
      cooldown = undefined;
      kick();
    },delay);
    delay = Math.min(delay*2,300000);
  }
  function canTranslate() {
    if (!enabled) return;
    const version = credentialVersion();
    if (version && blocked && version !== blockedVersion) blocked = undefined;
    return version;
  }

  // Запрос открытой страницы не создаёт постоянного задания или разрешения на оплату.
  // Share the CPU slot with translation and coalesce repeated polls for the same file.
  const pending = new Map(), recent = new Map();
  const geometryFile = hash=>join(cache,hash+'.geometry.json');
  async function dialogues(res,{id,page:n,...extra}) {
    if (Object.keys(extra).length || !idOK(id) || !Number.isSafeInteger(n) ||
        n<1 || !(readCatalog()?.get(id)>=n)) return json(res,400,{status:'invalid'});
    const page = await manual.pageLayout(id,n) || await manual.page(id,n);
    if (page) return json(res,200,{dialogues:page.dialogues});
    const version = stamp(id,n);
    if (!version) return json(res,404,{status:'missing'});
    const job = get.get(id,n);
    const current = job?.stamp===version ? job : null;
    const key = id+'/'+n+':'+version;
    const cached = recent.get(key);
    const hash = current?.hash || cached?.hash;
    if (hash) {
      const boxes = readGeometry(geometryFile(hash),hash);
      if (boxes) return json(res,200,{dialogues:boxes});
    }
    if (cached?.retryAfter>Date.now()) return json(res,503,{status:'failed'});
    if (!pending.has(key) && current?.state!=='running') {
      if (pending.size>=4) return json(res,429,{status:'busy'});
      pending.set(key,{id,n,hash,version});
      kick(false);
    }
    return json(res,202,{status:'pending'});
  }

  async function analyze(key,{id,n,hash,version}) {
    try {
      const input = file(id,n);
      if (!(readCatalog()?.get(id)>=n) || stamp(id,n)!==version) return;
      hash ??= createHash('sha256').update(await files.readFile(input)).digest('hex');
      if (signal.signal.aborted || stamp(id,n)!==version) return;
      const marker = geometryFile(hash);
      if (!readGeometry(marker,hash)) {
        const layout = await readingLayout(id,n,hash);
        if (signal.signal.aborted || stamp(id,n)!==version) return;
        await detect(input,marker,signal.signal,false,layout);
        if (!readGeometry(marker,hash)) throw Error('processing');
      }
      recent.set(key,{hash});
    } catch {
      recent.set(key,{hash,retryAfter:Date.now()+60000});
    } finally {
      pending.delete(key);
      if (recent.size>128) recent.delete(recent.keys().next().value);
    }
  }

  // Manual refinements use the same CPU slot as ordinary work. They must never
  // replay on restart or hide an existing translation while a new one is built.
  const refinements = new Map();
  function refine({id,page:n,sha256:hash,panels,readerPanels}) {
    if (!idOK(id) || !Number.isSafeInteger(n) || n<1 || !/^[a-f0-9]{64}$/.test(hash) ||
        !(readCatalog()?.get(id)>=n)) return Promise.reject(Error('invalid'));
    const key = id+'/'+n+':'+hash;
    if (refinements.has(key)) return refinements.get(key).promise;
    if (signal.signal.aborted || refinements.size>=4) return Promise.reject(Error('busy'));
    const request = {...Promise.withResolvers(),id,n,hash,panels,readerPanels};
    refinements.set(key,request);
    kick(false);
    return request.promise;
  }
  const digest = data=>createHash('sha256').update(data).digest('hex');
  async function improve({id,n,hash,panels,readerPanels}) {
    const version = stamp(id,n);
    const input = file(id,n);
    const valid = ()=>!signal.signal.aborted && version && stamp(id,n)===version &&
      readCatalog()?.get(id)>=n;
    if (!version || digest(await files.readFile(input))!==hash || !valid()) throw Error('invalid');
    const result = refinement();
    const {before,after} = result;
    const target = output(hash);
    before.dialogues = readGeometry(geometryFile(hash),hash) ?? null;
    if (existsSync(target)) before.revision = digest(await files.readFile(target));
    const layout = await readingLayout(id,n,hash,panels,readerPanels);
    const page = await manual.page(id,n);
    if (page) {
      if (page.source!==hash) throw Error('invalid');
      const {dialogues,revision} = page;
      return {algorithm:'reviewed',before:{dialogues,revision},after:{dialogues,revision}};
    }
    if (!valid()) throw Error('invalid');
    const keyVersion = canTranslate();
    const skip = paused.get(id) ? 'paused' : !keyVersion ? 'disabled' : blocked || (cooldown && 'unavailable');
    const name = randomUUID();
    const marker = geometryFile(name);
    const tmp = output(name);
    try {
      if (skip) {
        await detect(input,marker,signal.signal,true,layout);
        result.error = skip;
      } else {
        // Guard any ordinary queued job for this source against a second charge.
        consumeRetry.run(hash);
        claim.run(hash);
        try {
          await run(input,tmp,signal.signal,true,layout);
          if (!lstatSync(tmp,{throwIfNoEntry:false})?.size) throw Error('processing');
        } catch (e) {
          if (signal.signal.aborted) throw Error('interrupted',{cause:e});
          result.error = legacyError(workerFailure(e,keyVersion,true));
          record.run(result.error,hash);
        }
      }
      if (!valid()) throw Error('invalid');
      after.dialogues = readGeometry(marker,hash,after) ?? null;
      if (!after.dialogues) return {...result,error:result.error || 'processing'};
      renameSync(marker,geometryFile(hash));
      recent.set(id+'/'+n+':'+version,{hash});
      if (recent.size>128) recent.delete(recent.keys().next().value);
      if (result.error) return result;
      const revision = digest(await files.readFile(tmp));
      if (!valid()) throw Error('invalid');
      readGeometry(tmp+'.dialogues.json',revision,after);
      writeFileSync(tmp+'.dialogues.json',JSON.stringify({sha256:revision,dialogues:after.dialogues}));
      writeFileSync(tmp+'.sha256',revision+'\n');
      renameSync(tmp+'.dialogues.json',target+'.dialogues.json');
      renameSync(tmp,target);
      renameSync(tmp+'.sha256',target+'.sha256');
      db.prepare("INSERT OR REPLACE INTO jobs VALUES(?,?,?,'ready',?,NULL)").run(id,n,version,hash);
      record.run(null,hash);
      delay = 30000;
      after.revision = revision;
      return result;
    } finally {
      for (const path of [marker,tmp,tmp+'.dialogues.json',tmp+'.sha256']) rmSync(path,{force:true});
    }
  }

  function workerFailure(e,keyVersion,claimed) {
    const error = failureReason(e.message);
    if (legacyError(error)==='unavailable' && claimed) deferTranslations();
    if (error==='auth' || error==='quota') {
      blocked = error;
      blockedVersion = keyVersion;
      db.prepare("UPDATE jobs SET state='failed',error=? WHERE "+runnable).run(error);
    }
    return error;
  }

  async function drain() {
    if (busy || signal.signal.aborted) return;
    busy = Promise.withResolvers();
    try {
      while (!signal.signal.aborted) {
        if (refinements.size) {
          const [key,request] = refinements.entries().next().value;
          try { request.resolve(await improve(request)); }
          catch { request.reject(Error('processing')); }
          finally { refinements.delete(key); }
          continue;
        }
        if (pending.size) {
          const [key,request] = pending.entries().next().value;
          const existing = get.get(request.id,request.n);
          if (paidDrain && !cooldown && existing?.stamp===request.version && existing.state==='queued' &&
              !paused.get(request.id) && canTranslate() && !blocked) {
            // An already scheduled translation publishes geometry before its paid call.
            foreground = existing;
            pending.delete(key);
          } else {
            await analyze(key,request);
            continue;
          }
        }
        const job = paidDrain && !cooldown && takeNext();
        const keyVersion = job && canTranslate();
        if (!keyVersion || blocked) {
          const item = preparation.nextGeometry();
          if (!item) break;
          try {
            if (!await manual.pageLayout(item.id,item.n) && !await manual.page(item.id,item.n) &&
                !signal.signal.aborted && !paused.get(item.id)) {
              pending.set(item.key,item);
              await analyze(item.key,item);
            }
          } finally {
            preparation.finishGeometry(item);
          }
          continue;
        }
        const {id,n,stamp:version} = job;
        const set = (state,hash=null,error=null)=>update.run(state,hash,error,id,n,version);
        let hash,claimed = false;
        try {
          if (!(readCatalog()?.get(id) >= n) || stamp(id,n)!==version) throw Error('invalid');
          const input = file(id,n);
          hash = digest(await files.readFile(input));
          const layout = await readingLayout(id,n,hash);
          // A reviewed JPEG may arrive while reading the original. Check it
          // after the last asynchronous read, before claiming billable work.
          if (signal.signal.aborted) return;
          if (await manual.page(id,n)) {
            unschedule.run(id,n,version);
            continue;
          }
          if (signal.signal.aborted) return;
          // A pause may have arrived during the read, before any billable work.
          if (paused.get(id)) continue;
          if (stamp(id,n)!==version) throw Error('invalid');
          if (!existsSync(output(hash))) {
            // Write the guard *before* any possible billable call. Recovery
            // accepts an atomic output but never replays an ambiguous charge.
            // Permission belongs to this job and source, not every copy of the
            // same page. Consume it before any call, including across restart.
            claimed = !!claim.run(hash).changes;
            if (job.error==='retry' && job.hash===hash) {
              consumeRetry.run(hash);
              record.run('interrupted',hash);
              claimed = true;
            }
            if (!claimed) throw Error(attempted.get(hash).error || 'missing');
            set('running',hash);
            await run(input,output(hash),signal.signal,false,layout);
            if (!existsSync(output(hash))) throw Error('processing');
            delay = 30000;
            record.run(null,hash);
          }
          set('ready',hash);
        } catch (e) {
          if (signal.signal.aborted) return;
          const error = workerFailure(e,keyVersion,claimed);
          if (claimed) record.run(error,hash);
          set('failed',hash || null,error);
        }
      }
    } finally {
      busy.resolve();
      busy = undefined;
      paidDrain = false;
    }
  }
  function kick(translate=true) {
    // A standalone poll cannot wake a paid queue paused for missing credentials.
    if (translate) paidDrain = true;
    setImmediate(()=>drain().catch(()=>console.error('Panel translation queue unavailable')));
  }
  const preparation = require('./preparation.cjs')(db,{
    preparePanels:options.preparePanels,readCatalog,stamp,manual,signal:signal.signal,kick:()=>kick(false)
  });
  kick();

  function enqueue(id,pages,retry) {
    const jobs = [];
    for (const n of pages) {
      const version = stamp(id,n);
      if (!version) return null;
      const old = get.get(id,n);
      if (old?.stamp !== version) jobs.push([id,n,version,null,null]);
      else if (retry && (old.state==='failed' || (old.state==='ready' && !existsSync(output(old.hash))))) {
        const hash = old.hash && !running.get(old.hash) ? old.hash : null;
        jobs.push([id,n,version,hash,hash ? 'retry' : null]);
      }
    }
    if (jobs.length) {
      if (blocked) return blocked;
      if (db.prepare("SELECT count(*) AS n FROM jobs WHERE state='queued'").get().n+jobs.length>4096) return false;
      db.exec('BEGIN');
      try {
        for (const job of jobs) schedule.run(...job);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK');throw e; }
    }
    return true;
  }

  function manifest(id,limit,pages,review,diagnose=false) {
    const result = {ready:[],pending:[],failed:[]};
    if (paused.get(id)) result.paused = true;
    // The catalog can change independently of the queue. Check only jobs
    // indexed under the requested books, never scan the library directory.
    const jobs = pages ? pages.filter(n=>!review.has(n)).map(n=>get.get(id,n)) : list.all(id);
    for (const job of jobs) {
      if (review.has(job.n)) continue;
      if (!pages && (job.n>limit || job.stamp!==stamp(id,job.n))) continue;
      const key = job.state==='ready' ? (existsSync(output(job.hash))?'ready':'failed') :
        job.state==='failed' ? 'failed' : 'pending';
      result[key].push(job.n);
      if (diagnose && key==='failed') {
        (result.failureReasons ??= {})[job.n] = job.state==='ready' ? 'missing' : failureReason(job.error);
      }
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
    for (const [n,{revision}] of review) {
      result.ready.push(n);
      (result.revisions ??= {})[n] = revision;
    }
    if (review.size) result.ready.sort((a,b)=>a-b);
    return result;
  }

  function sendImage(res,image,boxes) {
    const header = dialogueHeader(boxes);
    if (header) res.setHeader('X-Panel-Dialogues',header);
    return res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'no-store',
      'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}).end(image);
  }

  async function handle(req,res,body) {
    const fail = code=>json(res,code,{status:'failed'});
    try {
      const post = req.method==='POST';
      if (post && req.url==='/api/translation/dialogues') return await dialogues(res,body ?? {});
      const layout = !post && /^\/api\/translation\/([a-z0-9-]+)\/layout$/.exec(req.url);
      if (layout) {
        const id = layout[1];
        const count = idOK(id) && readCatalog()?.get(id);
        if (!count) return fail(404);
        if (count>10000) return fail(400);
        const data = await manual.layouts(id,count);
        const etag = '"'+digest(data)+'"';
        res.setHeader('ETag',etag);
        res.setHeader('Cache-Control','no-store');
        if (req.headers['if-none-match']===etag) return res.writeHead(304).end();
        return res.writeHead(200,{'Content-Type':'application/json'}).end(data);
      }
      if (!post && req.url.startsWith('/api/translation?')) {
        const query = new URLSearchParams(req.url.slice(req.url.indexOf('?')));
        const ids = query.get('ids')?.split(',');
        if (query.size!==1 || !ids || ids.length>64 || new Set(ids).size!==ids.length ||
            !ids.every(idOK)) return fail(400);
        const limits = readCatalog();
        if (ids.some(id=>!limits.has(id))) return fail(400);
        const books = [];
        for (const id of ids) {
          const limit = limits.get(id);
          const review = await manual.list(id,limit);
          books.push([id,manifest(id,limit,null,review,true)]);
        }
        if (!enabled && !books.some(([,book])=>book.ready.length)) return json(res,503,{status:'disabled'});
        res.setHeader('X-Panel-Translation',canTranslate() && !blocked ? 'enabled' : 'disabled');
        return json(res,200,Object.fromEntries(books));
      }
      const match = !post && /^\/api\/translation\/([a-z0-9-]+)(?:\/([1-9]\d*)\.jpg(?:\?revision=[a-f0-9]{64})?)?$/.exec(req.url);
      if (!post && !match) return fail(404);
      const id = post ? body?.id : match[1];
      if (!idOK(id)) return fail(400);
      const limit = readCatalog()?.get(id);
      if (!limit) return fail(400);
      if (post && body.paused!==undefined) {
        if (!enabled) return json(res,503,{status:'disabled'});
        if (typeof body.paused!=='boolean' || Object.keys(body).length!==2) return fail(400);
        if (body.paused) {
          db.prepare('INSERT OR IGNORE INTO paused_books(id) VALUES(?)').run(id);
          if (foreground?.id===id) foreground = undefined;
        } else {
          db.prepare('DELETE FROM paused_books WHERE id=?').run(id);
          preparation.wake();
          kick(!!next.get());
        }
        return json(res,200,manifest(id,limit,null,await manual.list(id,limit)));
      }
      const single = post ? body.pages===undefined : !!match[2];
      const pages = post ? (single ? [body.page] : body.pages) : (single ? [Number(match[2])] : null);
      if (pages!==null || post) {
        if (!validPages(pages,limit) || (post && !single && body.page!==undefined)) return fail(400);
      }
      let prepare;
      if (post) {
        // Legacy clients submit arbitrary download ranges without intent.
        // Reject those old requests rather than billing on reconnect.
        if ((!single || body.intent!==undefined) && !['reading','smart'].includes(body.intent)) return fail(400);
        if (body.intent==='smart' && (single || body.retry || body.priority!==undefined)) return fail(400);
        if (body.retry!==undefined && typeof body.retry!=='boolean') return fail(400);
        if (body.priority!==undefined && !pages.includes(body.priority)) return fail(400);
        if (body.prepare!==undefined) {
          if (single) return fail(400);
          prepare = preparationPages(body,limit);
          if (!prepare) return fail(400);
        } else if (!pages.length) return fail(400);
      }
      if (single) {
        const page = await manual.page(id,pages[0],true);
        if (page) {
          if (!post && req.url.includes('?') && !req.url.endsWith('='+page.revision)) return fail(404);
          return sendImage(res,page.image,page.dialogues);
        }
      }
      const review = single ? new Map() : await manual.list(id,limit,pages);
      const remaining = pages?.filter(n=>!review.has(n));
      if (prepare) {
        if (paused.get(id)) return json(res,409,{status:'paused',paused:true});
        if (!preparation.fits(id,prepare)) return json(res,429,{status:'busy'});
      }
      // Reviewed pages are readable independently of the paid service. A
      // regular single-book probe keeps its historical credential check.
      if (!review.size && !(prepare && !pages.length) && (!enabled || (!single && !canTranslate()))) {
        return json(res,503,{status:'disabled'});
      }
      if (post && remaining.length) {
        if (!canTranslate()) return json(res,503,{status:'disabled'});
        if (paused.get(id)) return json(res,409,{status:'paused',paused:true});
        const accepted = enqueue(id,remaining,body.retry);
        if (typeof accepted==='string') return json(res,503,{status:'failed',error:accepted});
        if (accepted===false) return json(res,429,{status:'busy'});
        if (!accepted) return fail(404);
        const n = single ? body.page : body.priority;
        if (n && !review.has(n) && get.get(id,n)?.state==='queued') foreground = {id,n};
        if (!blocked && next.get()) kick();
      }
      if (prepare) preparation.add(id,prepare,body.prepare.current);
      if (single) {
        const job = get.get(id,pages[0]);
        if (!job || job.stamp!==stamp(id,job.n)) return fail(404);
        if (job.state!=='ready') {
          if (!post) return fail(404);
          if (job.state==='failed') return json(res,503,{status:'failed',error:legacyError(failureReason(job.error))});
          return json(res,202,{status:job.state});
        }
        const path = output(job.hash);
        let image;
        try { image = await files.readFile(path); }
        catch (error) {
          // A single JPEG may vanish after the status poll. If the cache
          // volume itself disappeared, keep the service-wide failure.
          if (!post && error.code==='ENOENT' && error.path===path &&
              (await files.lstat(queueFile)).isFile()) return fail(404);
          throw error;
        }
        return sendImage(res,image,readGeometry(path+'.dialogues.json',digest(image)));
      }
      if (!post) res.setHeader('X-Panel-Translation',canTranslate() && !blocked ? 'enabled' : 'disabled');
      json(res,200,manifest(id,limit,pages,review));
    } catch { fail(503); }
  }
  return {handle,refine,reviewed:manual.page,pageLayout:manual.pageLayout,close() {
    clearTimeout(cooldown);
    signal.abort();
    for (const request of refinements.values()) request.reject(Error('interrupted'));
    const panels = preparation.close();
    if (!busy && !panels) return db.close();
    return Promise.allSettled([busy?.promise,panels]).then(()=>db.close());
  }};
};
