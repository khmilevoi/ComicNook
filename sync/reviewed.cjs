const {createHash} = require('node:crypto');
const {constants,lstatSync,readFileSync} = require('node:fs');
const files = require('node:fs/promises');
const {join} = require('node:path');
const {idOK} = require('./client.js');

const digest = value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const stamp = st=>[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join(':');
const maxManifest = 2*1024*1024;

function frame(values) {
  if (!Array.isArray(values) || !values.every(v=>Number.isInteger(v) && v>=0 && v<=10000)) return false;
  const [l,t,r,b] = values;
  if (!(l<r && t<b)) return false;
  if (values.length===4) return true;
  if (values.length<10 || values.length>132 || values.length%2) return false;
  let area = 0;
  for (let i=4;i<values.length;i+=2) {
    const x = values[i], y = values[i+1];
    if (x<l || x>r || y<t || y>b) return false;
    const j = i+2===values.length ? 4 : i+2;
    area += x*values[j+1]-y*values[j];
  }
  return area!==0;
}

function rectangle({x,y,w,h}) {
  return [x,y,x+w,y+h].map(v=>Math.round(v*10000));
}

function layout(frames,dialogues,options={}) {
  // Пустой список закрепляет обзор страницы без остановок. Нет поля — нет разметки.
  if (!Array.isArray(frames) || (!frames.length && dialogues.length) || frames.length>128 || !frames.every(frame)) return;
  if (!options || typeof options!=='object' || Array.isArray(options) ||
      !Object.entries(options).every(([key,value])=>['cover','ordered','editorial'].includes(key) && typeof value==='boolean')) return;
  const text = [];
  for (const box of dialogues) {
    const area = rectangle(box);
    if (!frame(area)) return;
    if (box.bubble) {
      const bubble = rectangle(box.bubble);
      if (!frame(bubble)) return;
      area.push(...bubble);
    }
    text.push(area);
  }
  return {frames,text,options};
}

function panel([l,t,r,b,...vertices]) {
  const result = {x:l/10000,y:t/10000,w:(r-l)/10000,h:(b-t)/10000};
  if (vertices.length) {
    result.polygon = [];
    for (let i=0;i<vertices.length;i+=2) result.polygon.push([vertices[i]/10000,vertices[i+1]/10000]);
  }
  return result;
}

function regular(path,limit) {
  const st = lstatSync(path,{bigint:true});
  if (!st.isFile() || !st.size || st.size>limit) throw Error('invalid');
  return stamp(st);
}

async function jpeg(path,version,expected) {
  const file = await files.open(path,constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (stamp(await file.stat({bigint:true}))!==version) throw Error('changed');
    const bytes = await file.readFile();
    if (bytes[0]===255 && bytes[1]===216 && createHash('sha256').update(bytes).digest('hex')===expected) {
      return bytes;
    }
  } finally { await file.close(); }
}

// Редакторские страницы изолированы по изданию. Публикация заменяет manifest.json
// только после загрузки файлов. Старый кэш перевода остаётся нетронутым.
module.exports = function reviewed(root,cache,geometry) {
  const directory = join(cache,'reviewed');
  const books = new Map();
  function edition(id,strict=false) {
    if (!idOK(id)) return;
    try {
      const base = join(directory,id);
      if (!lstatSync(directory,{throwIfNoEntry:false})?.isDirectory() ||
          !lstatSync(base,{throwIfNoEntry:false})?.isDirectory()) return;
      const manifest = join(base,'manifest.json');
      const version = regular(manifest,maxManifest);
      if (books.get(id)?.version===version) return books.get(id);
      const data = JSON.parse(readFileSync(manifest,'utf8'));
      if (data.id!==id || !data.pages || typeof data.pages!=='object' || Array.isArray(data.pages)) throw Error('invalid');
      const pages = new Map();
      for (const [key,item] of Object.entries(data.pages)) {
        const n = Number(key);
        if (!Number.isSafeInteger(n) || n<1 || n>10000 || key!==String(n) || !digest(item?.source)) continue;
        try {
          const dialogues = geometry(item.dialogues===undefined ? [] : item.dialogues);
          const drawing = layout(item.frames,dialogues,item.options);
          const revision = digest(item.revision) ? item.revision : undefined;
          if (drawing || revision) pages.set(n,{source:item.source,revision,dialogues,drawing});
        } catch { /* Повреждённая запись не скрывает остальные страницы. */ }
      }
      const result = {base,manifest,version,pages};
      books.set(id,result);
      if (books.size>32) books.delete(books.keys().next().value);
      return result;
    } catch (error) {
      if (strict && error.code!=='ENOENT') throw error;
    }
  }

  // Разметка зависит только от исходника. Издание без перевода не создаёт
  // запись ready и не требует открытия или проверки переведённого JPEG.
  async function check(id,book,n,sendImage,layoutOnly=false) {
    const row = book?.pages.get(n);
    if (!(layoutOnly ? row?.drawing : row?.revision)) return;
    const {source,revision,dialogues,drawing} = row;
    const original = join(root,id,n+'.jpg');
    try {
      if (!lstatSync(join(root,id)).isDirectory()) throw Error('invalid');
      const before = regular(original,32*1024*1024);
      if (row.before!==before) {
        row.before = before;
        row.validSource = jpeg(original,before,source).then(Boolean).catch(error=>{
          // Ошибку чтения не кешируем. Неудачный запрос можно повторить с тем же файлом.
          if (row.before===before) row.before = undefined;
          throw error;
        });
      }
      if (!await row.validSource) return;
      if (regular(original,32*1024*1024)!==before) throw Error('changed');
      if (layoutOnly) return {source,dialogues,...drawing};
      const output = join(book.base,revision+'.jpg');
      const after = regular(output,25*1024*1024);
      // Одновременные запросы разделяют проверку, без хранения JPEG в памяти.
      let image;
      if (row.after!==after) {
        row.after = after;
        row.valid = (async()=>{
          const bytes = await jpeg(output,after,revision);
          if (sendImage) image = bytes;
          return !!bytes;
        })().catch(error=>{
          if (row.after===after) row.after = undefined;
          throw error;
        });
      }
      if (!await row.valid) return;
      if (sendImage && !(image ??= await jpeg(output,after,revision))) return;
      if (regular(original,32*1024*1024)!==before || regular(output,25*1024*1024)!==after) return;
      return {source,revision,dialogues,image};
    } catch (error) {
      // Неполный снимок затёр бы в браузере последнюю исправную разметку.
      if (layoutOnly) throw error;
    }
  }

  async function list(id,limit,numbers) {
    const book = edition(id), found = new Map();
    if (book) {
      // Не резервируем память под всю книгу и не блокируем работу других запросов.
      for (const n of numbers || book.pages.keys()) {
        if (n>limit) continue;
        const row = await check(id,book,n,false);
        if (row) found.set(n,row);
      }
    }
    return found;
  }
  async function layouts(id,count) {
    const book = edition(id,true);
    const pages = {};
    if (book) {
      for (const n of book.pages.keys()) {
        if (n>count) continue;
        const row = await check(id,book,n,false,true);
        if (!row) continue;
        pages[n] = [row.source,row.frames,row.text];
        if (Object.keys(row.options).length) pages[n].push(row.options);
      }
      if (regular(book.manifest,maxManifest)!==book.version) throw Error('changed');
    }
    const body = JSON.stringify({version:1,id,count,pages});
    if (Buffer.byteLength(body)>maxManifest) throw Error('invalid');
    return body;
  }

  async function pageLayout(id,n) {
    const row = await check(id,edition(id),n,false,true);
    if (row) return {sha256:row.source,panels:row.frames.map(panel),dialogues:row.dialogues,
      ordered:row.options.ordered!==false};
  }
  return {list,layouts,pageLayout,page:(id,n,image=false)=>check(id,edition(id),n,image)};
};
