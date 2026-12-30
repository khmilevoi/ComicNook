import { reviewedLayout } from './reviewed-layout.js';

function editorialLayout(book,page,sha256,remote) {
  if (!Number.isInteger(page) || page<1 || page>book.pages) return;
  const row = remote?.id===book.id && remote.count===book.pages && remote.pages[page];
  if (!row || (sha256 && row[0]!==sha256)) return;
  const [,frames,text,{ordered=true,cover=page===1,editorial=true}={}] = row;
  const layout = reviewedLayout([frames,text]);
  if (ordered) layout.dialogues.forEach((box,index) => { box.readingIndex = index; });
  if (editorial) layout.editorial = book.id;
  return {...layout,cover};
}

function validRegion(row,frame) {
  if (!Array.isArray(row) || row.length<4 || row.length>132 ||
      !row.every(x=>Number.isInteger(x) && x>=0 && x<=10000)) return false;
  const [l,t,r,b] = row;
  if (l>=r || t>=b) return false;
  if (row.length===4) return true;
  if (!frame) return row.length===8 && row[4]<row[6] && row[5]<row[7];
  if (row.length<10 || row.length%2) return false;
  let area = 0;
  for (let i=4,j=row.length-2;i<row.length;j=i,i+=2) {
    const x=row[i], y=row[i+1];
    if (x<l || x>r || y<t || y>b) return false;
    area += x*row[j+1]-y*row[j];
  }
  return area!==0;
}

async function readEdition(response,book) {
  const max = 2*1024*1024;
  if (response.status!==200 || response.redirected ||
      Number(response.headers.get('Content-Length'))>max) return;
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength>max) return;
  const data = JSON.parse(new TextDecoder().decode(bytes));
  if (data?.version!==1 || data.id!==book.id || data.count!==book.pages || data.count>10000 ||
      !data.pages || typeof data.pages!=='object' || Array.isArray(data.pages)) return;
  for (const [key,row] of Object.entries(data.pages)) {
    if (!/^[1-9]\d*$/.test(key) || Number(key)>book.pages ||
        !Array.isArray(row) || (row.length!==3 && row.length!==4)) return;
    const [sha,frames,text,options={}] = row;
    if (!options || typeof options!=='object' || Array.isArray(options) ||
        Object.entries(options).some(([name,value]) =>
          !['ordered','editorial','cover'].includes(name) || typeof value!=='boolean')) return;
    if (typeof sha!=='string' || !/^[a-f0-9]{64}$/.test(sha) ||
        !Array.isArray(frames) || frames.length>128 ||
        !frames.every(box=>validRegion(box,true)) || !Array.isArray(text) ||
        (!frames.length && text.length) || text.length>512 ||
        !text.every(box=>validRegion(box,false))) return;
  }
  return data;
}

// Снимок переживает обновление оболочки. Никогда не заменяем его ответом с ошибкой.
function createEditorialStore(env,changed) {
  const snapshots = new Map(), pending = new Map(), expires = new Map();
  const online = () => env.navigator?.onLine!==false && !env.PanelDownloads?.offline;
  async function load(book) {
    const id = book.id, url = '/api/translation/'+id+'/layout';
    const accept = (data,etag) => { snapshots.set(id,{data,etag}); changed(id); };
    let cache, etag = snapshots.get(id)?.etag;
    try {
      cache = await env.caches?.open('panel-editorial-v1');
      const cached = !snapshots.has(id) && await cache?.match(url);
      const saved = cached && await readEdition(cached,book);
      if (saved) {
        etag = cached.headers.get('ETag');
        accept(saved,etag);
      }
    } catch { /* Память браузера недоступна, пробуем сервер. */ }
    if (!online()) return;
    const headers = /^"[a-f0-9]{64}"$/.test(etag) ? {'If-None-Match':etag} : {};
    const response = await env.fetch(url,{headers,cache:'no-store',redirect:'error',
      signal:AbortSignal.timeout(7000)});
    if (response.status!==304) {
      const latest = await readEdition(cache ? response.clone() : response,book);
      if (!latest) return;
      accept(latest,response.headers.get('ETag'));
      if (cache) await cache.put(url,response);
    }
  }
  const supported = book => book?.local && env.fetch && /^https?:$/.test(env.location?.protocol) &&
    /^[a-z0-9][a-z0-9-]{0,80}$/.test(book.id);
  const known = book => !supported(book) || snapshots.get(book.id)?.data.count===book.pages;
  function prepare(book) {
    if (!supported(book)) return;
    const id = book.id;
    if (pending.has(id)) return pending.get(id);
    if (expires.get(id)>Date.now()) return;
    expires.set(id,Date.now()+60000);
    const job = load(book).catch(()=>{}).finally(()=>pending.delete(id));
    pending.set(id,job);
    return job;
  }
  return {prepare,known,get:id=>snapshots.get(id)?.data,invalidate:()=>expires.clear()};
}

export { editorialLayout, createEditorialStore };
