const {scriptSource} = require('../tools/script-source.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {runInNewContext} = require('node:vm');
const reader = ['bubbles','zoom','reader'].map(scriptSource).join('\n');

async function openReader(detect, mode = 'panels', movement, dialogues, dialogueMotion, service, arc, options = {}) {
  const elements = {};
  function element() {
    const classes = new Set();
    return {
      style:{},dataset:{},clientWidth:320,clientHeight:640,
      setAttribute(name,value){this[name] = value;},
      removeAttribute(name){delete this[name];},
      replaceChildren(child){this.firstChild = child; this.textContent = '';},
      classList:{
        add:c => classes.add(c), remove:c => classes.delete(c), contains:c => classes.has(c),
        toggle:(c,on) => on ? classes.add(c) : classes.delete(c)
      },
      focus(){}, addEventListener(name,fn){ this[name] = fn; },
      replaceWith(next){ elements['#pageImage'] = next; }
    };
  }
  const $ = id => elements[id] ||= element();
  const pending = new Map(), timers = new Map(), preference = {matches:false};
  let id = 0, now = 1;
  const window = {...element(),PanelAnalysis:service,PanelDetector:{detect},matchMedia:()=>preference,
    fetch:options.fetch,PanelOffline:options.store,
    getComputedStyle:()=>({backgroundColor:'#090909'}),
    setTimeout(fn){ timers.set(++id,fn); return id; },
    clearTimeout(key){ timers.delete(key); },
    requestAnimationFrame(fn){ pending.set(++id,fn); return id; },
    cancelAnimationFrame(key){ pending.delete(key); }
  };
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
  const location = {hash:arc ? '#read/book/1' : '#read/book'};
  const localBooks = [{id:'book',page:1,pages:2}];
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
    $('#readerChapters').querySelector = $;
  }
  runInNewContext(reader,{
    AbortController,AbortSignal,
    icon:id => ({id}),
    $,window,localStorage,location,history,navigator:{connection:{saveData:true}},
    document:{body:element(),querySelector:()=>null,createElement:()=>({
      ...element(),remove(){this.removed=true;},
      getContext:()=>({fillRect(){},scale(){},translate(){},rect(){},clip(){},drawImage(){},getImageData:(x,y,width,height)=>({width,height})})
    })},
    Image:class {constructor(){Object.assign(this,element(),{naturalWidth:1000,naturalHeight:1500});}},
    localBooks,chaptersByBook,
    bestCopy:id=>copies.get(id),shelfRecord:issue=>({...issue}),
    rememberIssue(issue){ arc.books.find(book => book.id === issue.id).read = issue.read; },
    render(){}, persist(){}, performance:{now:()=>now}
  });
  await new Promise(resolve => setImmediate(resolve));
  if (!options.deferLoad) $('#pageImage').onload();
  return {$,window,localStorage,advance,pending,preference,localBooks,timers};
}

const pair = () => [{x:0,y:0,w:.5,h:.5},{x:.5,y:0,w:.5,h:.5}];

test('arc count updates only after the last page loads',async () => {
  const arc = {key:'local:story',books:[{id:'one'},{id:'two',read:true}]};
  const {$} = await openReader(pair,'page','instant',undefined,undefined,undefined,arc);
  assert.equal($('small').textContent,'Стр. 1 из 2 · Арка 1 из 2');
  $('#nextPage').onclick();
  assert.equal($('small').textContent,'Стр. 2 из 2 · Арка 1 из 2');
  $('#pageImage').onload();
  assert.equal($('small').textContent,'Стр. 2 из 2 · Арка 2 из 2');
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

test('async detection shows page immediately, queues only one step and ignores obsolete jobs',async () => {
  const service = deferredAnalysis();
  const {$} = await openReader(null,'panels','instant','false',undefined,service);
  assert.equal($('#paper').classList.contains('loading'),false);
  const status = $('#frameStatus');
  assert.equal(status.textContent,'');
  assert.equal(status.firstChild.id,'scanPage');
  assert.equal(status['aria-label'],'Распознавание кадров');
  assert.equal(status.title,status['aria-label']);
  assert.equal(service.jobs[0].speech,false);
  $('#nextPage').onclick();
  $('#nextSheet').onclick();
  assert.equal(status.firstChild.id,'loadPage');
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
