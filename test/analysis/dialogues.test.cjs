const {test}=require('node:test');
const assert=require('node:assert/strict');
const {detect,letterHeight,barcodeLabel}=require('../../src/analysis/dialogues.js');

function page(){
  const width=500,height=780,data=new Uint8ClampedArray(width*height*4).fill(255);
  function rect(x,y,w,h){
    for(let i=y;i<y+h;i++) data.fill(0,(i*width+x)*4,(i*width+x+w)*4);
  }
  function line(x,y,n=10){
    for(let i=0;i<n;i++){
      rect(x+i*5,y,1,6);
      rect(x+i*5,y,3,1);
    }
  }
  return {rect,line,data,read:()=>detect({width,height,data})};
}

test('barcode labels exclude the ISBN and digits but keep nearby captions on the same line',()=>{
  for(const red of [true,false]){
    const {rect,line,data,read}=page();
    const pixels={width:500,height:780,data};
    if(red) for(let y=570;y<636;y++) for(let x=65;x<180;x++){
      data.set([245,38,33,255],4*(y*500+x));
    }
    // Alternate dark bars and gaps of one to four modules.
    let x=75;
    for(const [i,span] of [...'11132112221212214111132123111111321122212122141111321231111'].entries()){
      if(i%2===0) rect(x,584,Number(span),38);
      x+=Number(span);
    }
    line(77,576,17);
    line(77,624,17);
    line(186,576);
    const box=(left,top)=>({x:left/500,y:top/780,w:85/500,h:6/780});
    assert.ok(barcodeLabel(pixels,box(77,576)));
    assert.ok(barcodeLabel(pixels,box(77,624)));
    assert.ok(!barcodeLabel(pixels,box(186,576)));
    assert.ok(!barcodeLabel(pixels,box(77,475)));
    const boxes=read();
    assert.equal(boxes.length,1);
    assert.ok(boxes[0].x*500>175 && boxes[0].x*500<=186);
  }
});

test('a caption beside evenly spaced vertical hatching remains readable',()=>{
  const {rect,line,data,read}=page();
  line(75,76,17);
  for(let x=75;x<170;x+=4) rect(x,84,2,38);
  assert.ok(!barcodeLabel({width:500,height:780,data},{x:75/500,y:76/780,w:85/500,h:6/780}));
  assert.equal(read().length,1);
});

test('letter height follows the ink, independent of padding, line count and polarity',()=>{
  const {line,data,rect}=page();
  const raster={width:500,height:780,data};
  line(40,70);
  assert.equal(letterHeight(raster,{x:40/500,y:70/780,w:50/500,h:6/780}),6/780);
  line(45,79,8);
  line(42,88);
  // One oversized heading should not set the scale for the entire speech.
  for(let i=0;i<8;i++) rect(40+i*6,48,3,14);
  const box={x:.05,y:.05,w:.15,h:.1};
  assert.equal(letterHeight(raster,box),6/780);
  for(let i=0;i<data.length;i++) data[i]=255-data[i];
  assert.equal(letterHeight(raster,box),6/780);
});

test('an empty box, a caption border and isolated noise give no letter height',()=>{
  const {rect,data}=page();
  const raster={width:500,height:780,data};
  const box={x:0,y:0,w:.2,h:.1};
  assert.equal(letterHeight(raster,box),undefined);
  rect(4,4,90,2);
  rect(4,60,90,2);
  rect(4,4,2,58);
  rect(92,4,2,58);
  for(let i=0;i<10;i++) rect(10+i*5,25,1,1);
  assert.equal(letterHeight(raster,box),undefined);
});

test('rejects empty pages, isolated marks, and continuous art',()=>{
  const {rect,line,read}=page();
  assert.deepEqual(read(),[]);
  rect(0,0,500,200);
  line(20,250,3);
  rect(5,400,480,3);
  assert.deepEqual(read(),[]);
});

test('groups lettering by line and bubble in page coordinates',()=>{
  const {line,read}=page();
  line(40,70);
  line(45,79,8);
  line(200,70);
  line(42,180);
  const boxes=read();
  assert.equal(boxes.length,3);
  assert.ok(boxes[0].x*500<40 && boxes[0].y*780<70);
  assert.ok((boxes[0].y+boxes[0].h)*780>84);
  assert.ok(boxes[1].x*500>180);
  assert.ok(boxes[2].y*780>160);
});

test('clips margins at page edges',()=>{
  const {line,read}=page();
  line(1,1);
  line(449,773);
  const [first,last]=read();
  assert.equal(first.x,0);
  assert.equal(first.y,0);
  assert.equal(last.x+last.w,1);
  assert.equal(last.y+last.h,1);
});

test('light lettering survives dark and purple backgrounds, even beside regular text',()=>{
  const {rect,line,data,read}=page();
  rect(0,0,500,200);
  for(let y=70;y<103;y++) for(let x=200;x<260;x++){
    data.set([104,83,130,255],(y*500+x)*4);
  }
  for(const x of [40,205]){
    for(const y of [76,85]) for(let i=0;i<9;i++){
      const start=y*500+x+i*5;
      data.fill(255,start*4,(start+3)*4);
      for(let j=1;j<6;j++) data.fill(255,(start+j*500)*4,(start+j*500+1)*4);
    }
  }
  line(20,250);
  const boxes=read();
  assert.equal(boxes.length,3);
  for(const [x,y] of [[40,76],[205,76],[20,250]]){
    assert.ok(boxes.some(a=>a.x*500<=x && a.y*780<=y && (a.x+a.w)*500>=x+42));
  }
});

test('a caption beside metallic highlights and a striped plate yields only one speech region',()=>{
  const {line,data,read}=page();
  function fill(x,y,w,h,color) {
    for(let i=y;i<y+h;i++) for(let j=x;j<x+w;j++) data.set(color,(i*500+j)*4);
  }
  fill(220,280,130,180,[55,67,75,255]);
  fill(227,291,58,56,[170,0,95,255]);
  fill(228,292,56,54,[255,255,255,255]);
  for(let i=0;i<6;i++) line(232,293+i*9);

  // Only the first reflection is white; the others merely cross the
  // threshold for inverted lettering. The small plate has two dark bands.
  for(let i=0;i<5;i++){
    fill(298+i*6,331+(i%2),3,6,i===0 ? [255,255,255,255] : [176,183,190,255]);
  }
  for(let y=-8;y<=8;y++) for(let x=-8;x<=8;x++){
    if(x*x+y*y>64) continue;
    const stripe=Math.abs(y)>=2 && Math.abs(y)<=4 && x>=-5 && x<=5 && (x+5)%4<2;
    fill(337+x,338+y,1,1,stripe ? [78,98,106,255] : [176,195,190,255]);
  }
  const boxes=read();
  assert.equal(boxes.length,1);
  const [caption]=boxes;
  assert.ok(caption.x*500<=232 && caption.y*780<=293);
  assert.ok((caption.x+caption.w)*500>=280 && (caption.x+caption.w)*500<298);
  assert.ok((caption.y+caption.h)*780>=344);
});

test('tiny single words need a balloon and repeated strokes',()=>{
  const {rect,line,read}=page();
  for(const x of [40,110]){
    for(let y=-12;y<=12;y++){
      const edge=Math.round(15*Math.sqrt(1-y*y/144));
      rect(x-16,90+y,17-edge,1);
      rect(x+edge,90+y,17-edge,1);
    }
  }
  line(34,87,3);
  rect(34,87,13,1);
  rect(104,87,13,6);
  line(174,87,3);
  const boxes=read();
  assert.equal(boxes.length,1);
  assert.ok(boxes[0].x*500<34 && (boxes[0].x+boxes[0].w)*500>=47);
});

test('parallel hatching and reflections do not hide a genuine short caption',()=>{
  const {rect,line,read,data}=page();
  for(let i=0;i<12;i++){
    rect(160+i*5,70,2,7);
    for(let j=0;j<7;j++) rect(250+i*5+Math.floor(j/2),70+j,2,1);
  }
  // Two ranks of identical bars in a small enclosed plate.
  rect(330,65,58,1);
  rect(330,89,58,1);
  rect(330,65,1,25);
  rect(387,65,1,25);
  for(const y of [70,80]) for(let i=0;i<9;i++) rect(338+i*5,y,2,6);
  line(40,70,6);
  for(let i=0;i<2;i++){
    const boxes=read();
    assert.equal(boxes.length,1);
    assert.ok(boxes[0].x*500<40 && (boxes[0].x+boxes[0].w)*500>=67);
    for(let j=0;j<data.length;j++) data[j]=255-data[j];
  }
});

test('a row embedded in dense shading needs a clear baseline or another line',()=>{
  const {rect,line,read}=page();
  line(40,70);
  line(180,70);
  for(let i=0;i<10;i++) rect(182+i*5,76,2,1);
  rect(175,77,65,20);
  const boxes=read();
  assert.equal(boxes.length,1);
  assert.ok(boxes[0].x*500<40);
});

test('a short fused heading next to a confirmed dialogue remains visible',()=>{
  const {line,rect,read}=page();
  rect(55,61,17,6);
  line(40,70);
  line(45,79,8);
  const boxes=read();
  assert.equal(boxes.length,1);
  assert.ok(boxes[0].y*780<61);
});

test('a miniature caption and a two-line inset balloon survive page downsampling',()=>{
  const {rect,read}=page();
  rect(28,60,24,1);
  rect(28,70,24,1);
  rect(28,60,1,11);
  rect(51,60,1,11);
  for(let x=32;x<49;x+=3) rect(x,63,1,4);
  rect(32,63,16,1);
  for(let y=-7;y<=7;y++){
    const edge=Math.round(9*Math.sqrt(1-y*y/49));
    rect(100,90+y,11-edge,1);
    rect(110+edge,90+y,11-edge,1);
  }
  for(const x of [110,210]){
    rect(x-3,86,3,3);
    rect(x+1,86,3,3);
    rect(x-2,90,5,3);
  }
  const boxes=read();
  assert.equal(boxes.length,2);
  assert.ok(boxes[0].x*500<32 && (boxes[0].x+boxes[0].w)*500>=48);
  assert.ok(boxes[1].x*500<107 && (boxes[1].x+boxes[1].w)*500>=114);
});

test('dense multiline words need repeated strokes, not solid bars',()=>{
  const {rect,read}=page();
  for(const x of [45,74,245,274]){
    for(const y of [65,79,93]){
      rect(x,y,26,x>200 ? 11 : 1);
      if(x<200) for(let j=0;j<26;j+=3) rect(x+j,y,1,11);
    }
  }
  const boxes=read();
  assert.equal(boxes.length,1);
  assert.ok(boxes[0].x*500<45 && (boxes[0].y+boxes[0].h)*780>=104);
});

test('a fused reply beside two short lines needs a shared balloon',()=>{
  const {rect,line,data,read}=page();
  rect(25,55,70,34);
  for(let y=60;y<=82;y++){
    const left=y<=78 ? 30 : 49;
    const right=y<66 ? 52 : 87;
    data.fill(255,(y*500+left)*4,(y*500+right)*4);
  }
  for(const x of [35,135]){
    line(x,62,3);
    line(x,70,3);
    line(x+19,72,5);
    rect(x+19,72,23,1);
  }
  const boxes=read().sort((a,b)=>a.x-b.x);
  assert.equal(boxes.length,2);
  assert.ok((boxes[0].x+boxes[0].w)*500>=77);
  assert.ok((boxes[1].x+boxes[1].w)*500<170);
});

test('enclosed captions recover fused words but reject plain shapes',()=>{
  const {rect,read}=page();

  // Draw only the edges so the interior remains light.
  function frame(x,y) {
    rect(x,y,54,1);
    rect(x,y+33,54,1);
    rect(x,y,1,34);
    rect(x+53,y,1,34);
  }
  frame(30,60);
  frame(150,90);
  frame(230,110);
  rect(238,120,31,9);
  for(const [x,y] of [[48,64],[37,73],[41,82]]){
    const w=x===48 ? 16 : 31;
    rect(x,y,w,1);
    for(let i=0;i<w;i+=3) rect(x+i,y,1,6);
  }
  const boxes=read();
  assert.equal(boxes.length,1);
  assert.ok(boxes[0].x*500<32 && boxes[0].y*780<64);
  assert.ok((boxes[0].y+boxes[0].h)*780>=88);
});


test('two short coloured words require a surrounding balloon and distinct glyphs',()=>{
  const width=500,height=780,data=new Uint8ClampedArray(width*height*4).fill(255);
  function paint(x,y,color){ data.set([...color,255],(y*width+x)*4); }
  function bubble(cx,outline,glyphs,second) {
    for(let y=-15;y<=15;y++) for(let x=-15;x<=15;x++){
      const radius=Math.hypot(x,y);
      if(outline && radius>=13 && radius<15) paint(cx+x,120+y,[20,20,20]);
      const first=y>=-7 && y<=-2 && Math.abs(x)<=8 && (!glyphs || Math.abs(x)>1);
      const last=second && y>=1 && y<=6 && Math.abs(x)<=5;
      if(first || last) paint(cx+x,120+y,[152,60,55]);
    }
  }
  bubble(60,true,true,true);
  bubble(140,false,true,true);
  bubble(220,true,false,true);
  bubble(300,true,true,false);
  const boxes=detect({width,height,data});
  assert.equal(boxes.length,1);
  assert.ok(boxes[0].x*width<52 && (boxes[0].x+boxes[0].w)*width>68);
  assert.ok(boxes[0].y*height<113 && (boxes[0].y+boxes[0].h)*height>126);
});
