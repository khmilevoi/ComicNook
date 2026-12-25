const {test}=require('node:test');
const assert=require('node:assert/strict');
const {detect}=require('../src/panels.js');

function page(fill=250,width=300,height=450) {
  const data=new Uint8ClampedArray(width*height*4);
  function paint(x,y,w,h,v) {
    for(let i=y;i<y+h;i++) for(let j=x;j<x+w;j++) {
      const k=(i*width+j)*4;
      data[k]=data[k+1]=data[k+2]=typeof v==='function'?v(j,i):v;
      data[k+3]=255;
    }
  }
  paint(0,0,width,height,fill);
  return {paint,read:()=>detect({width,height,data})};
}

test('blank, full bleed and gradual sky have no confident cuts',()=>{
  for (const fill of [255,0,(x,y)=>(x*73+y*59)%256,(x,y)=>Math.floor(y/2)]) {
    assert.deepEqual(page(fill).read(),[{x:0,y:0,w:1,h:1}]);
  }
});

test('a ruled title under full-bleed art stays on one page unless there is a lower scene',()=>{
  const {paint,read}=page(255,800,615);
  const texture=(x,y)=>45+(x*37+y*53)%110;
  paint(0,0,800,211,texture);
  paint(444,309,312,1,205);
  for(let x=495;x<700;x+=15){
    paint(x,339,5,29,39);
    paint(x,339,11,4,39);
  }
  paint(444,398,312,1,229);
  assert.deepEqual(read(),[{x:0,y:0,w:1,h:1}]);

  // The same wide gap separates real artwork on a story page.
  paint(30,309,380,270,texture);
  const frames=read();
  assert.equal(frames.length,2);
  assert.ok(frames[0].h*615>=211 && frames[1].y*615<=309);
  assert.equal(frames[0].h,frames[1].y);
});

test('rows first, then independent columns for staggered panels',()=>{
  const {paint,read}=page();
  paint(10,10,86,136,68);
  paint(104,10,186,136,99);
  paint(10,154,280,142,120);
  paint(10,304,186,136,80);
  paint(204,304,86,136,95);
  const frames=read();
  assert.deepEqual(frames.map(f=>[f.x*300,f.y*450]),[[0,0],[100,0],[0,150],[0,300],[200,300]]);
  assert.ok(Math.abs(frames.reduce((sum,f)=>sum+f.w*f.h,0)-1)<1e-8);
});

test('black, white and colored gaps between tall and stacked panels',()=>{
  for(const fill of [4,248,172]){
    const {paint,read}=page(fill);
    paint(6,6,140,438,85);
    paint(154,6,140,215,100);
    paint(154,229,140,215,90);
    assert.deepEqual(read().map(f=>[f.x,f.y]),[[0,0],[.5,0],[.5,.5]]);
  }
});

test('lettering crosses the gutter',()=>{
  const {paint,read}=page(84);
  paint(0,220,300,10,248);
  for(let i=100;i<160;i+=5) paint(i,216,3,18,0);
  assert.equal(read().length,2);
});

test('angled ink dividers preserve both ends of a slanted panel',()=>{
  const {paint,read}=page(136);
  for(let x=0;x<300;x++) paint(x,200+Math.round(.1*x),1,3,7);
  const frames=read();
  assert.equal(frames.length,2);
  assert.ok(frames[0].h*450>=228);
  assert.ok(frames[1].y*450<=202);
});

// Coordinates in the reference page, with a second run at the reader's
// downsampled size. Use textured artwork to avoid artificial uniform dividers.
function referencePage(height, overlay) {
  const width=Math.round(587*height/903);
  const {paint,read}=page(255,width,height);
  function rect(x,y,w,h,fill) {
    const X=n=>Math.round(n*width/587), Y=n=>Math.round(n*height/903);
    paint(X(x),Y(y),X(x+w)-X(x),Y(y+h)-Y(y),fill);
  }
  function panel(x,y,w,h) {
    rect(x,y,w,h,8);
    rect(x+3,y+3,w-6,h-6,(i,j)=>55+((i*37+j*23)%145));
  }
  panel(22,24,544,154);
  panel(22,188,544,285);
  panel(22,484,179,396);
  panel(211,484,355,203);
  panel(211,697,355,183);
  if(overlay==='inset') {
    rect(29,116,153,245,255);
    panel(39,126,133,225);
  } else if(overlay==='caption') {
    rect(39,159,140,48,8);
    rect(41,161,136,44,255);
    for(let i=50;i<166;i+=6) {
      rect(i,170,3,9,16);
      rect(i,186,3,9,16);
    }
  }
  return read().map(({x,y,w,h})=>[x*587,y*903,(x+w)*587,(y+h)*903].map(Math.round));
}

function assertLayout(actual,expected) {
  assert.equal(actual.length,expected.length,JSON.stringify(actual));
  expected.forEach((box,i)=>{
    for(let edge=0;edge<4;edge++) {
      assert.ok(Math.abs(actual[i][edge]-box[edge])<=26,
        `panel ${i+1}: got ${actual[i]}, expected near ${box}`);
    }
  });
}

const top=[22,24,566,178], middle=[22,188,566,473];
const bottom=[[22,484,201,880],[211,484,566,687],[211,697,566,880]];

test('a bordered inset overlapping two wide panels is read between them',()=>{
  for(const height of [903,800]) {
    const frames=referencePage(height,'inset');
    assertLayout(frames,[top,[39,126,172,351],middle,...bottom]);
    // The full inset spans both underlying panels.
    assert.ok(frames[1][1]<frames[0][3] && frames[1][3]>frames[2][1]);
  }
});

test('asymmetric lower grid has no extra inset or cut through the tall panel',()=>{
  assertLayout(referencePage(800),[top,middle,...bottom]);
});

test('a short bordered caption across the gutter is not a separate panel',()=>{
  assertLayout(referencePage(800,'caption'),[top,middle,...bottom]);
});

test('strong vertical gutters keep six narrow portraits separate',()=>{
  const {paint,read}=page(255,520,800);
  paint(20,20,480,310,88);
  for(let i=0;i<6;i++) paint(20+i*80,340,72,320,85+i*8);
  paint(20,670,480,110,110);
  const frames=read();
  assert.equal(frames.length,8);
  for(let i=0;i<6;i++){
    const box=frames[i+1];
    const center=(60+80*i)/520;
    assert.ok(box.x<center && box.x+box.w>center);
    assert.ok(box.y<.5 && box.y+box.h>.8);
  }
});

test('a figure interrupting almost a third of a white gutter still allows a row cut',()=>{
  const {paint,read}=page(86);
  paint(0,218,300,14,252);
  paint(135,180,88,84,38);
  const frames=read();
  assert.equal(frames.length,2);
  assert.equal(frames[1].y,.5);
});

// The white background below the T looks like a continuation of the
// vertical gutter until the lower-right figure crosses it. A softened
// border can lose the thin dark ridge on the left side of the junction.
function lowerJunction(continues,edge) {
  const {paint,read}=page(255,520,800);
  const texture=(x,y)=>80+(x*31+y*11)%120;
  paint(20,19,480,191,texture);
  paint(20,216,480,184,texture);
  paint(20,406,321,204,texture);
  paint(20,610,321,2,80);
  paint(20,612,321,1,edge);
  paint(346,406,154,207,texture);
  paint(346,613,154,1,15);
  paint(367,614,133,167,texture);
  paint(330,686,78,95,texture);
  paint(94,662,114,119,texture);
  if(continues) paint(341,614,5,167,255);
  return read().map(({x,y,w,h})=>[x*520,y*800,(x+w)*520,(y+h)*800].map(Math.round));
}

test('a vertical gutter ending at a softened T leaves the entire bottom scene intact',()=>{
  for(const edge of [55,75]){
    const boxes=lowerJunction(false,edge);
    assert.equal(boxes.length,5,JSON.stringify(boxes));
    const [top,middle,left,right,bottom]=boxes;
    assert.deepEqual(top,[0,0,520,213]);
    assert.deepEqual(middle,[0,213,520,403]);
    assert.ok(left[2]>=341 && left[2]<=346 && right[0]>=341 && right[0]<=346);
    assert.ok(left[3]>=611 && left[3]<=615 && right[3]>=611 && right[3]<=615);
    assert.ok(bottom[1]>=611 && bottom[1]<=615);
    assert.equal(bottom[0],0);
    assert.equal(bottom[2],520);
    assert.equal(bottom[3],800);
  }
});

test('a vertical gutter continuing through the bottom artwork still divides the columns',()=>{
  for(const edge of [55,75]){
    const bottom=lowerJunction(true,edge).filter(box=>box[3]===800);
    assert.equal(bottom.length,2,JSON.stringify(bottom));
    assert.ok(bottom[0][2]>=341 && bottom[0][2]<=346);
    assert.ok(bottom[1][0]>=341 && bottom[1][0]<=346);
  }
});

// Page 133 has a tilted T junction. Two balloons cover most of the
// horizontal gutter. The negative control retains the snow ridge and text.
function mountainPage(height,dividers) {
  const width=Math.round(587*height/903);
  const balloons=[[287.5,709.5,137.5,45.5],[502.5,744,32.5,26]];
  return page((i,j)=>{
    const x=i*587/width,y=j*903/height;
    if(y>=664 && y<=770) for(const [cx,cy,rx,ry] of balloons) {
      const d=((x-cx)/rx)**2+((y-cy)/ry)**2;
      if(d<1) {
        if(d>.92) return 16;
        return d<.65 && j%13<8 && i%6<3 ? 30 : 252;
      }
    }
    const row=687+68*x/587, col=197-66*y/699;
    const grain=(i*17+j*11)%34;
    if(dividers) {
      if(Math.abs(y-row)<5 || y<row && Math.abs(x-col)<5) return 254;
      if(y>row) return 80+grain;
      if(x<col) return 115+grain;
    }
    const ridge=245+.7*Math.abs(x-381)+9*Math.sin(x/16);
    if(y<ridge) return 155+grain;
    if(y<ridge+16) return 248;
    return 65+grain;
  },width,height).read();
}

test('tilted T under speech balloons yields left, mountain, bottom in reading order',()=>{
  for(const height of [903,800]) {
    const frames=mountainPage(height,true);
    assert.equal(frames.length,3,JSON.stringify(frames));
    const joint=[131,702];
    const vertices=[
      [[0,0],[197,0],joint,[0,687]],
      [[197,0],[587,0],[587,755],joint],
      [[0,687],[587,755],[587,903],[0,903]]
    ];
    frames.forEach(({polygon},index)=>{
      assert.ok(polygon,`panel ${index+1} needs an angled clip`);
      for(const [x,y] of vertices[index]) {
        assert.ok(polygon.some(([u,v])=>Math.hypot(u*587-x,v*903-y)<16),
          `panel ${index+1} missing corner near ${x},${y}: ${JSON.stringify(polygon)}`);
      }
    });
  }
});

test('a snow ridge and overlaid speech balloons alone do not split the artwork',()=>{
  assert.deepEqual(mountainPage(800,false),[{x:0,y:0,w:1,h:1}]);
});
