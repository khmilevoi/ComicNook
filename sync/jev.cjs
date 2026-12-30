const {createHash} = require('node:crypto');
const {constants} = require('node:fs');
const {lstat,open,readFile} = require('node:fs/promises');
const {dirname,join} = require('node:path');
const {idOK} = require('./client.js');

const {review:reviewLayout,validate} = require('./jev-review.cjs');
const model = 'jev-1.16.0';
// Bump when changing the candidate generator, prompts or acceptance policy.
const version = model+':layout-3';
const maxTokens = 65536;
const rate = 42; // nanodollars per input token, even during promotions

function check(ok) {
  if (!ok) throw Error('Jev unavailable');
}

async function source(root,id,page) {
  check(idOK(id) && Number.isSafeInteger(page) && page>0);
  const directory = join(root,id), path = join(directory,page+'.jpg');
  check((await lstat(directory)).isDirectory());
  const file = await lstat(path);
  check(file.isFile() && file.size>0 && file.size<=32*1024*1024);
  const handle = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const current = await handle.stat();
    check(current.dev===file.dev && current.ino===file.ino && current.size===file.size);
    const bytes = await handle.readFile();
    check(bytes.length===file.size && bytes[0]===255 && bytes[1]===216);
    return bytes;
  } finally { await handle.close(); }
}

class BudgetExceeded extends Error {}
class RetryLater extends Error {
  constructor(seconds) {
    super();
    this.seconds=seconds;
  }
}

function budget(db,usd) {
  const cap = Math.floor(Number(usd)*1e9);
  db.exec('CREATE TABLE IF NOT EXISTS jev_usage(month TEXT PRIMARY KEY, tokens INTEGER NOT NULL)');
  const reserve = db.prepare(`INSERT INTO jev_usage VALUES (?,?)
    ON CONFLICT(month) DO UPDATE SET tokens=tokens+excluded.tokens
    WHERE tokens+excluded.tokens<=?`);
  const refund = db.prepare('UPDATE jev_usage SET tokens=tokens-? WHERE month=?');
  const pending = new Map();
  return now=>{
    const month = new Date(now).toISOString().slice(0,7);
    if (!Number.isSafeInteger(cap) || cap<maxTokens*rate) throw new BudgetExceeded();
    if (!reserve.run(month,maxTokens,Math.floor(cap/rate)).changes) {
      // Пока соседняя страница ждёт ответа, её резерв может быть больше
      // фактической цены. Отказ до отправки безопасно отложить на секунду.
      if (pending.has(month)) throw new RetryLater(1);
      throw new BudgetExceeded();
    }
    pending.set(month,(pending.get(month) ?? 0)+1);
    // A crash, timeout or malformed response retains the entire reservation.
    return used=>{
      const count=pending.get(month)-1;
      if (count) pending.set(month,count);
      else pending.delete(month);
      if (used!==undefined) refund.run(maxTokens-used,month);
    };
  };
}

module.exports = function createJev(db,catalog,readCatalog,{
  keyFile=process.env.JEV_API_KEY_FILE, monthlyUSD=process.env.JEV_MONTHLY_USD ?? '5',
  request=fetch, geometry, now=Date.now, pageLayout
}={}) {
  if (!catalog) return null;
  const root = dirname(catalog);
  const reserve = budget(db,monthlyUSD);
  db.exec('CREATE TABLE IF NOT EXISTS jev_cache(hash TEXT PRIMARY KEY, choice TEXT, panels TEXT)');
  const get = db.prepare('SELECT choice,panels FROM jev_cache WHERE hash=?');
  const save = db.prepare('INSERT OR REPLACE INTO jev_cache(hash,choice,panels) VALUES (?,?,?)');
  db.exec(`CREATE TABLE IF NOT EXISTS jev_flags(hash TEXT PRIMARY KEY, reasons TEXT NOT NULL)`);
  const flag=db.prepare('INSERT OR REPLACE INTO jev_flags VALUES (?,?)');
  const clear=db.prepare('DELETE FROM jev_flags WHERE hash=?');
  const tasks = new Map();
  // Keep one explicit review slot independent of downloads and ordinary readers.
  let review;
  let reading=0, cooldown=0;

  async function ask(input,key,signal) {
    signal.throwIfAborted();
    if (now()<cooldown) throw new RetryLater(60);
    const settle = reserve(now());
    let charged;
    try {
      const response = await request('https://api.typesafe.ai/v1/systemone',{
        method:'POST',redirect:'error',signal,
        headers:{Authorization:'Bearer '+key,'Content-Type':'application/json','TypeSafe-Danger-Zone-Images':'true'},
        body:JSON.stringify(input)
      });
      if (response.status!==200) {
        await response.body?.cancel();
        throw Error('Jev unavailable');
      }
      const result = await response.json();
      const used=result.usage?.input_tokens;
      check(result.model===model && Number.isSafeInteger(used) && used>0 && used<=maxTokens);
      const answers = validate(result.answers,input.questions);
      charged=used;
      return answers;
    } catch (error) {
      cooldown=now()+60000;
      throw error;
    } finally { settle(charged); }
  }

  async function detect(bytes,sha256,key,readers,detailed=false) {
    const hash=version+':'+sha256;
    const signal=AbortSignal.timeout(detailed ? 60000 : 25000);
    const engine=geometry || require('./jev-layout.cjs');
    const page=await engine.prepare(bytes,signal,detailed);
    signal.throwIfAborted();
    const cached=get.get(hash);
    if (!detailed && cached?.panels) return JSON.parse(cached.panels);
    const before=JSON.parse(cached?.panels ?? 'null');
    const superseded=new Error('Review completed');
    // Обычный проход делает обзор и одну проверку границ. Сохраняем
    // оплаченный обзор до успешного завершения второго этапа.
    async function query(input) {
      check(detailed || readers.size);
      const overview=!!input.questions.usable;
      if (!detailed && overview && cached?.choice) return JSON.parse(cached.choice);
      const answers=await ask({model,...input},key,signal);
      if (!detailed && overview) {
        if (get.get(hash)?.panels) throw superseded;
        save.run(hash,JSON.stringify(answers),null);
      }
      return answers;
    }
    const result=await reviewLayout({
      page,detailed,before,ask:key ? query : null,
      refine:engine.refine && (settings=>engine.refine(bytes,signal,settings))
    }).catch(error=>{
      if (error!==superseded) throw error;
      return null;
    });
    if (!detailed) {
      const current=get.get(hash)?.panels;
      if (current) return JSON.parse(current);
    }
    save.run(hash,result.choice,JSON.stringify(result.panels));
    if (result.needsReview) flag.run(hash,JSON.stringify(result.reasons));
    else clear.run(hash);
    if (!detailed) return result.panels;
    return {...result,version,algorithm:'detail-2',mode:key ? 'jev' : 'local',sha256,before};
  }

  async function detailed({id,page,sha256}) {
    check(reading<4 && idOK(id) && Number.isSafeInteger(page) && page>0 &&
      page<=readCatalog().get(id) && /^[a-f0-9]{64}$/.test(sha256));
    let bytes,key;
    reading++;
    try {
      const ready = await pageLayout?.(id,page);
      if (ready) {
        check(ready.sha256===sha256);
        return {...ready,version,editorial:true};
      }
      bytes=await source(root,id,page);
      check(createHash('sha256').update(bytes).digest('hex')===sha256);
      if (keyFile) {
        key=(await readFile(keyFile,'utf8')).trim();
        check(/^[!-~]{1,2048}$/.test(key));
      }
    } finally { reading--; }
    const hash=version+':'+sha256;
    if (review?.hash===hash) return review.result;
    check(!review && (!key || now()>=cooldown));
    const result=detect(bytes,sha256,key,null,true)
      .finally(()=>{review=undefined;});
    review={hash,result};
    return result;
  }

  async function resolvePanels(body,background,expected,signal) {
    const {id,page}=body || {};
    const disabled={status:503,seconds:3600,disabled:true};
    const missing={status:404,missing:true};
    if (signal?.aborted) return {status:499};
    if (!keyFile && !pageLayout) return disabled;
    if (!idOK(id) || !Number.isSafeInteger(page) || page<1 ||
        Object.keys(body).length!==2 ||
        (expected!==undefined && !/^[a-f0-9]{64}$/.test(expected))) return {status:400};
    if (reading>=(background ? 3 : 4)) return {status:429,seconds:1};
    try {
      let bytes,key;
      reading++;
      try {
        if (!(page<=readCatalog().get(id))) return missing;
        // Старые клиенты и фоновые запросы могут прийти раньше GET layout.
        // Не записываем редакторские рамки в общий кэш модели.
        const ready = await pageLayout?.(id,page);
        if (ready) {
          const {sha256,panels} = ready;
          if (expected && expected!==sha256) return {status:409};
          return {status:200,data:{panels,version,sha256,editorial:true}};
        }
        if (!keyFile) return disabled;
        key=(await readFile(keyFile,'utf8').catch(()=>'')).trim();
        if (!/^[!-~]{1,2048}$/.test(key)) return disabled;
        try {
          bytes=await source(root,id,page);
        } catch (error) {
          if (error.code==='ENOENT') return missing;
          throw error;
        }
      } finally { reading--; }
      if (signal?.aborted) return {status:499};
      const sha256=createHash('sha256').update(bytes).digest('hex');
      // Check the physical JPEG before joining a task, consulting the cache or paying.
      if (expected && expected!==sha256) return {status:409};
      const hash=version+':'+sha256;
      const cached=get.get(hash);
      let panels;
      if (cached?.panels) panels=JSON.parse(cached.panels);
      else if (background && review?.hash===hash) panels=(await review.result).panels;
      else {
        let task=tasks.get(hash);
        if (!task) {
          if (cooldown>now()) return {status:429,seconds:60};
          // Две фоновые страницы и отдельное место для читалки независимо
          // от порядка запросов. Готовый кеш и общий SHA не занимают места.
          // Запрос без подписчиков всё ещё может ожидать оплаченный ответ.
          const downloads=[...tasks.values()].filter(item=>item.downloads || !item.readers.size);
          if (tasks.size>=3 || (background && downloads.length>=2)) return {status:429,seconds:1};
          task={readers:new Set(),downloads:0};
          task.result=detect(bytes,sha256,key,task.readers).finally(()=>tasks.delete(hash));
          tasks.set(hash,task);
        }
        // Уход читателя не отменяет работу, нужную другому клиенту или серверу.
        const detach=()=>{
          if (task.readers.delete(detach) && background) task.downloads--;
        };
        if (background) task.downloads++;
        task.readers.add(detach);
        signal?.addEventListener('abort',detach,{once:true});
        try { panels=await task.result; }
        finally {
          signal?.removeEventListener('abort',detach);
          detach();
        }
      }
      return {status:200,data:{panels,version,sha256}};
    } catch (error) {
      if (error instanceof RetryLater) return {status:429,seconds:error.seconds};
      if (error instanceof BudgetExceeded) {
        const time=new Date(now());
        const next=Date.UTC(time.getUTCFullYear(),time.getUTCMonth()+1,1);
        return {status:503,seconds:Math.min(86400,Math.ceil((next-time)/1000)),limited:true};
      }
      // Запрос мог быть оплачен. Не планируем автоматический повтор.
      return {status:503};
    }
  }
  async function handle(res,body,headers) {
    const controller=new AbortController();
    res.once('close',()=>controller.abort());
    const background=headers['x-panel-background']==='1';
    const result=await resolvePanels(body,background,headers['x-panel-sha256'],controller.signal);
    if (res.destroyed || controller.signal.aborted) return;
    if (result.data) return res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
      .end(JSON.stringify(result.data));
    const seconds=result.seconds ?? (result.status===503 ? 60 : undefined);
    const extra=result.missing ? {'X-Panel-Missing':'1'} : seconds ? {'Retry-After':String(seconds)} : {};
    res.writeHead(result.status,extra).end();
  }
  handle.background=(body,signal)=>resolvePanels(body,true,undefined,signal);
  handle.detailed=detailed;
  // Чтение готовых кадров не запускает распознавание или платные запросы.
  handle.cachedPanels=sha256=>{
    const row=get.get(version+':'+sha256);
    if (!row?.panels) return;
    try {
      const panels=JSON.parse(row.panels);
      if (Array.isArray(panels) && panels.length) return panels;
    } catch { /* Повреждённый кеш не блокирует перевод. */ }
  };
  return handle;
};

module.exports.source=source;
