const test = require('node:test');
const assert = require('node:assert/strict');
const {blockOrder,readingPlan} = require('../../translation/reading-order.js');
const {readingSteps} = require('../../src/reader/zoom.js');

const page = {pageWidth:1000,pageHeight:1000,width:390,height:844,panels:[{x:0,y:0,w:1,h:1}]};
function balloon(id,x,y) {
  const bubble = {x,y,w:.15,h:.1};
  return {id,x:x+.02,y:y+.02,w:.11,h:.06,bubble,detected:true};
}

function compare(input,expected) {
  const dialogues = input.dialogues;
  const ids = blockOrder(input).map(i=>dialogues[i].id);
  assert.deepEqual(ids,expected);
  const views = readingSteps(input).filter(step=>step.text);
  assert.deepEqual(views.flatMap(({text})=>(text.members ?? [text]).map(part=>part.id)),ids);
  return views;
}

// Два светлых облачка на тёмном фоне. В одном варианте между ними
// сохраняется чёрная линия, в другом она прервана светлым перешейком.
function raster(size,channels,joined) {
  const data = new Uint8Array(size*size*channels);
  for (let y=0;y<size;y++) for (let x=0;x<size;x++) {
    const dx = (x/size-.175)/.075, dy = Math.abs(y/size-.2);
    if (dx**2+((dy-.05)/.045)**2<1 || (joined && dy<.025 && Math.abs(dx)<.3)) {
      data.fill(255,(y*size+x)*channels,(y*size+x+1)*channels);
    }
  }
  return {width:size,height:size,data};
}

test('граница и перемычка различаются при одинаковых прямоугольниках в читалке и переводе',()=>{
  const a=balloon('a',.1,.1), b=balloon('b',.1,.2), c=balloon('c',.5,.11);
  for (const size of [500,1000]) for (const joined of [false,true]) {
    const expected = joined ? ['a','b','c'] : ['a','c','b'];
    const dialogues = [c,b,a].map(box=>({...box,letterHeight:.006}));
    const gray = raster(size,1,joined);
    const rgba = raster(size,4,joined);
    const views = compare({...page,dialogues,pixels:()=>rgba},expected);
    assert.deepEqual(blockOrder({...page,dialogues,pixels:gray}).map(i=>dialogues[i].id),expected);
    assert.equal(views.length,joined ? 2 : 3);
    // У старых данных поля текста могут совпадать с границами облачка.
    compare({...page,dialogues:dialogues.map(box=>({...box,...box.bubble})),pixels:gray},expected);
  }
});

test('общий контур остаётся одним шагом с несколькими исходными индексами',()=>{
  const first = {...balloon('a',.1,.1),h:.02};
  const last = {...first,id:'b',y:.16,bubble:{...first.bubble}};
  const right = balloon('c',.6,.09);
  const dialogues = [last,right,first];
  const input = {...page,dialogues};
  assert.deepEqual(blockOrder(input),[2,0,1]);
  assert.deepEqual(readingPlan(input)[0].map(entry=>entry.indices),[[2,0],[1]]);
  assert.equal(readingSteps(input).filter(step=>step.text).length,2);
  assert.deepEqual(blockOrder({...input,reviewed:[right,first.bubble]}),[1,2,0]);
  assert.deepEqual(blockOrder({...input,reviewed:[last,right,first]}),[0,1,2]);
  assert.equal(first.h,.02);
});

test('перемычка удерживает реплику вместе при небольшом зазоре и соседней колонке',()=>{
  const dialogues = [
    balloon('d',.5,.21),balloon('b',.1,.204),balloon('c',.5,.11),balloon('a',.1,.1),
  ];
  compare({...page,dialogues},['a','c','b','d']);
  compare({...page,dialogues,pixels:raster(500,1,true)},['a','b','c','d']);
  compare({...page,dialogues,pixels:raster(500,4,false)},['a','c','b','d']);
});

test('повторяющиеся блоки без контура сохраняют отдельные индексы',()=>{
  const box = balloon('a',.1,.1);
  const caption = {...box.bubble,detected:true};
  assert.deepEqual(blockOrder({dialogues:[box,caption,caption]}).sort(),[0,1,2]);
});

test('ровно половина перекрытия сохраняется при переносе разметки на пиксель',()=>{
  for (const shift of [0,1,7,23]) {
    const rect = (x,y)=>({x:(x+shift)/1000,y:y/1000,w:.1,h:.1});
    const boxes = [[117,100],[167,200],[517,110]].map(([x,y],id)=>({
      id,...rect(x+10,y+10),w:.08,h:.08,bubble:rect(x,y),detected:true,
    }));
    compare({...page,dialogues:boxes},[0,1,2]);
    const dialogues = [rect(117,100),rect(517,200)];
    const reviewed = [dialogues[1],rect(167,100)];
    assert.deepEqual(blockOrder({dialogues,reviewed}),[1,0]);
  }
});

test('подписи, нерегулярные кадры и перестановка кадров задают тот же порядок до зума',()=>{
  const panels = [{x:.55,y:.2,w:.45,h:.8},{x:0,y:.2,w:.45,h:.8}];
  const outside = {x:.15,y:.08,w:.1,h:.05,id:'intro',detected:true};
  const dialogues = [balloon('top',.15,.22),outside,balloon('right',.7,.7),balloon('end',.16,.65)];
  compare({...page,panels,dialogues},['right','intro','top','end']);
  compare({...page,panels:[...panels].reverse(),dialogues},['intro','top','end','right']);
  for (const frames of [undefined,[]]) {
    compare({...page,panels:frames,dialogues},['intro','top','end','right']);
  }
  assert.deepEqual(readingSteps({...page,panels:[],editorial:true,dialogues:[]}),[]);
});

test('ручной порядок сохраняется между кадрами и не зависит от высоты букв',()=>{
  const panels = [{x:0,y:0,w:.5,h:1},{x:.5,y:0,w:.5,h:1}];
  const dialogues = [balloon('left',.1,.2),balloon('right',.7,.5)];
  const reviewed = [...dialogues].reverse();
  assert.deepEqual(blockOrder({panels,dialogues,reviewed}),[1,0]);
  const manual = dialogues.map((box,i)=>({...box,readingIndex:1-i,letterHeight:.002}));
  compare({...page,panels,dialogues:manual,editorial:true},['right','left']);
});

test('проверенные кадры без ручного порядка сохраняют общее правило на стыке',()=>{
  const panels = [0,.5].map(y=>({x:0,y,w:1,h:.5}));
  const dialogues = [
    balloon('a',.1,.42),balloon('b',.1,.52),balloon('c',.6,.43),
  ].map(box=>({...box,letterHeight:.004}));
  const input = {...page,panels,dialogues};
  assert.deepEqual(blockOrder(input),[2,0,1]);
  compare({...input,editorial:true},['c','a','b']);
});
