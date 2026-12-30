const {scriptSource} = require('../../tools/script-source.cjs');
const {readerView} = require('../helpers/reader-view.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');
const {validatePanels} = require('../../src/offline/offline.js').create({supported:false});
const zoomModules = ['../translation/reading-order','reader/zoom'];
const reader = ['translation/reviewed-layout','translation/editorial','translation/jev','analysis/bubbles',...zoomModules,'reader/reader'].map(scriptSource).join('\n');

async function openReader(detect, mode = 'panels', movement, dialogues, dialogueMotion, service, arc, options = {}) {
  const focus = {};
  function element() {
    const classes = new Set();
    return {
      style:{},dataset:{},attributes:{},clientWidth:320,clientHeight:640,
      setAttribute(name,value){
        if (name.startsWith('data-')) this.dataset[name.slice(5)] = String(value);
        else this.attributes[name] = String(value);
      },
      removeAttribute(name){
        if (name.startsWith('data-')) delete this.dataset[name.slice(5)];
        else delete this.attributes[name];
      },
      classList:{
        get value(){ return [...classes].join(' '); },
        set value(value){
          classes.clear();
          for (const cls of value.split(/\s+/).filter(Boolean)) classes.add(cls);
        },
        add:c => classes.add(c), remove:c => classes.delete(c), contains:c => classes.has(c),
        toggle:(c,on) => on ? classes.add(c) : classes.delete(c)
      },
      focus(options){ focus.active = this; focus.options = options; },
      select(){ focus.selected = this; },
      showModal(){ this.open = true; },
      close(){ this.open = false; this.onclose(); },
      addEventListener(name,fn){
        this['on'+name] = fn;
        if (name !== 'close') this[name] = fn;
      }
    };
  }
  const {$,Node,mountReader,mountReaderSettings} = readerView(element);
  const pending = new Map(), timers = new Map(), preference = {matches:false};
  let id = 0, now = 1;
  const window = {...element(),PanelAnalysis:service,PanelDetector:{detect},matchMedia:()=>preference,
    PanelTranslations:options.translator,location:options.location,
    fetch:options.fetch,PanelOffline:{validatePanels,has:()=>false,...options.store},
    getComputedStyle:()=>({backgroundColor:'#090909'}),
    setTimeout(fn){ timers.set(++id,fn); return id; },
    clearTimeout(key){ timers.delete(key); },
    requestAnimationFrame(fn){ pending.set(++id,fn); return id; },
    cancelAnimationFrame(key){ pending.delete(key); }
  };
  if (options.edition) {
    window.location={protocol:'https:'};
    window.navigator={onLine:!options.offline};
    window.fetch=(path,...args)=>path.endsWith('/layout') ?
      Response.json(options.edition) : options.fetch?.(path,...args);
    if (options.offline) window.caches={open:()=>({match:()=>Response.json(options.edition)})};
  }
  function advance(ms) {
    now += ms;
    const callbacks = [...pending.values()];
    pending.clear();
    callbacks.forEach(fn => fn(now));
  }
  const localStorage = {
    'panel.dialogueMotion':dialogueMotion,
    'panel.readingMode':mode,'panel.readingMotion':movement,'panel.smartDialogues':dialogues,
    getItem(key){return this[key];},setItem(key,value){this[key] = value;}
  };
  const chaptersByBook = new Map(), history = {}, copies = new Map();
  const localBooks = [options.book ?? {id:'book',page:1,pages:2}];
  const location = {hash:'#read/'+localBooks[0].id+(arc ? '/1' : '')};
  if (arc) {
    history.state = {panelArc:arc.key};
    history.replaceState = (state,title,hash) => { location.hash = hash; };
    window.PanelArcs = {queues:()=>[arc],record(){}};
    window.smartIsRead = issue => issue.read;
    for (const [i,range] of (arc.ranges || [{id:'book',page:1,last:2}]).entries()) {
      const {id,page,last} = range, issue = arc.books[i];
      if (!chaptersByBook.has(id)) chaptersByBook.set(id,[]);
      if (!localBooks.some(book => book.id === id)) localBooks.push({id,page:1,pages:last});
      const source = {book:localBooks.find(book => book.id === id),page,last};
      chaptersByBook.get(id).push({issue,source});
      copies.set(issue.id,source);
    }
  }
  runInNewContext(reader,{
    mountReader,mountReaderSettings,
    AbortController,AbortSignal,TextDecoder,URL,setTimeout:window.setTimeout,clearTimeout:window.clearTimeout,
    closeOnBackdrop() {},
    $,window,localStorage,location,history,navigator:{onLine:!options.offline,connection:{saveData:true}},
    document:{body:element(),querySelector:()=>null,createElement:()=>({
      ...element(),remove(){this.removed=true;},
      getContext:()=>({fillRect(){},scale(){},translate(){},rect(){},clip(){},drawImage(){},getImageData:(x,y,width,height)=>({width,height,data:options.preview})})
    })},
    Image:class extends Node {
      constructor(){super('img');this.naturalWidth=1000;this.naturalHeight=1500;}
      async decode(){return options.decode?.(this);}
      get translation(){return this.nextSibling?.className === 'translatedPage' ? this.nextSibling : undefined;}
    },
    localBooks,chaptersByBook,issueOnlyIds:new Set(options.singles),
    bestCopy:id=>copies.get(id),shelfRecord:issue=>({...issue}),
    rememberIssue(issue){ arc.books.find(book => book.id === issue.id).read = issue.read; },
    render(){}, persist(){}, performance:{now:()=>now}
  });
  await new Promise(resolve => setImmediate(resolve));
  if (!options.deferLoad) await $('#pageImage').onload();
  return {$,window,localStorage,advance,pending,preference,localBooks,timers,focus};
}

const pair = () => [{x:0,y:0,w:.5,h:.5},{x:.5,y:0,w:.5,h:.5}];

test('предпросмотр ползунка не заменяет страницу, отпускание загружает выбранный оригинал',async () => {
  const {$,localBooks} = await openReader(pair,'page');
  const image = $('#pageImage'), seek = $('#seek');
  seek.valueAsNumber = 2;
  seek.oninput({currentTarget:seek});
  assert.equal($('#folio span').textContent,'2 / 2');
  assert.equal($('#pageImage'),image);
  assert.equal(image.src,'library/book/1.jpg');
  seek.onchange({currentTarget:seek});
  const next = $('#pageImage');
  assert.notEqual(next,image);
  assert.equal(next.src,'library/book/2.jpg');
  assert.equal(next.draggable,false);
  assert.equal(localBooks[0].page,1);
  await next.onload();
  assert.equal($('#pageImage'),next);
  assert.equal(localBooks[0].page,2);
});

test('форма выделяет номер и возвращает фокус на страницу при переходе',async () => {
  const {$,focus} = await openReader(pair,'page');
  const form = $('#jumpForm'), input = $('#jump');
  assert.equal(form.hidden,true);
  $('#folio').onclick();
  assert.equal(form.hidden,false);
  assert.equal(focus.active,input);
  assert.equal(focus.selected,input);
  $('#cancelJump').onclick();
  assert.equal(form.hidden,true);
  $('#folio').onclick();
  input.valueAsNumber = 2;
  form.elements = {namedItem:name => name === 'jump' ? input : null};
  let prevented = false;
  form.onsubmit({currentTarget:form,preventDefault(){ prevented = true; }});
  assert.equal(prevented,true);
  assert.equal(form.hidden,true);
  assert.equal(focus.active,$('#paper'));
  assert.equal(focus.options.preventScroll,true);
  assert.equal($('#pageImage').src,'library/book/2.jpg');
});

test('настройки закрывают ввод номера, сохраняют выбор и возвращают фокус на кнопку',async () => {
  const {$,focus,localStorage} = await openReader(pair,'page');
  const button = $('#openReaderSettings'), dialog = $('#readerSettings'), mode = $('#readingMode');
  $('#folio').onclick();
  button.onclick();
  assert.equal($('#jumpForm').hidden,true);
  assert.equal(dialog.open,true);
  assert.equal(String(button['aria-expanded']),'true');
  mode.value = 'width';
  mode.onchange();
  assert.equal(localStorage['panel.readingMode'],'width');
  dialog.close();
  assert.equal(String(button['aria-expanded']),'false');
  assert.equal(focus.active,button);
  assert.equal(focus.options.preventScroll,true);
  button.onclick();
  assert.equal($('#readingMode'),mode);
  assert.equal(mode.value,'width');
});

test('касания за границами стрелок и перевода отменяются без захвата левой границы',async () => {
  const {$} = await openReader(pair,'panels');
  for (const id of ['#nextPage','#nextSheet','#translatePage']) {
    const button = $(id);
    button.getBoundingClientRect = () => ({left:10,right:50});
    for (const x of [9,10,49,50]) {
      let prevented = false;
      button.ontouchstart({currentTarget:button,changedTouches:[{clientX:x}],preventDefault(){ prevented = true; }});
      assert.equal(prevented,x === 9 || x === 50,id + ' x=' + x);
    }
  }
});

test('only weak local guesses on a single-panel opening with a large title lose auto zoom',async () => {
  const preview = new Uint8Array(320*480*4);
  const guesses = [{x:.1,y:.35,w:.11,h:.04},{x:.7,y:.8,w:.1,h:.03}];
  async function next(dialogues = guesses,page = 1,panels = [{x:0,y:0,w:1,h:1}]) {
    const service = {detect:async () => ({panels,dialogues})};
    const {$} = await openReader(pair,'panels','instant',undefined,undefined,service,null,{
      preview,book:{id:'unlisted',pages:3,page}
    });
    await new Promise(resolve => setImmediate(resolve));
    return $('#nextPage')['aria-label'];
  }
  assert.equal(await next(),'Следующий кадр');
  for (let x=40;x<=250;x+=30) {
    for (let y=45;y<105;y++) preview.fill(255,4*(320*y+x),4*(320*y+x+9));
  }
  assert.equal(await next(),'Вперёд на страницу');
  preview.fill(255,4*(320*45+40),4*(320*45+259));
  assert.equal(await next(),'Вперёд на страницу');
  assert.equal(await next(guesses,2),'Следующий кадр');
  assert.equal(await next(guesses,1,pair()),'Первый кадр');
  for (const extra of [{supplemental:true},{bubble:guesses[0]},{w:.25}]) {
    assert.equal(await next([{...guesses[0],...extra},guesses[1]]),'Следующий кадр');
  }
});

test('при переходе между томами читалка передаёт ключ арки и текущий выпуск',async()=>{
  const arc = {key:'local:story',mode:'smart',books:[{id:'one'},{id:'two'}],
    ranges:[{id:'book',page:1,last:1},{id:'other',page:1,last:2}]};
  const calls = [];
  const translator = {async check(){},watch(id,n,source,loaded,reviewed,context){
    if (loaded) calls.push([id,n,source.last,context.key,context.issueId]);
  }};
  const {$} = await openReader(pair,'page','instant',undefined,undefined,undefined,arc,{translator});
  $('#nextPage').onclick();
  await $('#pageImage').onload();
  assert.deepEqual(calls,[['book',1,1,arc.key,'one'],['other',1,2,arc.key,'two']]);
});

test('arc count updates only after the last page loads',async () => {
  const arc = {key:'local:story',books:[{id:'one'},{id:'two',read:true}]};
  const {$} = await openReader(pair,'page','instant',undefined,undefined,undefined,arc);
  assert.equal($('small').textContent,'Стр. 1 из 2 · Арка 1 из 2');
  $('#nextPage').onclick();
  assert.equal($('small').textContent,'Стр. 2 из 2 · Арка 1 из 2');
  $('#pageImage').onload();
  assert.equal($('small').textContent,'Стр. 2 из 2 · Арка 2 из 2');
});

test('a single issue keeps arc navigation and progress without a volume contents button',async () => {
  const id = 'single-012';
  const arc = {key:'local:sample',books:[
    {id:'one',localIssue:true},{id:'local-'+id+'-1',localIssue:true,title:'Тест №12'}
  ],ranges:[{id:'book',page:1,last:1},{id,page:1,last:2}]};
  const {$,localBooks} = await openReader(pair,'page','instant',undefined,undefined,undefined,arc,{singles:[id]});
  localBooks[1].title = 'Тест №12';
  $('#nextPage').onclick();
  $('#pageImage').onload();
  assert.equal($('#pageImage').src,'library/'+id+'/1.jpg');
  assert.equal($('#readerChapters').hidden,true);
  assert.equal($('#readerTitle').hidden,false);
  assert.equal($('#readerTitle').textContent,'Тест №12 · Арка 1 из 2');
  $('#nextPage').onclick();
  $('#pageImage').onload();
  assert.equal($('#readerTitle').textContent,'Тест №12 · Арка 2 из 2');
  assert.equal(localBooks[1].read,true);
  $('#prevPage').onclick();
  $('#pageImage').onload();
  $('#prevPage').onclick();
  $('#pageImage').onload();
  assert.equal($('#readerChapters').hidden,false);
});

const issueCover = {id:'one',title:'Тест #1',cover:'https://example.invalid/issue.jpg'};

test('a cover has no progress or guided steps, then a swipe opens and records page one',async () => {
  const arc = {key:'story',books:[{...issueCover}]};
  const service = deferredAnalysis();
  const {$,window,localBooks,timers} = await openReader(null,'panels','instant','true',undefined,service,arc);
  const cover = $('#pageImage');
  assert.equal(cover.src,issueCover.cover);
  assert.equal(cover.referrerPolicy,'no-referrer');
  assert.equal($('#folio span').textContent,'Обложка');
  assert.equal($('#translatePage').disabled,true);
  assert.equal($('#nextPage')['aria-label'],'Первая страница выпуска');
  assert.equal(localBooks[0].opened,undefined);
  assert.equal(arc.books[0].read,undefined);
  assert.equal(timers.size,0);
  window.resize();
  assert.equal(service.jobs.length,0);
  swipe($('#paper'),200,40);
  assert.equal($('#pageImage').src,'library/book/1.jpg');
  assert.equal(localBooks[0].opened,undefined);
  $('#pageImage').onload();
  assert.equal($('#folio span').textContent,'1 / 2');
  assert.equal($('#translatePage').disabled,false);
  assert.ok(localBooks[0].opened);
  assert.equal(service.jobs.length,1);
  service.jobs[0].resolve({panels:pair(),dialogues:[]});
  await flush();
  window['panel:read-arc']({detail:{key:arc.key,href:'#read/book/1'}});
  assert.equal($('#pageImage').src,'library/book/1.jpg');
});

test('reverse swipes visit the first story page and then stop at its cover',async () => {
  const arc = {key:'story',books:[{...issueCover}]};
  const {$,localBooks} = await openReader(pair,'page','instant','false',undefined,undefined,arc);
  const move = (from,to) => { swipe($('#paper'),from,to); $('#pageImage').onload(); };
  move(220,40);
  move(220,40);
  assert.equal($('#pageImage').src,'library/book/2.jpg');
  move(40,220);
  assert.equal($('#pageImage').src,'library/book/1.jpg');
  const progress = {...localBooks[0]};
  for (const id of ['#prevPage','#prevSheet']) {
    assert.equal($(id).disabled,false);
    assert.equal($(id)['aria-label'],'Обложка выпуска');
  }
  move(40,220);
  assert.equal($('#pageImage').src,issueCover.cover);
  assert.equal($('#prevPage').disabled,true);
  assert.equal($('#prevSheet').disabled,true);
  assert.equal($('#translatePage').disabled,true);
  assert.deepEqual(localBooks[0],progress);
  swipe($('#paper'),40,220);
  assert.equal($('#pageImage').src,issueCover.cover);
  move(220,40);
  assert.equal($('#pageImage').src,'library/book/1.jpg');
});

test('a local chapter fits the first original without a duplicate thumbnail in width mode',async () => {
  const arc = {key:'story',books:[{...issueCover,localIssue:true}]};
  const {$} = await openReader(pair,'width','instant','false',undefined,undefined,arc);
  assert.equal($('#pageImage').src,'library/book/1.jpg');
  assert.equal($('#paper').classList.contains('wide'),false);
  assert.equal($('#prevSheet').disabled,true);
  $('#nextPage').onclick();
  $('#pageImage').onload();
  assert.equal($('#pageImage').src,'library/book/2.jpg');
  assert.equal($('#paper').classList.contains('wide'),true);
});

// Синтетические ответы /layout. Не зависят от состава локальной библиотеки.
const {editorialLayout,readingSteps,panelAt} = runInNewContext(
  ['translation/reviewed-layout','translation/editorial',...zoomModules].map(scriptSource).join('\n')+
  '\n;({editorialLayout,readingSteps,panelAt})'
);
function sample(id,count,make) {
  const pages = {};
  for (let n=1;n<=count;n++) {
    const row = make(n);
    if (row) pages[n] = [n.toString(16).padStart(64,'0'),...row];
  }
  const edition = {id,version:1,count,pages};
  return {
    edition, book:{id,pages:count,local:true,page:1},
    layout:(book,page,hash)=>editorialLayout(book,page,hash,edition)
  };
}
function grid(count,columns=2) {
  const w=Math.floor(9600/columns), h=Math.floor(8800/Math.ceil(count/columns));
  return Array.from({length:count},(_,i)=>{
    const x=200+i%columns*w, y=600+Math.floor(i/columns)*h;
    return [x,y,x+w-40,y+h-40];
  });
}
function speech([x,y],offset=0) {
  return [x+200,y+100+offset,x+700,y+270+offset];
}

test('ручной порядок и редакционный перевод применяются независимо', () => {
  const { book, layout } = sample('sequence', 2, n => [
    [[0, 0, 10000, 10000]],
    [[7000, 1000, 8400, 1700], [1000, 1100, 2600, 1800]],
    { ordered: n === 1, editorial: n === 2, cover: false },
  ]);
  const order = page => {
    const steps = readingSteps({
      ...layout(book, page), width: 390, height: 844, pageWidth: 1000, pageHeight: 1000,
    });
    return Array.from(steps.filter(step => step.speech), step => step.text.x);
  };
  assert.deepEqual(order(1), [0.7, 0.1]);
  assert.deepEqual(order(2), [0.1, 0.7]);
});

let bubbles=0;
const album=sample('album',127,n=>{
  const frames=grid(n===15 ? 6 : n<=75 ? 5 : 4);
  if (n<=11) {
    const [l,t,r,b]=frames[0];
    frames[0].push(l,t,r,t,r-30,b,l,b);
  }
  const count=n===125 ? 3 : n<=62 && n!==15 ? 7 : 6;
  const text=Array.from({length:count},(_,i)=>{
    if (n===125) return [[500,50,1000,220],[5200,110,5900,290],[7200,9650,7800,9800]][i];
    const box=speech(frames[Math.floor(i*frames.length/count)],i%2*900);
    const [l,t,r,b]=box;
    if (++bubbles<=453) box.push(l-80,t-80,r+80,b+80);
    return box;
  });
  return [frames,text];
});
const albumBook={...album.book,page:15};

const collection=sample('collection',50,n=>{
  const frames=grid(n===1 || n===38 ? 0 : n===29 || n===30 ? 23 : n===50 ? 2 : 8);
  const text=n>=38 || n===34 ? [] : frames.flatMap((f,i)=>i===6 ? [] : [speech(f)]);
  return [frames,text,{editorial:false}];
});

const partial=sample('partial',365,n=>{
  const options={cover:false,editorial:false};
  if (n===7) {
    const frames=grid(9,3);
    const text=[2,0,4,2,2,3,3,0,4].flatMap((count,i)=>
      Array.from({length:count},(_,j)=>{
        const [x,y]=frames[i];
        return i===2 && j===3 ? speech([x+2100,y]) : speech([x,y],j*650);
      })
    );
    return [frames,text,options];
  }
  if (n<=5 || (n%16===0 && n!==160) || n===365) return [[],[],options];
});

const gallery=sample('gallery',198,n=>{
  const options={ordered:false,editorial:false,cover:false};
  if (n<=4 || n===132) return [[],[],options];
  if (n===5) return [[
    [900,400,7000,1600],[900,1700,7000,2900],[900,3000,3300,9630],
    [3400,3000,7000,5500],[7200,400,9450,5500],[3400,5700,9450,7000],
    [3400,7100,9450,8300],[3400,8400,9450,9630]
  ],[],options];
  if (n===84) return [[[0,0,10000,10000]],[[5000,3500,5600,3650]],options];
  const frames=grid(n===102 ? 9 : n===119 ? 5 : 6);
  return [frames,[101,102].includes(n) ? [] : frames.map(f=>speech(f)),options];
});


test('редакционная разметка привязана к изданию и проверенной физической странице',() => {
  const hash = album.edition.pages[15][0];
  assert.equal(album.layout({...albumBook,id:'other'},15,hash),undefined);
  assert.equal(album.layout({...albumBook,pages:126},15,hash),undefined);
  for (const n of [0,1.5,128]) assert.equal(album.layout(albumBook,n),undefined);
  assert.equal(album.layout(albumBook,15,'a'.repeat(64)),undefined);
  assert.equal(album.layout(albumBook,15,hash).panels.length,6);
  const counts = {panels:0,text:0,bubbles:0,polygons:0};
  for (let n=1;n<=127;n++) {
    const layout = album.layout(albumBook,n);
    assert.equal(layout.editorial,albumBook.id);
    assert.equal(layout.cover,n===1);
    const {panels,dialogues} = layout;
    counts.panels += panels.length;
    counts.polygons += panels.filter(p=>p.polygon).length;
    counts.text += dialogues.length;
    counts.bubbles += dialogues.filter(b=>b.bubble).length;
    dialogues.forEach((b,i)=>assert.equal(b.readingIndex,i));
    for (const {x,y,w,h} of [...panels,...dialogues,...dialogues.flatMap(b=>b.bubble || [])]) {
      assert.ok(x>=0 && y>=0 && w>0 && h>0 && x+w<=1.000001 && y+h<=1.000001,'page '+n);
    }
  }
  assert.deepEqual(counts,{panels:584,text:820,bubbles:453,polygons:11});
});

test('редакционный маршрут сохраняет порядок и подписи за границами кадров',() => {
  const layoutOf = album.layout;
  for (let n=1;n<=127;n++) {
    const layout = layoutOf(albumBook,n);
    for (const box of layout.dialogues) box.letterHeight=.0001;
    for (const [width,height] of [[360,760],[1280,720]]) {
      const steps = readingSteps({...layout,width,height,pageWidth:1000,pageHeight:1550});
      const views = steps.filter(s=>s.text);
      const order = Array.from(views,s=>s.text.readingIndex);
      assert.deepEqual(order,[...new Set(order)].sort((a,b)=>a-b),'page '+n);
      if (n===15) assert.deepEqual(order,[0,1,2,3,4,5]);
      if (n===125) assert.deepEqual(order,[0,1,2]);
      const frames = steps.filter(s=>!s.text && !s.overview && !s.end);
      assert.equal(frames.length,layout.panels.length);
      for (const b of layout.dialogues) {
        assert.ok(steps.some(s=>!s.overview && s.x<=b.x+1e-8 && s.y<=b.y+1e-8 &&
          s.x+s.w>=b.x+b.w-1e-8 && s.y+s.h>=b.y+b.h-1e-8),'page '+n+' caption '+b.readingIndex);
      }
    }
  }
});

test('редакционная страница обходится без Jev, OCR и платной очереди, даже после отключения сети',async () => {
  const service = deferredAnalysis(), calls = [];
  let ready = false;
  const translator = {
    watch(id){if (id) calls.push('watch');},
    async check(){return ready ? 'ready' : 'pending';},
    async queue(){calls.push('queue');},
    async image(){return {blob:new Blob(['translated'])};}
  };
  const {$,window} = await openReader(null,'panels','instant','true',undefined,service,null,{
    book:{...albumBook},edition:album.edition,translator,store:{translated:()=>false},fetch:url=>calls.push(url)
  });
  await flush();
  assert.equal($('#refinePage').hidden,true);
  $('#translatePage').onclick();
  await flush();
  assert.equal($('#translatePage').dataset.state,'');
  window.PanelDownloads = {offline:true};
  window['panel:reader-translation']();
  await flush();
  window.PanelDownloads.offline = false;
  ready = true;
  window['panel:reader-translation']();
  await flush();
  assert.equal($('#translatePage').dataset.state,'ready');
  $('#translatePage').onclick();
  assert.equal($('#pageImage').translation.hidden,false);
  assert.equal(service.jobs.length,0);
  assert.deepEqual(calls,[]);
  const cached = await openReader(null,'panels','instant','true',undefined,service,null,{
    book:{...albumBook},edition:album.edition,offline:true,translator:{watch(){},path:()=>'/cached.jpg'},
    store:{translated:()=>true,translationDialogues:()=>[]}
  });
  await flush();
  assert.equal(cached.$('#pageImage').translation.src,'/cached.jpg');
});

test('замена видимого перевода дожидается декодирования и не возвращает устаревший слой',async () => {
  const copies = [];
  const {$,window} = await openReader(null,'page',undefined,undefined,undefined,null,null,{
    book:{id:'book',title:'Том',page:1,pages:2},
    translator:{watch(){},async check(){return 'ready';},async image(){return {blob:new Blob(['ru'])};}},
    store:{translated:()=>false},
    decode(image){
      const {promise,resolve} = Promise.withResolvers();
      copies.push({image,resolve});
      return promise;
    }
  });
  await flush();
  const original = $('#pageImage');
  const translation = () => $('#paper').querySelector('.translatedPage');
  assert.equal(translation(),null);
  copies[0].resolve();
  await flush();
  assert.equal(translation(),copies[0].image);
  assert.equal(translation().hidden,true);
  $('#translatePage').onclick();
  const repair = text => window['panel:translation-saved']({
    detail:{id:'book',page:1,repair:new Blob([text])}
  });
  repair('first');
  repair('second');
  assert.equal(translation(),copies[0].image);
  assert.equal(translation().hidden,false);
  copies[2].resolve();
  await flush();
  assert.equal(translation(),copies[2].image);
  assert.equal(translation().alt,'Том · Страница 1 · Перевод');
  assert.equal(translation().hidden,false);
  assert.equal(original.style.visibility,'hidden');
  copies[1].resolve();
  await flush();
  assert.equal(translation(),copies[2].image);
  assert.equal($('#pageImage'),original);
  $('#nextPage').onclick();
  assert.equal(translation(),null);
  assert.notEqual($('#pageImage'),original);
});

const manualEdition = {version:1,id:'sample',count:3,pages:{
  2:['b'.repeat(64),[[0,0,5000,10000],[5000,0,10000,10000]],[]]
}};
test('новая редакционная разметка гасит автоматику, перевод без готового JPEG доступен по кнопке',async () => {
  const service = deferredAnalysis(), calls = [];
  const translator = {
    watch(id,n,source,loaded){if (loaded) calls.push('watch');},
    async check(){}, async queue(){calls.push('queue');return {blob:new Blob(['translated'])};}
  };
  const {$} = await openReader(null,'panels','instant','true',undefined,service,null,{
    book:{id:'sample',page:2,pages:3,local:true},location:{protocol:'https:'},
    translator,store:{translated:()=>false},
    fetch:path=>{calls.push(path);return Response.json(manualEdition);}
  });
  await flush();
  assert.equal($('#refinePage').hidden,true);
  assert.equal($('#nextPage')['aria-label'],'Первый кадр');
  assert.deepEqual(calls,['/api/translation/sample/layout']);
  assert.equal(service.jobs.length,0);
  $('#translatePage').onclick();
  await flush();
  assert.deepEqual(calls,['/api/translation/sample/layout','queue']);
  assert.equal($('#pageImage').translation.hidden,false);
});

test('сбой карты на первом открытии оставляет доступными локальные кадры и явный перевод',async()=>{
  const calls=[];
  const {$}=await openReader(pair,'panels','instant','true',undefined,null,null,{
    location:{protocol:'https:'},book:{id:'sample',page:2,pages:3,local:true},
    store:{translated:()=>false},
    translator:{
      watch(id,n,source,loaded){if (loaded) calls.push('watch');},async check(){},
      async queue(){calls.push('queue');return {blob:new Blob(['translated'])};}
    },
    fetch:path=>{calls.push(path);return new Response(null,{status:503});}
  });
  await flush();
  assert.equal($('#nextPage')['aria-label'],'Первый кадр');
  assert.deepEqual(calls,['/api/translation/sample/layout']);
  $('#translatePage').onclick();
  await flush();
  assert.deepEqual(calls,['/api/translation/sample/layout','queue']);
  assert.equal($('#pageImage').translation.hidden,false);
});

test('постраничный режим сразу показывает оригинал, а перевод ждёт карту без регистрации SW',async()=>{
  const pending=Promise.withResolvers(), calls=[];
  const {$}=await openReader(pair,'page','instant','false',undefined,null,null,{
    location:{protocol:'https:'},book:{id:'sample',page:2,pages:3,local:true},
    store:{ready:new Promise(()=>{}),translated:()=>false},
    translator:{watch(id,n,source,loaded){if (loaded) calls.push('watch');},async check(){}},
    fetch:path=>{calls.push(path);return pending.promise;}
  });
  assert.equal($('#paper').classList.contains('loading'),false);
  assert.equal($('#translatePage').disabled,false);
  assert.deepEqual(calls,['/api/translation/sample/layout']);
  pending.resolve(Response.json({...manualEdition,pages:{}}));
  await flush();
  assert.deepEqual(calls,['/api/translation/sample/layout','watch']);
});

test('поздняя разметка не двигает камеру и не даёт начать платную очередь',async () => {
  let resolve;
  const calls = [];
  const {$,timers} = await openReader(()=>[], 'panels','instant','true',undefined,null,null,{
    deferLoad:true,location:{protocol:'https:'},book:{id:'sample',page:2,pages:3,local:true},
    store:{translated:()=>false},
    translator:{watch(id,n,source,loaded){if (loaded) calls.push('watch');},async check(){}},
    fetch:path=>{calls.push(path);return new Promise(done=>resolve=done);}
  });
  const loaded = $('#pageImage').onload();
  timers.values().next().value();
  await loaded;
  await flush();
  assert.equal($('#translatePage').disabled,false);
  assert.equal($('#nextPage')['aria-label'],'Вперёд на страницу');
  resolve(Response.json(manualEdition));
  await flush();
  assert.equal($('#nextPage')['aria-label'],'Вперёд на страницу');
  assert.deepEqual(calls,['/api/translation/sample/layout']);
});

test('A numbered collection opens its printed cover once, with or without an arc or saved position',async () => {
  const arc = {key:'story',books:[{...issueCover,localIssue:true}],
    ranges:[{id:collection.book.id,page:1,last:50}]};
  for (const route of [null,arc]) {
    const book = {...collection.book,opened:route ? 0 : 1};
    const service = deferredAnalysis();
    const unexpected = () => assert.fail('Cover must bypass dialogue sources');
    const {$,window} = await openReader(null,'panels','instant','true',undefined,service,route,{
      book,edition:collection.edition,offline:!route,store:{has:()=>false,pageDialogues:unexpected,translationDialogues:unexpected},
      fetch:unexpected
    });
    window.online();
    window.resize();
    assert.equal($('#pageImage').src,'library/'+book.id+'/1.jpg');
    assert.equal($('#translatePage').disabled,false);
    assert.equal($('#prevSheet').disabled,true);
    assert.ok(book.opened);
    const {pinch,scale} = manualGestures($);
    pinch(100,200);
    assert.equal(scale(),2);
    pinch(200,100);
    assert.equal(service.jobs.length,0);
    $('#nextPage').onclick();
    assert.equal($('#reader').dataset.page,2);
  }
});

test('A numbered collection fits a resumed or revisited cover and restores width on page two',async () => {
  const {$} = await openReader(pair,'width','instant','false',undefined,null,null,{
    edition:collection.edition,book:{...collection.book,opened:1}
  });
  const wide = () => $('#paper').classList.contains('wide');
  assert.equal(wide(),false);
  $('#nextPage').onclick();
  $('#pageImage').onload();
  assert.equal(wide(),true);
  $('#prevPage').onclick();
  $('#pageImage').onload();
  assert.equal(wide(),false);
});

test('A numbered collection keeps all reviewed text in reading order within the 50 physical pages',() => {
  const layoutOf = collection.layout;
  for (let page=1;page<=50;page++) {
    const layout = layoutOf(collection.book,page);
    const {panels,dialogues} = layout;
    assert.equal(layout.cover,page===1);
    assert.equal(!panels.length,page===1 || page===38);
    for (const {x,y,w,h} of [...panels,...dialogues,...dialogues.flatMap(b=>b.bubble || [])]) {
      assert.ok(x>=0 && y>=0 && w>0 && h>0 && x+w<=1.000001 && y+h<=1.000001,'page '+page);
    }
    let owner = 0;
    for (const {x,y,w,h} of dialogues) {
      const index = panelAt(panels,x+w/2,y+h/2,y+h);
      assert.ok(index>=owner,'page '+page);
      owner = index;
    }
    if (page>=38 || page===34) assert.equal(dialogues.length,0);
    if (page===29 || page===30) assert.equal(panels.length,23);
    if (page===50) assert.equal(panels.length,2);
  }
  const layout = layoutOf(collection.book,5);
  for (const [width,height] of [[390,844],[844,390]]) {
    const steps = readingSteps({...layout,width,height,pageWidth:1000,pageHeight:1536});
    const frames = Array.from(steps.filter(s => !s.overview && !s.text && !s.end),s => s.index);
    assert.deepEqual(frames,[0,1,2,3,4,5,6,7]);
    const stops = Array.from(steps.filter(s => s.text),s => s.index);
    assert.ok(stops.includes(0));
    assert.ok(!stops.includes(6));
    if (width>height) assert.deepEqual(stops,[0,1,2,3,4,5,7]);
  }
});

test('A numbered collection page 5 keeps the title between portraits and ignores stale detections',async () => {
  const service = deferredAnalysis();
  const book = {...collection.book,page:5};
  const {$,window} = await openReader(null,'panels','instant','false',undefined,service,null,{
    book,edition:collection.edition,store:{has:()=>false,pageDialogues:()=>[{x:.4,y:.8,w:.1,h:.02}]}
  });
  window.online();
  window.resize();
  for (let n=1;n<=8;n++) {
    $('#nextPage').onclick();
    assert.equal($('#frameStatus').textContent,'Кадр '+n+' из 8');
  }
  assert.equal(service.jobs.length,0);
  assert.equal($('#translatePage').disabled,false);
  assert.equal(book.page,5);
});

test('other editions and local first story pages still use their own frames',async () => {
  for (const book of [{...collection.book,pages:49},{...collection.book,id:'book'}]) {
    const arc = book.id === 'book' ? {key:'story',books:[{...issueCover,localIssue:true}]} : null;
    const {$} = await openReader(pair,'panels','instant','false',undefined,null,arc,{book,edition:collection.edition});
    $('#nextPage').onclick();
    assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
  }
});

for (const crossBook of [false,true]) {
  test('the cover separates chapters in both directions '+(crossBook?'across volumes':'in one volume'),async () => {
    const second = crossBook ? {id:'other',page:1,last:1} : {id:'book',page:2,last:2};
    const arc = {key:'story',books:[{...issueCover},{id:'two',title:'Тест #2',cover:'https://example.invalid/two.jpg'}],
      ranges:[{id:'book',page:1,last:1},second]};
    const {$,localBooks} = await openReader(pair,'page','instant','false',undefined,undefined,arc);
    const next = id => { $(id).onclick(); $('#pageImage').onload(); };
    assert.equal($('#pageImage').src,issueCover.cover);
    next('#nextPage');
    assert.equal($('#pageImage').src,'library/book/1.jpg');
    next('#nextPage');
    assert.equal($('#pageImage').src,arc.books[1].cover);
    assert.equal(arc.books[1].read,undefined);
    next('#nextSheet');
    assert.equal($('#pageImage').src,'library/'+second.id+'/'+second.page+'.jpg');
    assert.equal(arc.books[1].read,true);
    const progress = localBooks.map(book=>({...book}));
    next('#prevPage');
    assert.equal($('#pageImage').src,arc.books[1].cover);
    assert.deepEqual(localBooks,progress);
    assert.equal($('#nextPage')['aria-label'],'Первая страница выпуска');
    next('#prevPage');
    assert.equal($('#pageImage').src,'library/book/1.jpg');
    next('#nextSheet');
    assert.equal($('#pageImage').src,arc.books[1].cover);
    next('#nextPage');
    assert.equal($('#pageImage').src,'library/'+second.id+'/'+second.page+'.jpg');
    next('#prevSheet');
    assert.equal($('#pageImage').src,arc.books[1].cover);
    next('#prevSheet');
    assert.equal($('#pageImage').src,'library/book/1.jpg');
  });
}

for (const error of ['failed','timed out']) {
  test('a cover that '+error+' falls back to the same story page',async () => {
    const arc = {key:'story',books:[{...issueCover}]};
    const {$,timers,localBooks} = await openReader(pair,'page','instant','false',undefined,undefined,arc,{deferLoad:true});
    const cover = $('#pageImage');
    assert.equal(cover.src,issueCover.cover);
    if (error==='failed') cover.onerror();
    else {
      assert.equal(timers.size,1);
      [...timers.values()][0]();
    }
    assert.equal($('#pageImage').src,'library/book/1.jpg');
    assert.equal(localBooks[0].opened,undefined);
    $('#pageImage').onload();
    assert.equal($('#pageFail').hidden,true);
    assert.equal($('#folio span').textContent,'1 / 2');
    assert.equal($('#prevPage').disabled,true);
    assert.equal($('#prevSheet').disabled,true);
  });

  test('a reverse cover that '+error+' continues to the preceding issue',async () => {
    const arc = {key:'story',books:[{id:'first'},{...issueCover}],
      ranges:[{id:'book',page:1,last:1},{id:'book',page:2,last:2}]};
    const {$,timers} = await openReader(pair,'page','instant','false',undefined,undefined,arc);
    for (let i=0;i<2;i++) {
      $('#nextPage').onclick();
      $('#pageImage').onload();
    }
    assert.equal($('#pageImage').src,'library/book/2.jpg');
    $(error==='failed' ? '#prevPage' : '#prevSheet').onclick();
    assert.equal($('#pageImage').src,issueCover.cover);
    if (error==='failed') $('#pageImage').onerror();
    else [...timers.values()][0]();
    assert.equal($('#pageImage').src,'library/book/1.jpg');
    $('#pageImage').onload();
    assert.equal($('#pageFail').hidden,true);
    assert.equal(timers.size,0);
  });
}

test('persisted dialogue opt-out skips both speech and closing overview',async () => {
  const {$,window} = await openReader(() => [
    {x:0,y:0,w:1,h:.25},{x:0,y:.25,w:1,h:.75}
  ],'panels','instant','false');
  let scans = 0;
  window.DialogueDetector = {detect:() => { scans++; return [{x:.05,y:.05,w:.1,h:.05}]; }};
  window.resize();
  assert.equal($('#smartDialogues').checked,false);
  $('#nextPage').onclick();
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
  $('#nextPage').onclick();
  assert.equal($('#frameStatus').textContent,'Кадр 2 из 2');
  $('#prevPage').onclick();
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
  $('#prevPage').onclick();
  assert.equal($('#prevPage').disabled,true);
  assert.equal(scans,0);
});

test('default switches instantly without persisting an automatic preference',async () => {
  const {$,pending,localStorage} = await openReader(pair);
  assert.equal($('#readingMotion').value,'instant');
  $('#nextPage').onclick();
  $('#nextPage').onclick();
  assert.equal(pending.size,0);
  assert.equal(localStorage['panel.readingMotion'],undefined);
});

test('cinematic fades fixed crops, cleans up on interruption and page changes',async () => {
  const {$,advance,pending} = await openReader(pair,'panels','cinematic');
  let overlay;
  $('#paper').append = canvas => { overlay = canvas; };
  const style = $('#pageImage').style;
  const opening = {...style};
  $('#nextPage').onclick();
  advance(800);
  const initial = {...style};
  assert.equal($('#readingMotion').value,'cinematic');
  $('#nextPage').onclick();
  const target = {...style};
  advance(80);
  assert.deepEqual(style,target);
  assert.equal(overlay.style.opacity,'0.5');
  assert.equal(overlay.style.pointerEvents,'none');
  assert.notEqual(style.clipPath,initial.clipPath);
  const halfway = overlay;
  $('#prevPage').onclick();
  assert.equal(halfway.removed,true);
  assert.equal(pending.size,1);
  advance(0);
  assert.deepEqual(style,initial);
  advance(800);
  assert.equal(overlay.removed,true);
  assert.deepEqual(style,initial);
  assert.equal(pending.size,0);
  $('#nextPage').onclick();
  advance(100);
  $('#nextPage').onclick();
  assert.equal($('#frameStatus').textContent,'');
  $('#nextPage').onclick();
  assert.equal(pending.size,0);
  assert.equal(overlay.removed,true);
  $('#pageImage').onload();
  assert.deepEqual($('#pageImage').style,opening);
});

test('motion respects stored choice, immediate switching and reduced motion',async () => {
  const {$,advance,pending,preference,localStorage} = await openReader(pair,'panels','smooth');
  const motion = $('#readingMotion');
  assert.equal(motion.value,'smooth');
  const style = $('#pageImage').style;
  const initial = style.transform;
  $('#nextPage').onclick();
  advance(120);
  assert.notEqual(style.transform,initial);
  assert.equal(pending.size,0);
  motion.value = 'instant';
  motion.onchange();
  assert.equal(localStorage['panel.readingMotion'],'instant');
  assert.equal(pending.size,0);
  $('#prevPage').onclick();
  assert.equal(style.transform,initial);
  preference.matches = true;
  motion.value = 'cinematic';
  motion.onchange();
  $('#nextPage').onclick();
  assert.notEqual(style.transform,initial);
  assert.equal(pending.size,0);
});

test('guided navigation traverses frames before pages, including reverse and swipe',async () => {
  let scans = 0;
  const {$,window} = await openReader(({height}) => {
    scans++;
    assert.equal(height,800);
    return [{x:0,y:0,w:.5,h:1},{x:.5,y:0,w:.5,h:1}];
  });
  assert.equal($('#prevPage').disabled,true);
  assert.equal($('#frameStatus').textContent,'');
  assert.equal($('#nextPage')['aria-label'],'Первый кадр');
  window.resize();
  $('#nextPage').onclick();
  assert.equal($('#prevPage')['aria-label'],'Показать всю страницу');
  assert.equal($('#nextPage')['aria-label'],'Следующий кадр');
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
  const paper = $('#paper');
  paper.touchstart({touches:[{clientX:240,clientY:100}]});
  paper.touchend({changedTouches:[{clientX:40,clientY:100}]});
  assert.equal($('#frameStatus').textContent,'Кадр 2 из 2');
  assert.equal($('#prevPage')['aria-label'],'Предыдущий кадр');
  assert.equal($('#nextPage')['aria-label'],'Показать всю страницу');
  const initial = $('#pageImage').style.transform;
  paper.clientHeight = 300;
  window.resize();
  assert.notEqual($('#pageImage').style.transform,initial);
  $('#nextPage').onclick();
  assert.equal($('#reader').dataset.page,1);
  assert.equal($('#frameStatus').textContent,'');
  assert.equal($('#nextPage')['aria-label'],'Вперёд на страницу');
  window.resize();
  assert.equal($('#pageImage').style.transform,'scale(1) translate(0px,0px)');
  $('#nextPage').onclick();
  $('#pageImage').onload();
  assert.equal($('#reader').dataset.page,2);
  assert.equal($('#frameStatus').textContent,'');
  $('#nextPage').onclick();
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
  assert.equal($('#nextPage').disabled,false);
  $('#nextPage').onclick();
  assert.equal($('#nextPage').disabled,false);
  $('#nextPage').onclick();
  assert.equal($('#frameStatus').textContent,'');
  assert.equal($('#nextPage').disabled,true);
  $('#prevPage').onclick();
  $('#prevPage').onclick();
  $('#prevPage').onclick();
  assert.equal($('#frameStatus').textContent,'');
  assert.equal($('#reader').dataset.page,2);
  $('#prevPage').onclick();
  $('#pageImage').onload();
  assert.equal($('#reader').dataset.page,1);
  assert.equal($('#frameStatus').textContent,'');
  $('#prevPage').onclick();
  assert.equal($('#frameStatus').textContent,'Кадр 2 из 2');
  assert.equal(scans,2);
});

test('a single whole page never adds a duplicate overview',async () => {
  const {$} = await openReader(() => [{x:0,y:0,w:1,h:1}]);
  $('#nextPage').onclick();
  assert.equal($('#reader').dataset.page,2);
  $('#pageImage').onload();
  assert.equal($('#nextPage').disabled,true);
});

test('A partial edition skips cover and title zoom but analyzes the first story page',async () => {
  const book = {...partial.book,page:1};
  const service = deferredAnalysis();
  const boxes = [{x:.7,y:.65,w:.12,h:.03}];
  let requests = 0;
  const {$,window} = await openReader(null,'panels','instant','true',undefined,service,null,{
    book,edition:partial.edition,store:{has:()=>false,pageDialogues:()=>book.page === 2 ? boxes : undefined},
    fetch:async () => { requests++; return Response.json({dialogues:boxes}); }
  });
  for (let page=1;page<=5;page++) {
    window.online();
    window.resize();
    assert.equal(requests,0);
    assert.equal(service.jobs.length,0);
    assert.equal($('#translatePage').disabled,false);
    $('#nextPage').onclick();
    assert.equal($('#reader').dataset.page,page+1);
    await $('#pageImage').onload();
  }
  assert.equal(book.page,6);
  assert.equal(service.jobs.length,1);
});

test('Whole pages in a partial map are specific to the reviewed edition',() => {
  const {layout,book,edition}=partial;
  assert.equal(Object.keys(edition.pages).length,28);
  assert.equal(layout({...book,pages:364},1),undefined);
  assert.equal(layout({...book,id:'other'},1),undefined);
  for (const page of [16,144,240,320,352,365]) assert.equal(layout(book,page).dialogues.length,0);
  for (const page of [6,27,160,183,204,348,356]) assert.equal(layout(book,page),undefined);
});

test('The reviewed spread finishes the three left balloons before the separate reply',() => {
  const {layout:spreadLayout,book} = partial;
  assert.equal(spreadLayout({...book,pages:364},7),undefined);
  assert.equal(spreadLayout({...book,id:'other'},7),undefined);
  assert.equal(spreadLayout(book,8),undefined);
  for (const [width,height] of [[390,844],[844,390]]) {
    const layout = spreadLayout(book,7);
    assert.equal(layout.panels.length,9);
    assert.equal(layout.dialogues.length,20);
    for (const box of layout.dialogues) box.letterHeight = .005;
    layout.dialogues.reverse();
    const steps = readingSteps({...layout,width,height,pageWidth:3975,pageHeight:3056});
    const frames = Array.from(steps.filter(s => !s.overview && !s.text && !s.end),s => s.index);
    assert.deepEqual(frames,[0,1,2,3,4,5,6,7,8]);
    const text = steps.filter(s => s.text);
    const parts = Array.from(text).flatMap(s => Array.from(s.text.members ?? [s.text],
      box => [s.index,box.readingIndex]));
    assert.deepEqual(parts.map(([panel]) => panel),[0,0,2,2,2,2,3,3,4,4,5,5,5,6,6,6,8,8,8,8]);
    assert.deepEqual(parts.map(([,index]) => index),Array.from({length:20},(_,i) => i));
    const third = text.filter(s => s.index === 2);
    assert.equal(third.at(-1).text.readingIndex,5);
    assert.ok(third.at(-1).text.x > .8);
    assert.ok(third.slice(0,-1).every(s => s.text.x+s.text.w < .8));
  }
});

test('Empty frame arrays skip guided stops even with previously saved geometry',async () => {
  for (const page of [1,2,3,4]) {
    const book = {...gallery.book,page};
    const boxes = [{x:.7,y:.65,w:.12,h:.03}];
    const service = deferredAnalysis();
    let requests = 0;
    const {$,window} = await openReader(null,'panels','instant','true',undefined,service,null,{
      book,edition:gallery.edition,
      store:{has:()=>false,pageDialogues:()=>page === 3 ? boxes : undefined},
      fetch:async () => { requests++; return Response.json({dialogues:boxes}); }
    });
    window.online();
    window.resize();
    assert.equal(requests,0);
    assert.equal(service.jobs.length,0);
    assert.ok(book.opened);
    assert.equal($('#translatePage').disabled,false);
    $('#nextPage').onclick();
    assert.equal($('#reader').dataset.page,page+1);
    await $('#pageImage').onload();
    assert.equal(service.jobs.length,0);
    assert.equal(book.page,page+1);
  }
});

test('An edition with automatic text order keeps the reviewed framing and dialogue within each physical page',() => {
  const {layout:galleryLayout,book} = gallery;
  assert.equal(galleryLayout({...book,pages:197},1),undefined);
  assert.equal(galleryLayout({...book,id:'other'},1),undefined);
  for (let page=1;page<=198;page++) {
    const {panels,dialogues} = galleryLayout(book,page);
    for (const {x,y,w,h} of [...panels,...dialogues,...dialogues.flatMap(b=>b.bubble || [])]) {
      assert.ok(x>=0 && y>=0 && w>0 && h>0 && x+w<=1.000001 && y+h<=1.000001,'page '+page);
    }
    for (const {x,y,w,h} of dialogues) {
      assert.ok(panelAt(panels,x+w/2,y+h/2,y+h)>=0,'page '+page);
    }
  }
  assert.equal(galleryLayout(book,83).panels.length,6);
  assert.equal(galleryLayout(book,101).dialogues.length,0);
  assert.equal(galleryLayout(book,102).panels.length,9);
  assert.equal(galleryLayout(book,102).dialogues.length,0);
  assert.equal(galleryLayout(book,119).panels.length,5);
  assert.equal(galleryLayout(book,132).panels.length,0);
});

test('An edition with automatic text order page 5 fits a tall frame beside three rows',async () => {
  for (const [width,height] of [[390,844],[844,390]]) {
    const book = {...gallery.book,page:5};
    const {$,window} = await openReader(null,'panels','instant','false',undefined,null,null,{book,edition:gallery.edition});
    const image = $('#pageImage');
    Object.assign($('#paper'),{clientWidth:width,clientHeight:height});
    window.resize();
    const fit = Math.min(width/image.naturalWidth,height/image.naturalHeight);
    const iw = image.naturalWidth*fit, ih = image.naturalHeight*fit;
    const points = [[.4,.1],[.4,.23],[.2,.46],[.5,.44],[.8,.22],[.55,.64],[.55,.77],[.55,.89]];
    for (const [i,[x,y]] of points.entries()) {
      $('#nextPage').onclick();
      assert.equal($('#frameStatus').textContent,'Кадр '+(i+1)+' из 8');
      const [top,right,bottom,left] = image.style.clipPath.slice(6).split(' ').map(parseFloat);
      const l = .5+(left-width/2)/iw, r = .5+(width/2-right)/iw;
      const t = .5+(top-height/2)/ih, b = .5+(height/2-bottom)/ih;
      assert.ok(l>.08 && t>.03 && r<.96 && b<.97);
      assert.ok(l<x && x<r && t<y && y<b);
      if (i===2) {
        assert.ok(l<.095 && r>.325 && r<.332 && t<.307 && b>.96);
        const scale = parseFloat(image.style.transform.slice(6));
        assert.ok((b-t)*ih*scale<=height && (r-l)*iw*scale<=width);
      }
      if (i===4) assert.ok(l>.71 && b<.57);
      if (i===5) assert.ok(t>.56 && r>.94);
    }
  }
});

test('An edition with automatic text order uses the reviewed line on page 84 only when smart zoom is enabled',async () => {
  for (const enabled of [true,false]) {
    const book = {...gallery.book,page:84};
    const service = deferredAnalysis();
    const {$} = await openReader(null,'panels','instant',String(enabled),undefined,service,null,{
      book,edition:gallery.edition,store:{has:()=>false,pageDialogues:()=>[]}
    });
    $('#nextPage').onclick();
    assert.equal($('#reader').dataset.page,enabled ? 84 : 85);
    if (enabled) assert.equal($('#frameStatus').textContent,'1/1 · Речь 1/1');
    assert.equal(service.jobs.length,0);
  }
});

test('an unsplit portrait page visits small captions from top to bottom',async () => {
  const {$,window} = await openReader(() => [{x:0,y:0,w:1,h:1}],'panels','instant');
  window.DialogueDetector = {detect:() => [
    {x:.08,y:.78,w:.25,h:.05},{x:.65,y:.05,w:.24,h:.06}
  ]};
  window.resize();
  const next = () => $('#nextPage').onclick();
  const top = () => parseFloat($('#pageImage').style.clipPath.slice(6));
  next();
  assert.equal($('#frameStatus').textContent,'1/1 · Речь 1/2');
  const first = top();
  next();
  assert.equal($('#frameStatus').textContent,'1/1 · Речь 2/2');
  assert.ok(top()>first);
  next();
  assert.equal($('#frameStatus').textContent,'');
  next();
  assert.equal($('#reader').dataset.page,2);
});

test('overview follows the final dialogue exit and resets with reading mode',async () => {
  const {$,window} = await openReader(() => [
    {x:0,y:0,w:1,h:.75},{x:0,y:.75,w:1,h:.25}
  ],'panels','instant');
  window.DialogueDetector = {detect:() => [{x:.1,y:.81,w:.1,h:.05}]};
  window.resize();
  for (const label of ['Кадр 1 из 2','Кадр 2 из 2','2/2 · Речь 1/1','Кадр 2 из 2','']) {
    $('#nextPage').onclick();
    assert.equal($('#frameStatus').textContent,label);
  }
  $('#smartDialogues').checked = false;
  $('#smartDialogues').onchange();
  assert.equal($('#frameStatus').textContent,'');
  $('#prevPage').onclick();
  assert.equal($('#frameStatus').textContent,'Кадр 2 из 2');
  $('#nextPage').onclick();
  assert.equal($('#frameStatus').textContent,'');
  for (const mode of ['page','panels']) {
    $('#readingMode').value = mode;
    $('#readingMode').onchange();
  }
  assert.equal($('#frameStatus').textContent,'');
  $('#nextPage').onclick();
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
});

test('ordinary modes skip detection, blocked canvas falls back to page navigation',async () => {
  let scans = 0;
  const {$,localStorage} = await openReader(() => { scans++; throw Error(); },'page');
  const mode = $('#readingMode');
  mode.value = 'width';
  mode.onchange();
  assert.equal($('#paper').classList.contains('wide'),true);
  assert.equal(scans,0);
  mode.value = 'panels';
  mode.onchange();
  assert.equal(localStorage['panel.readingMode'],'panels');
  assert.equal(scans,1);
  assert.equal($('#frameStatus').textContent,'');
  $('#nextPage').onclick();
  assert.equal($('#reader').dataset.page,2);
});

test('adaptive dialogue groups, reverse, rotation and opt-out preserve panel',async () => {
  const {$,window,localStorage} = await openReader(() => [
    {x:0,y:0,w:1,h:.25},{x:0,y:.25,w:1,h:.75}
  ],'panels','instant');
  window.DialogueDetector = {detect:() => [
    {x:.8,y:.05,w:.1,h:.05},{x:.05,y:.05,w:.1,h:.05},{x:.2,y:.05,w:.1,h:.05}
  ]};
  window.resize();
  const status = () => $('#frameStatus').textContent;
  const next = () => $('#nextPage').onclick();
  const prev = () => $('#prevPage').onclick();
  next();
  assert.equal(status(),'Кадр 1 из 2');
  next();
  assert.equal(status(),'1/2 · Речь 1/2');
  next();
  assert.equal(status(),'1/2 · Речь 2/2');
  next();
  assert.equal(status(),'Кадр 1 из 2');
  next();
  assert.equal(status(),'Кадр 2 из 2');
  prev();
  prev();
  assert.equal(status(),'1/2 · Речь 2/2');
  $('#paper').clientWidth = 1280;
  window.resize();
  assert.equal(status(),'Кадр 1 из 2');
  next();
  assert.equal(status(),'Кадр 2 из 2');
  $('#paper').clientWidth = 320;
  window.resize();
  assert.equal(status(),'Кадр 2 из 2');
  $('#smartDialogues').checked = false;
  $('#smartDialogues').onchange();
  assert.equal(localStorage['panel.smartDialogues'],'false');
  prev();
  next();
  assert.equal(status(),'Кадр 2 из 2');
});

test('a small caption in a fitted panel gets a close-up only when displayed small',async () => {
  const {$,window} = await openReader(pair,'panels','instant','true','false');
  window.DialogueDetector = {detect:() => [{x:.1,y:.1,w:.05,h:.05}]};
  window.resize();
  const next = () => $('#nextPage').onclick();
  const status = () => $('#frameStatus').textContent;
  next();
  assert.equal(status(),'Кадр 1 из 2');
  next();
  assert.equal(status(),'1/2 · Речь 1/1');
  Object.assign($('#paper'),{clientWidth:1280,clientHeight:2560});
  window.resize();
  assert.equal(status(),'Кадр 1 из 2');
  next();
  assert.equal(status(),'Кадр 2 из 2');
});

test('paired balloons keep the last line across a panel edge only during speech',async () => {
  const {$,window} = await openReader(() => [
    {x:0,y:0,w:1,h:.1},{x:0,y:.1,w:1,h:.9}
  ],'panels','instant','true','false');
  window.DialogueDetector = {detect:() => [
    {x:.02,y:.01,w:.14,h:.11},{x:.18,y:.01,w:.14,h:.08}
  ]};
  window.resize();
  // The 320 x 480 page is centred inside a 320 x 640 viewport.
  const bottom = () => 640 - Number($('#pageImage').style.clipPath.match(/[\d.]+/g)[2]);
  $('#nextPage').onclick();
  assert.equal(bottom(),80+480*.1);
  $('#nextPage').onclick();
  assert.equal($('#frameStatus').textContent,'1/2 · Речь 1/1');
  assert.ok(bottom() >= 80+480*.12-1e-6);
  $('#nextPage').onclick();
  assert.equal(bottom(),80+480*.1);
});

test('dialogue moves stay clipped, zoom directly and reverse from the painted pose',async () => {
  const {$,window,advance,pending,preference} = await openReader(() => [
    {x:0,y:0,w:1,h:.25},{x:0,y:.25,w:1,h:.75}
  ],'panels','cinematic');
  window.DialogueDetector = {detect:() => [
    {x:.02,y:.01,w:.1,h:.05},{x:.85,y:.01,w:.1,h:.05}
  ]};
  window.resize();
  const style = $('#pageImage').style;
  const zoom = () => Number(style.transform.match(/scale\(([^)]+)\)/)[1]);
  const checkClip = () => {
    const [top,,bottom] = style.clipPath.match(/[\d.]+/g).map(Number);
    assert.ok(top >= 80 && bottom >= 440,style.clipPath);
  };
  const next = () => $('#nextPage').onclick();
  const prev = () => $('#prevPage').onclick();
  next();
  advance(800);
  const full = zoom();
  next();
  advance(140);
  checkClip();
  assert.ok(zoom() > full);
  const mid = {...style};
  prev();
  assert.equal(pending.size,1);
  advance(0);
  assert.deepEqual(style,mid);
  advance(500);
  assert.equal(zoom(),full);
  next();
  advance(500);
  const close = zoom();
  next();
  advance(200);
  checkClip();
  assert.equal(zoom(),close);
  advance(500);
  next();
  advance(180);
  checkClip();
  assert.ok(zoom() > full && zoom() < close);
  advance(500);
  assert.equal(zoom(),full);
  prev();
  advance(180);
  checkClip();
  assert.ok(zoom() > full);
  preference.matches = true;
  prev();
  assert.equal(pending.size,0);
  assert.equal(zoom(),close);
  checkClip();
});

test('overview taps account for letterboxing, pinch resets to opening and suppresses stray clicks',async () => {
  const {$,advance} = await openReader(pair,'panels','instant','false');
  const paper = $('#paper');
  paper.getBoundingClientRect = $('#pageImage').getBoundingClientRect = () =>
    ({left:30,top:50,width:320,height:640,bottom:690});
  const tap = (clientX,clientY) => paper.onclick({clientX,clientY,target:{closest:()=>false}});
  const status = () => $('#frameStatus').textContent;
  tap(280,100);
  assert.equal(status(),'');
  assert.equal(paper.classList.contains('focusedPanel'),false);
  assert.match(paper['aria-label'],/Нажми на кадр/);
  tap(280,190);
  assert.equal(status(),'Кадр 2 из 2');
  assert.equal(paper.classList.contains('focusedPanel'),true);
  assert.match(paper['aria-label'],/сведи пальцы/);
  const fingers = d => [{clientX:40,clientY:180},{clientX:40+d,clientY:180}];
  paper.touchstart({touches:fingers(180)});
  paper.touchmove({touches:fingers(166)});
  assert.equal(status(),'Кадр 2 из 2');
  paper.touchmove({touches:fingers(95)});
  paper.touchend({touches:[]});
  tap(280,190);
  assert.equal(status(),'');
  assert.equal(paper.classList.contains('focusedPanel'),false);
  advance(400);
  $('#nextPage').onclick();
  assert.equal(status(),'Кадр 1 из 2');
});

function manualGestures($) {
  const paper = $('#paper');
  paper.getBoundingClientRect = () => ({left:0,top:0,width:320,height:640,bottom:640});
  const pose = () => $('#pageImage').style.transform || 'scale(1)';
  const scale = () => Number(pose().match(/scale\(([^)]+)\)/)[1]);
  function drag(...steps) {
    let touches;
    for (const [i,points] of steps.entries()) {
      touches = points.map((clientX,identifier) => ({clientX,clientY:320,identifier}));
      paper[i ? 'touchmove' : 'touchstart']({touches,preventDefault(){}});
    }
    paper.touchend({touches:[],changedTouches:touches});
  }
  const pinch = (...sizes) => drag(...sizes.map(d => [160-d/2,160+d/2]));
  return {pinch,drag,pose,scale};
}

test('zoom, drag and return stay in the same frame or speech until a new squeeze',async () => {
  const {$,window} = await openReader(() => [
    {x:0,y:0,w:1,h:.25},{x:0,y:.25,w:1,h:.75}
  ],'panels','instant','true','false');
  window.DialogueDetector = {detect:() => [{x:.45,y:.1,w:.1,h:.05}]};
  window.resize();
  const {pinch,drag,pose,scale} = manualGestures($);
  const status = () => $('#frameStatus').textContent;
  for (const label of ['', 'Кадр 1 из 2', '1/2 · Речь 1/1']) {
    if (label) $('#nextPage').onclick();
    assert.equal(status(),label);
    const base = pose(), original = scale();
    pinch(100,200,100,35);
    assert.equal(status(),label);
    assert.equal(pose(),base);
    pinch(100,200);
    assert.ok(scale()>original);
    const enlarged = pose();
    drag([190],[130],[75]);
    assert.notEqual(pose(),enlarged);
    assert.equal(status(),label);
    pinch(220,100,40);
    assert.equal(pose(),base);
    assert.equal(status(),label);
    assert.equal($('#reader').dataset.page,1);
  }
  // Lifting and replacing only one finger keeps the same gesture alive.
  const paper = $('#paper');
  const left = {clientX:70,clientY:320};
  const touches = x => [left,{clientX:x,clientY:320}];
  paper.touchstart({touches:touches(170)});
  paper.touchmove({touches:touches(270)});
  paper.touchmove({touches:touches(170)});
  paper.touchend({touches:[left],changedTouches:[touches(170)[1]]});
  paper.touchstart({touches:touches(250)});
  paper.touchmove({touches:touches(140)});
  paper.touchend({touches:[],changedTouches:touches(140)});
  assert.equal(status(),'1/2 · Речь 1/1');
  pinch(190,90);
  assert.equal(status(),'');
  assert.equal($('#nextPage')['aria-label'],'Первый кадр');
});

test('unsplit guided pages pan without turning and clear zoom on navigation',async () => {
  const {$} = await openReader(() => [{x:0,y:0,w:1,h:1}],'panels','instant','false');
  const {pinch,drag,pose,scale} = manualGestures($);
  pinch(80,240);
  assert.ok(scale()>1);
  const before = pose();
  drag([200],[50]);
  assert.notEqual(pose(),before);
  // At 3x the contained 320px-wide image has 320px to spare on each side.
  drag([310],[10]);
  const edge = pose();
  const shift = Number(edge.match(/translate\(([^p]+)px/)[1]);
  assert.ok(Math.abs(shift*scale()+320)<1e-6);
  drag([310],[10]);
  assert.equal(pose(),edge);
  assert.equal($('#reader').dataset.page,1);
  $('#nextPage').onclick();
  $('#pageImage').onload();
  assert.equal($('#reader').dataset.page,2);
  assert.equal(scale(),1);
});

function swipe(paper,from,to) {
  paper.touchstart({touches:[{clientX:from,clientY:120}]});
  paper.touchend({changedTouches:[{clientX:to,clientY:120}]});
}

for (const mode of ['page','width']) test(mode+' swipes turn pages but edge taps do not',async () => {
  const {$,advance} = await openReader(pair,mode);
  const paper = $('#paper');
  swipe(paper,200,40);
  assert.equal($('#reader').dataset.page,2);
  $('#pageImage').onload();
  swipe(paper,40,200);
  assert.equal($('#reader').dataset.page,1);
  $('#pageImage').onload();
  advance(400);
  paper.onclick({clientX:310,clientY:120,target:{closest:()=>false}});
  assert.equal($('#reader').dataset.page,1);
});

test('guided swipes traverse both overviews before crossing page boundaries',async () => {
  const {$} = await openReader(pair,'panels','instant');
  const paper = $('#paper');
  for (const label of ['Кадр 1 из 2','Кадр 2 из 2','']) {
    swipe(paper,200,40);
    assert.equal($('#frameStatus').textContent,label);
    assert.equal($('#reader').dataset.page,1);
  }
  swipe(paper,200,40);
  $('#pageImage').onload();
  assert.equal($('#reader').dataset.page,2);
  assert.equal($('#frameStatus').textContent,'');
  swipe(paper,40,200);
  $('#pageImage').onload();
  assert.equal($('#reader').dataset.page,1);
  swipe(paper,40,200);
  assert.equal($('#frameStatus').textContent,'Кадр 2 из 2');
});

test('sheet controls bypass frames and respect page boundaries',async () => {
  const {$} = await openReader(pair,'panels','instant');
  assert.equal($('#prevSheet').disabled,true);
  $('#nextSheet').onclick();
  $('#pageImage').onload();
  assert.equal($('#nextSheet').disabled,true);
  $('#nextPage').onclick();
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
  $('#prevSheet').onclick();
  $('#pageImage').onload();
  assert.equal($('#reader').dataset.page,1);
  assert.equal($('#frameStatus').textContent,'');
  assert.equal($('#prevPage').disabled,true);
  $('#nextPage').onclick();
  assert.equal($('#reader').dataset.page,1);
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
});

for (const otherVolume of [false,true]) {
  test('sheet jumps open the first step across issues '+(otherVolume ? 'in different volumes' : 'in one volume'),async () => {
    const arc = {key:'story',books:[{id:'one'},{id:'two'}],ranges:[
      {id:'book',page:1,last:1},
      otherVolume ? {id:'other',page:1,last:1} : {id:'book',page:2,last:2}
    ]};
    const {$} = await openReader(pair,'panels','instant','false',undefined,undefined,arc);
    for (const button of ['#nextSheet','#prevSheet']) {
      $(button).onclick();
      $('#pageImage').onload();
      assert.equal($(button).disabled,true);
      assert.equal($('#frameStatus').textContent,'');
      $('#nextPage').onclick();
      assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
    }
  });
}

test('overlapping panels give tap and bubble ownership to the smallest inset',async () => {
  const {$,window} = await openReader(() => [
    {x:0,y:0,w:1,h:.4},{x:.1,y:.1,w:.7,h:.2},{x:.2,y:.12,w:.5,h:.12}
  ],'panels','instant');
  window.DialogueDetector = {detect:() => [{x:.3,y:.14,w:.08,h:.04}]};
  window.resize();
  const paper = $('#paper');
  paper.getBoundingClientRect = $('#pageImage').getBoundingClientRect = () =>
    ({left:0,top:0,width:320,height:640,bottom:640});
  const status = () => $('#frameStatus').textContent;
  paper.onclick({clientX:110,clientY:157,target:{closest:()=>false}});
  assert.equal(status(),'Кадр 3 из 3');
  $('#nextPage').onclick();
  assert.equal(status(),'3/3 · Речь 1/1');
  for (const label of ['Кадр 3 из 3','Кадр 2 из 3','Кадр 1 из 3','']) {
    $('#prevPage').onclick();
    assert.equal(status(),label);
  }
});

test('smooth interpolates only small movements and stops on preference change',async () => {
  const {$,pending,advance} = await openReader(() => [
    {x:0,y:0,w:1,h:.08},{x:0,y:.08,w:1,h:.08},{x:0,y:.72,w:1,h:.08}
  ],'panels','smooth');
  $('#nextPage').onclick();
  advance(200);
  const start = $('#pageImage').style.transform;
  $('#nextPage').onclick();
  advance(80);
  assert.equal(pending.size,1);
  assert.notEqual($('#pageImage').style.transform,start);
  $('#nextPage').onclick();
  assert.equal(pending.size,0);
  $('#prevPage').onclick();
  $('#prevPage').onclick();
  assert.equal(pending.size,1);
  $('#readingMotion').value = 'instant';
  $('#readingMotion').onchange();
  assert.equal(pending.size,0);
  assert.equal($('#pageImage').style.transform,start);
});

test('dialogue motion defaults on with instant frames and respects independent preferences',async () => {
  for (const [motion,saved,expected] of [
    [undefined,undefined,true],['instant',undefined,false],['instant','true',true],['smooth','false',false]
  ]) {
    const {$,window,localStorage,pending,advance,preference} = await openReader(() => [
      {x:0,y:0,w:1,h:.25},{x:0,y:.25,w:1,h:.75}
    ],'panels',motion,undefined,saved);
    window.DialogueDetector = {detect:() => [{x:.1,y:.1,w:.1,h:.05}]};
    window.resize();
    const zoom = $('#dialogueMotion');
    assert.equal(zoom.checked,expected);
    $('#nextPage').onclick();
    assert.equal(pending.size,0);
    $('#nextPage').onclick();
    assert.equal(pending.size,Number(expected));
    advance(120);
    zoom.checked = !expected;
    zoom.onchange();
    assert.equal(pending.size,0);
    assert.equal(localStorage['panel.dialogueMotion'],String(!expected));
    const frames = $('#readingMotion');
    frames.value = 'cinematic';
    frames.onchange();
    assert.equal(localStorage['panel.dialogueMotion'],String(!expected));
    $('#nextPage').onclick();
    assert.equal(pending.size,Number(!expected));
    advance(240);
    preference.matches = true;
    $('#prevPage').onclick();
    assert.equal(pending.size,0);
  }
});

function deferredAnalysis() {
  const jobs = [];
  return {
    jobs,cancellations:0,
    detect(image,speech) {
      return new Promise(resolve => jobs.push({src:image.src,speech,resolve}));
    },
    cancel(){this.cancellations++;}
  };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('standalone dialogue lookup neither blocks the local steps nor follows a page turn',async () => {
  const jobs = [];
  const options = {
    store:{has:()=>false,validateDialogues:boxes=>boxes},
    fetch:(path,{signal,body}) => new Promise(resolve => {
      jobs.push({path,signal,body:JSON.parse(body),resolve});
    })
  };
  const panels = () => [{x:0,y:0,w:1,h:.25},{x:0,y:.25,w:1,h:.75}];
  const {$,window} = await openReader(panels,'panels','instant','true','false',null,null,options);
  const status = () => $('#frameStatus').textContent;
  const next = () => $('#nextPage').onclick();
  const boxes = [{x:.1,y:.04,w:.1,h:.05},{x:.24,y:.04,w:.1,h:.05}];
  window.DialogueDetector = {detect:() => boxes};
  window.resize();
  next();
  next();
  assert.equal(status(),'1/2 · Речь 1/1');
  assert.equal(jobs[0].path,'/api/translation/dialogues');
  assert.deepEqual(jobs[0].body,{id:'book',page:1});
  $('#nextSheet').onclick();
  assert.ok(jobs[0].signal.aborted);
  $('#pageImage').onload();
  next();
  next();
  jobs[0].resolve(Response.json({dialogues:boxes}));
  await flush();
  assert.equal(status(),'1/2 · Речь 1/1');
  jobs[1].resolve(Response.json({dialogues:boxes}));
  await flush();
  assert.equal(status(),'1/2 · Речь 1/2');
  next();
  assert.equal(status(),'1/2 · Речь 2/2');
});

async function delayedSpeech(unchanged = false) {
  const boxes = [{x:.1,y:.04,w:.1,h:.05},{x:.24,y:.04,w:.1,h:.05}];
  const panels = () => [{x:0,y:0,w:1,h:.25},{x:0,y:.25,w:1,h:.75}];
  let respond;
  const options = {
    store:{has:()=>false,validateDialogues:boxes=>boxes},
    fetch:() => new Promise(resolve => { respond = resolve; })
  };
  const {$,window,advance,pending} = await openReader(panels,'panels','instant','true','true',null,null,options);
  // The local detector merges these words. For an unchanged target, start
  // with the same two independent detections as the delayed model result.
  window.DialogueDetector = {detect:() => unchanged ? boxes.map(box => ({...box,detected:true})) : boxes};
  window.resize();
  const pose = () => ({...$('#pageImage').style});
  const status = () => $('#frameStatus').textContent;
  async function deliver() {
    respond(Response.json({dialogues:boxes}));
    await flush();
    assert.equal(status(),'1/2 · Речь 1/2');
  }
  $('#nextPage').onclick();
  $('#nextPage').onclick();
  assert.equal(status(),unchanged ? '1/2 · Речь 1/2' : '1/2 · Речь 1/1');
  return {advance,pending,pose,deliver};
}

for (const elapsed of [80,240]) {
  test('late speech geometry moves from the painted view after '+elapsed+' ms',async () => {
    const {advance,pending,pose,deliver} = await delayedSpeech();
    advance(elapsed);
    const before = pose();
    assert.equal(pending.size,elapsed < 240 ? 1 : 0);
    await deliver();
    assert.deepEqual(pose(),before);
    assert.equal(pending.size,1);
    advance(0);
    assert.deepEqual(pose(),before);
    advance(80);
    const intermediate = pose();
    assert.notEqual(intermediate.transform,before.transform);
    advance(160);
    assert.equal(pending.size,0);
    assert.notEqual(pose().transform,intermediate.transform);
    const reference = await delayedSpeech(true);
    reference.advance(240);
    assert.deepEqual(pose(),reference.pose());
  });
}

test('a late close-up keeps the rendered crop height between its endpoints',async () => {
  const {advance,pose,deliver} = await delayedSpeech();
  function renderedHeight() {
    const {clipPath,transform} = pose();
    const [top,,bottom] = clipPath.match(/[\d.]+/g).map(Number);
    const scale = Number(transform.match(/scale\(([^)]+)\)/)[1]);
    return (640-top-bottom)*scale;
  }
  advance(240);
  const start = renderedHeight();
  await deliver();
  const heights = [start];
  for (let i=0;i<8;i++) {
    advance(30);
    heights.push(renderedHeight());
  }
  const end = heights.at(-1);
  assert.ok(end < start);
  for (let i=1;i<heights.length;i++) {
    assert.ok(heights[i] <= heights[i-1],JSON.stringify(heights));
  }
  assert.ok(Math.abs(heights[4]-(start+end)/2)<1e-6);
});

test('a late identical speech target keeps the original animation deadline',async () => {
  const {advance,pending,pose,deliver} = await delayedSpeech(true);
  advance(80);
  const before = pose();
  await deliver();
  assert.deepEqual(pose(),before);
  assert.equal(pending.size,1);
  advance(160);
  assert.equal(pending.size,0);
  assert.notEqual(pose().transform,before.transform);
  assert.equal(Number(pose().transform.match(/scale\(([^)]+)\)/)[1]),5.82);
});

test('leaving a speech crop across a panel edge retains its clip on the first frame',async () => {
  const {$,window,advance,pending} = await openReader(() => [
    {x:0,y:0,w:1,h:.25},{x:0,y:.25,w:1,h:.75}
  ],'panels','instant','true','true');
  window.DialogueDetector = {detect:() => [
    {x:.1,y:.21,w:.1,h:.07},{x:.34,y:.04,w:.1,h:.05}
  ]};
  window.resize();
  const pose = () => ({...$('#pageImage').style});
  const bottom = () => Number(pose().clipPath.match(/[\d.]+/g)[2]);
  $('#nextPage').onclick();
  $('#nextPage').onclick();
  advance(240);
  const first = pose();
  assert.equal(bottom(),440);
  $('#nextPage').onclick();
  advance(240);
  const second = pose();
  assert.equal(bottom(),425.6);
  $('#prevPage').onclick();
  advance(0);
  assert.deepEqual(pose(),second);
  advance(120);
  assert.ok(bottom()>425.6 && bottom()<440);
  advance(120);
  assert.deepEqual(pose(),first);
  assert.equal(pending.size,0);
});

test('live and saved dialogue geometry skip the red ISBN label without losing a real reply',async () => {
  const preview = new Uint8ClampedArray(1000*1500*4);
  for (let y=1200;y<1330;y++) for (let x=380;x<620;x++) {
    preview.set([239,36,32,255],4*(1000*y+x));
  }
  let x = 400;
  for (let i=0;i<30;i++) {
    const width = [2,6,2,4,2][i%5];
    for (let y=1225;y<1305;y++) preview.fill(0,4*(1000*y+x),4*(1000*y+x+width));
    x += width+[4,2,2,6][i%4];
  }
  const isbn = {x:.4,y:1210/1500,w:.19,h:12/1500};
  const reply = {x:.65,y:.8,w:.1,h:.02};
  for (const options of [
    {fetch:async () => Response.json({dialogues:[isbn]}),store:{validateDialogues:boxes=>boxes}},
    {offline:true,store:{pageDialogues:()=>[isbn]}},
    {offline:true,store:{translationDialogues:()=>[isbn,reply]}}
  ]) {
    const service = {detect:async () => ({panels:wholePage(),dialogues:[]})};
    const {$,window} = await openReader(null,'panels','instant','true','false',service,null,
      {...options,preview,deferLoad:true});
    window.DialogueDetector = require('../../src/analysis/dialogues.js');
    $('#pageImage').onload();
    await flush();
    window.resize();
    if (options.store.translationDialogues) {
      $('#nextPage').onclick();
      assert.equal($('#frameStatus').textContent,'1/1 · Речь 1/1');
    } else assert.equal($('#nextPage')['aria-label'],'Вперёд на страницу');
  }
});

test('late model boxes share one lettering raster and resize reuses even uncertain measurements',async () => {
  const service = deferredAnalysis();
  let respond;
  const options = {
    store:{has:()=>false,validateDialogues:boxes=>boxes},
    fetch:() => new Promise(resolve => { respond = resolve; })
  };
  const {window} = await openReader(null,'panels','instant','true','false',service,null,options);
  const samples = [];
  window.DialogueDetector = {letterHeight(pixels,box) {
    samples.push(pixels);
    return box.x < .2 ? .009 : undefined;
  }};
  const local = {x:.1,y:.1,w:.1,h:.05,letterHeight:.01};
  service.jobs[0].resolve({panels:pair(),dialogues:[local]});
  await flush();
  assert.equal(samples.length,0);
  respond(Response.json({dialogues:[{x:.05,y:.15,w:.2,h:.08},{x:.3,y:.1,w:.12,h:.05}]}));
  await flush();
  assert.equal(samples.length,2);
  assert.equal(samples[0],samples[1]);
  assert.equal(samples[0].height,1500);
  window.resize();
  assert.equal(samples.length,2);
});

test('async detection shows page immediately, queues only one step and ignores obsolete jobs',async () => {
  const service = deferredAnalysis();
  const {$} = await openReader(null,'panels','instant','false',undefined,service);
  assert.equal($('#paper').classList.contains('loading'),false);
  const status = $('#frameStatus');
  assert.equal(status.textContent,'');
  assert.equal(status.querySelector('use').href,'#scanPage');
  assert.equal(status['aria-label'],'Распознавание кадров');
  assert.equal(status.title,status['aria-label']);
  assert.equal(service.jobs[0].speech,false);
  $('#nextPage').onclick();
  $('#nextSheet').onclick();
  assert.equal(status.querySelector('use').href,'#loadPage');
  assert.equal(status['aria-label'],'Загрузка страницы');
  $('#pageImage').onload();
  assert.equal(service.jobs.length,2);
  assert.equal($('#nextPage').disabled,false);
  $('#nextPage').onclick();
  $('#nextPage').onclick();
  service.jobs[1].resolve({panels:pair()});
  await flush();
  assert.equal(status['aria-label'],undefined);
  assert.equal(status.title,undefined);
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
  service.jobs[0].resolve({panels:[]});
  await flush();
  assert.equal($('#reader').dataset.page,2);
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
});

test('sheets bypass loading and obsolete image callbacks, mode switches cancel analysis',async () => {
  const service = deferredAnalysis();
  const {$} = await openReader(null,'panels','instant',undefined,undefined,service);
  $('#nextSheet').onclick();
  const stale = $('#pageImage').onload;
  $('#prevSheet').onclick();
  stale();
  assert.equal(service.jobs.length,1);
  $('#nextPage').onclick();
  $('#pageImage').onload();
  service.jobs[1].resolve({panels:pair(),dialogues:[]});
  await flush();
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
  $('#nextSheet').onclick();
  $('#pageImage').onload();
  $('#readingMode').value = 'width';
  $('#readingMode').onchange();
  assert.equal(service.cancellations,1);
  service.jobs[2].resolve({panels:pair(),dialogues:[]});
  await flush();
  assert.equal($('#frameStatus').textContent,'');
  assert.equal($('#paper').classList.contains('wide'),true);
});

test('a queued single backward step still reads the previous page from its end',async () => {
  const service = deferredAnalysis();
  const {$} = await openReader(null,'panels','instant','false',undefined,service);
  $('#nextSheet').onclick();
  $('#pageImage').onload();
  service.jobs[1].resolve({panels:pair()});
  await flush();
  $('#prevPage').onclick();
  $('#prevPage').onclick();
  $('#pageImage').onload();
  service.jobs[2].resolve({panels:pair()});
  await flush();
  assert.equal($('#reader').dataset.page,1);
  assert.equal($('#frameStatus').textContent,'Кадр 2 из 2');
});

test('changing dialogue preference during analysis replaces job and keeps selected frame',async () => {
  const service = deferredAnalysis();
  const {$} = await openReader(null,'panels','instant',undefined,undefined,service);
  const control = $('#smartDialogues');
  assert.equal(service.jobs[0].speech,true);
  control.checked = false;
  control.onchange();
  assert.equal(service.jobs[1].speech,false);
  service.jobs[1].resolve({panels:pair()});
  await flush();
  $('#nextPage').onclick();
  control.checked = true;
  control.onchange();
  assert.equal(service.jobs[2].speech,true);
  service.jobs[2].resolve({panels:pair(),dialogues:[]});
  await flush();
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
  $('#nextSheet').onclick();
  $('#pageImage').onload();
  service.jobs[3].resolve(null);
  await flush();
  assert.equal($('#frameStatus').textContent,'');
});

test('worker polygons disambiguate tilted overlaps and give crossing speech to the lower scene',async () => {
  const service = deferredAnalysis();
  const {$,window} = await openReader(null,'panels','instant','true','false',service);
  const paper = $('#paper');
  paper.clientWidth = 180;
  paper.getBoundingClientRect = $('#pageImage').getBoundingClientRect = () =>
    ({left:0,top:0,width:180,height:640,bottom:640});
  const panels = [
    {x:0,y:0,w:.34,h:.78,polygon:[[0,0],[.34,0],[.22,.78],[0,.76]]},
    {x:.22,y:0,w:.78,h:.83,polygon:[[.34,0],[1,0],[1,.83],[.22,.78]]},
    {x:0,y:.71,w:1,h:.29,polygon:[[0,.76],[1,.83],[1,1],[0,1]]}
  ];
  service.jobs[0].resolve({panels,dialogues:[{x:.25,y:.73,w:.19,h:.08}]});
  await flush();
  window.resize();
  const tap = (x,y) => paper.onclick({clientX:x*180,clientY:185+y*270,target:{closest:()=>false}});
  const status = () => $('#frameStatus').textContent;
  tap(.29,.66);
  assert.equal(status(),'Кадр 2 из 3');
  $('#nextPage').onclick();
  assert.equal(status(),'Кадр 3 из 3');
  $('#nextPage').onclick();
  assert.equal(status(),'3/3 · Речь 1/1');
  const top = parseFloat($('#pageImage').style.clipPath.slice(6));
  assert.ok(top <= 185+.73*270);
  $('#nextPage').onclick();
  $('#nextPage').onclick();
  tap(.9,.78);
  assert.equal(status(),'Кадр 2 из 3');
});
const physicalBook = () => ({id:'sample',local:true,pages:3,page:1});
const layoutReply = panels => ({ok:true,json:async () => ({panels})});
const wholePage = () => [{x:0,y:0,w:1,h:1}];

test('layout requests use only the displayed physical page and skip reviewed pages and covers', async () => {
  const calls = [];
  const fetch = async (path,options) => { calls.push({path,options}); return layoutReply(pair()); };
  for (const settings of [
    {mode:'page'}, {mode:'width'}, {offline:true}, {book:{...physicalBook(),local:false}},
    {arc:{key:'story',books:[{...issueCover}]},book:{...physicalBook(),id:'book'}},
    {book:{...collection.book,page:5},edition:collection.edition}
  ]) {
    await openReader(pair,settings.mode,'instant','false',undefined,undefined,settings.arc,
      {book:physicalBook(),fetch,...settings});
  }
  assert.equal(calls.length,0);
  const {$} = await openReader(wholePage,'panels','instant','false',undefined,undefined,null,
    {book:physicalBook(),fetch});
  await flush();
  assert.equal(calls.length,1);
  const [{path,options}] = calls;
  assert.equal(path,'/api/jev/panels');
  assert.equal(options.method,'POST');
  assert.equal(options.headers['X-Panel'],'1');
  assert.deepEqual(JSON.parse(options.body),{id:'sample',page:1});
  assert.equal($('#nextPage')['aria-label'],'Первый кадр');
});

test('late layout never moves an active frame and is reused on the next visit', async () => {
  const calls = [];
  const fetch = (path,options) => new Promise(resolve => calls.push({options,resolve}));
  const {$} = await openReader(pair,'panels','instant','false',undefined,undefined,null,
    {book:physicalBook(),fetch});
  $('#nextPage').onclick();
  const transform = $('#pageImage').style.transform;
  calls[0].resolve(layoutReply(wholePage()));
  await flush();
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
  assert.equal($('#pageImage').style.transform,transform);
  $('#nextSheet').onclick();
  $('#pageImage').onload();
  $('#prevSheet').onclick();
  assert.equal(calls[1].options.signal.aborted,true);
  $('#pageImage').onload();
  calls[1].resolve(layoutReply(pair()));
  await flush();
  assert.equal(calls.length,2);
  assert.equal($('#nextPage')['aria-label'],'Вперёд на страницу');
});

test('a fast server response survives local worker completion and failed requests retain local frames',async () => {
  for (const [response,expected] of [
    [layoutReply(wholePage()),'Вперёд на страницу'],
    [layoutReply([{x:0,y:0,w:2,h:1}]),'Первый кадр'],
    [{ok:false,status:429},'Первый кадр']
  ]) {
    const service = deferredAnalysis();
    const {$} = await openReader(pair,'panels','instant','false',undefined,service,null,
      {book:physicalBook(),fetch:async () => response});
    await flush();
    service.jobs[0].resolve({panels:pair()});
    await flush();
    assert.equal($('#nextPage')['aria-label'],expected);
  }
});

test('downloaded geometry is used immediately offline without server or local segmentation',async () => {
  let calls = 0;
  const {$} = await openReader(()=>{calls++; return wholePage();},'panels','instant','false',undefined,undefined,null,{
    book:physicalBook(),offline:true,fetch:()=>calls++,
    store:{pagePanels:()=>pair(),panelTarget:()=>({token:'saved'})}
  });
  await flush();
  assert.equal(calls,0);
  assert.equal($('#nextPage')['aria-label'],'Первый кадр');
});

test('stored frames can be read before the dialogue worker returns',async () => {
  const service = deferredAnalysis();
  const {$} = await openReader(null,'panels','instant','true',undefined,service,null,{
    book:physicalBook(),offline:true,
    store:{pagePanels:()=>pair(),panelTarget:()=>({token:'saved'})}
  });
  $('#nextPage').onclick();
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
  service.jobs[0].resolve({panels:wholePage(),dialogues:[]});
  await flush();
  assert.equal($('#frameStatus').textContent,'Кадр 1 из 2');
});
