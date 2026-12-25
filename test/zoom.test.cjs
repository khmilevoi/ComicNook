const test = require('node:test');
const assert = require('node:assert/strict');
const {readingSteps,correspondingStep} = require('../src/zoom.js');

const viewport = {width:400,height:800,pageWidth:1000,pageHeight:1500};

test('one small line on a full page gets a stop, a large free title does not',() => {
  const panels = [{x:0,y:0,w:1,h:1}];
  const line = {x:.08,y:.28,w:.11,h:.03,detected:true};
  const title = {x:.2,y:.6,w:.55,h:.08,detected:true};
  for (const dialogues of [[line],[line,title]]) {
    const views = readingSteps({...viewport,panels,dialogues}).filter(view => view.speech);
    assert.deepEqual(views.map(view => view.text),[line]);
  }
});

test('one stop per balloon and late insertions preserve the current text',() => {
  const panels = [{x:0,y:0,w:1,h:.25},{x:0,y:.25,w:1,h:.75}];
  const bubble = {x:.4,y:.03,w:.15,h:.15};
  const first = {x:.43,y:.05,w:.07,h:.03,bubble,detected:true};
  const second = {...first,y:.11,bubble:{...bubble}};
  const old = readingSteps({...viewport,panels,dialogues:[first,second]});
  const speech = old.filter(step => step.speech);
  assert.equal(speech.length,1);
  assert.equal(first.h,.03);
  const earlier = {x:.08,y:.04,w:.1,h:.04,detected:true};
  const steps = readingSteps({...viewport,panels,dialogues:[earlier,first,second]});
  assert.equal(steps[correspondingStep(steps,speech[0])].speech,2);
});

test('successive balloons at a corner get different views without clipping',() => {
  const panels = [{x:0,y:0,w:1,h:.25},{x:0,y:.25,w:1,h:.75}];
  const dialogues = [.01,.06].map(y => ({x:.02,y,w:.06,h:.035,detected:true}));
  const views = readingSteps({...viewport,panels,dialogues}).filter(step=>step.speech);
  assert.equal(views.length,2);
  assert.ok(views[1].y+views[1].h/2 > views[0].y+views[0].h/2);
  for (const {x,y,w,h,text} of views) {
    assert.ok(x<=text.x && y<=text.y && x+w>=text.x+text.w && y+h>=text.y+text.h);
  }
});

test('guided reading follows rows and separates neighbouring detected balloons',() => {
  const panels = [{x:0,y:0,w:1,h:.25},{x:0,y:.25,w:1,h:.75}];
  const dialogues = [
    {x:.44,y:.02,w:.1,h:.05,detected:true},
    {x:.05,y:.17,w:.1,h:.05,detected:true},
    {x:.31,y:.03,w:.1,h:.05,detected:true},
  ];
  const steps = readingSteps({...viewport,panels,dialogues});
  const views = steps.filter(view => view.speech);
  assert.deepEqual(views.map(view => view.speech),[1,2,3]);
  assert.ok(views[0].x < views[1].x && views[2].x < views[0].x);
  assert.equal(steps[5].end,true);
  assert.equal(steps[6].index,1);
});

test('small lettering triggers a zoom that includes the full balloon across a panel edge',() => {
  const panels = [{x:0,y:0,w:.5,h:.5},{x:.5,y:0,w:.5,h:.5}];
  const bubble = {x:.31,y:.15,w:.24,h:.18};
  const dialogues = [{x:.4,y:.2,w:.05,h:.04,bubble,detected:true}];
  const steps = readingSteps({...viewport,panels,dialogues});
  const view = steps.find(step => step.speech);
  assert.equal(view.index,0);
  assert.ok(view.x <= bubble.x && view.y <= bubble.y);
  assert.ok(view.x+view.w >= bubble.x+bubble.w && view.y+view.h >= bubble.y+bubble.h);
  assert.equal(steps.find(step => step.end).w,.5);
  const large = readingSteps({...viewport,panels,dialogues,width:1200,height:2400});
  assert.ok(!large.some(step => step.speech));
});
