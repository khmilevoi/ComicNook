const {createHash} = require('node:crypto');
const {constants,lstatSync,readFileSync} = require('node:fs');
const {open} = require('node:fs/promises');
const {join} = require('node:path');
const {idOK} = require('./client.js');

const digest = value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const stamp = st=>[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join(':');

function regular(path,limit) {
  const st = lstatSync(path,{bigint:true});
  if (!st.isFile() || !st.size || st.size>limit) throw Error('invalid');
  return stamp(st);
}

async function jpeg(path,version,expected) {
  const file = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (stamp(await file.stat({bigint:true}))!==version) return;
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
  function edition(id) {
    if (!idOK(id)) return;
    try {
      const base = join(directory,id);
      if (!lstatSync(directory,{throwIfNoEntry:false})?.isDirectory() ||
          !lstatSync(base,{throwIfNoEntry:false})?.isDirectory()) return;
      const manifest = join(base,'manifest.json');
      const version = regular(manifest,2*1024*1024);
      if (books.get(id)?.version===version) return books.get(id);
      const data = JSON.parse(readFileSync(manifest,'utf8'));
      if (data.id!==id || !data.pages || typeof data.pages!=='object' || Array.isArray(data.pages)) return;
      const pages = new Map();
      for (const [key,item] of Object.entries(data.pages)) {
        const n = Number(key);
        if (!Number.isSafeInteger(n) || n<1 || key!==String(n) || !digest(item?.source) ||
            !digest(item.revision)) continue;
        try {
          pages.set(n,{source:item.source,revision:item.revision,dialogues:geometry(item.dialogues)});
        } catch { /* Повреждённая запись не скрывает остальные страницы. */ }
      }
      const result = {base,version,pages};
      books.set(id,result);
      if (books.size>32) books.delete(books.keys().next().value);
      return result;
    } catch { return; }
  }

  async function check(id,book,n,sendImage) {
    const row = book?.pages.get(n);
    if (!row) return;
    const {source,revision,dialogues} = row;
    const original = join(root,id,n+'.jpg'), output = join(book.base,revision+'.jpg');
    try {
      if (!lstatSync(join(root,id)).isDirectory()) return;
      const before = regular(original,32*1024*1024), after = regular(output,25*1024*1024);
      // Проверка обеих сумм выполняется один раз для пары версий. Одновременные
      // запросы разделяют проверку, в памяти остаётся только результат без JPEG.
      let image;
      if (row.before!==before || row.after!==after) {
        row.before = before;
        row.after = after;
        row.valid = (async()=>{
          if (!await jpeg(original,before,source)) return false;
          const bytes = await jpeg(output,after,revision);
          if (sendImage) image = bytes;
          return !!bytes;
        })();
      }
      if (!await row.valid) return;
      if (sendImage && !(image ??= await jpeg(output,after,revision))) return;
      if (regular(original,32*1024*1024)!==before || regular(output,25*1024*1024)!==after) return;
      return {source,revision,dialogues,image};
    } catch { return; }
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
  return {list,page:(id,n,image=false)=>check(id,edition(id),n,image)};
};
