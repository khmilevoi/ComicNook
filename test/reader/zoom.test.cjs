const test = require('node:test');
const assert = require('node:assert/strict');
const {readingSteps,correspondingStep,panelAt} = require('../../src/reader/zoom.js');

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

test('confirmed captions outside narrow frames stay whole and restore the original frame',() => {
  const panels = [{x:.1,y:.2,w:.2,h:.4},{x:.7,y:.2,w:.2,h:.4}];
  const above = {x:.08,y:.08,w:.18,h:.04,supplemental:true};
  const below = {x:.6,y:.7,w:.36,h:.05,detected:true,letterHeight:.03};
  const inside = {x:.72,y:.3,w:.07,h:.04,detected:true,letterHeight:.005};
  const steps = readingSteps({...viewport,panels,dialogues:[below,inside,above]});
  const speech = steps.filter(step=>step.speech);
  assert.deepEqual(speech.map(step=>step.text),[above,inside,below]);
  assert.deepEqual(speech.map(step=>step.index),[0,1,1]);
  for (const view of speech) {
    const {x,y,w,h} = view.text;
    for (const rect of [view,view.bounds]) {
      assert.ok(rect.x<=x && rect.y<=y && rect.x+rect.w>=x+w && rect.y+rect.h>=y+h);
    }
  }
  assert.deepEqual(steps.filter(step=>step.end),panels.map((p,index)=>({...p,index,end:true})));
  assert.equal(panelAt(panels,.78,.725),-1);
});

test('empty margins, titles and polygon layouts do not gain speculative stops',() => {
  const panels = [{x:.1,y:.2,w:.2,h:.4},{x:.7,y:.2,w:.2,h:.4}];
  const box = {x:.08,y:.08,w:.18,h:.04};
  const title = {...box,w:.55,detected:true};
  const label = {...box,detected:true};
  const polygon = [[.1,.2],[.3,.2],[.3,.6],[.1,.6]];
  for (const [frames,dialogues] of [
    [panels,[box,title,{...label,h:.19}]],
    [[panels[0]],[label]],
    [[{...panels[0],polygon},panels[1]],[label]]
  ]) {
    const steps = readingSteps({...viewport,panels:frames,dialogues});
    assert.ok(!steps.some(step=>step.speech));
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

// Synthetic balloon rectangles in reading order, measured on a 587 × 900 page.
function checkBalloonOrder(rectangles) {
  const pageWidth = 587, pageHeight = 900;
  const panels = [
    {x:0,y:0,w:1,h:500/pageHeight},
    {x:0,y:500/pageHeight,w:1,h:270/pageHeight},
    {x:0,y:770/pageHeight,w:1,h:130/pageHeight},
  ];
  const expected = rectangles.map(([x,y,w,h],i) => ({
    x:x/pageWidth,y:y/pageHeight,w:w/pageWidth,h:h/pageHeight,detected:true,id:i+1,
  }));
  const steps = readingSteps({...viewport,pageWidth,pageHeight,panels,dialogues:[...expected].reverse()});
  const frame = steps.filter(step => step.index === 1);
  assert.deepEqual(frame.map(step => step.text?.id ?? (step.end ? 'end' : 'start')),
    ['start',...expected.map(box => box.id),'end']);
}

test('four staggered balloons across a wide frame read left to right',() => {
  checkBalloonOrder([[57,528,67,36],[235,524,131,55],[351,537,98,58],[442,528,92,63]]);
});

test('finish a stack on the left before the isolated balloon on the right',() => {
  checkBalloonOrder([[92,556,75,35],[68,588,102,72],[54,653,62,40],[107,682,49,36],[446,663,91,53]]);
});

test('three closely spaced balloons follow the dip in the middle',() => {
  checkBalloonOrder([[346,560,64,44],[397,588,51,39],[432,570,41,29]]);
});

test('two aligned rows remain separate despite vertical overlap',() => {
  checkBalloonOrder([[60,560,80,40],[350,560,80,40],[60,590,80,40],[350,590,80,40]]);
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

test('panel scale and letter height determine which lines need a close-up',() => {
  const panels = [{x:0,y:0,w:1,h:1}];
  const short = {x:.1,y:.1,w:.1,h:.04,detected:true,letterHeight:.02};
  const small = {...short,y:.3,w:.4,h:.13,letterHeight:.012};
  const views = (width,dialogues) =>
    readingSteps({...viewport,width,panels,dialogues}).filter(step => step.speech);
  assert.equal(views(400,[short]).length,0);
  assert.equal(views(400,[small]).length,1);
  assert.deepEqual(views(400,[short,small]).map(step => step.text.y),[small.y]);
  assert.equal(views(300,[short]).length,1);
});

test('a shared balloon retains the smaller letter height in either OCR order',() => {
  const panels = [{x:0,y:0,w:1,h:1}];
  const bubble = {x:.1,y:.1,w:.35,h:.2};
  const large = {x:.15,y:.12,w:.25,h:.06,bubble,detected:true,letterHeight:.02};
  const small = {...large,y:.22,letterHeight:.012,bubble:{...bubble}};
  for (const dialogues of [[large,small],[small,large]]) {
    const views = readingSteps({...viewport,panels,dialogues}).filter(step => step.speech);
    assert.equal(views.length,1);
    assert.equal(views[0].text.letterHeight,small.letterHeight);
    assert.equal(views[0].text.y,large.y);
    assert.equal(large.letterHeight,.02);
  }
});

test('large letters crossing a panel edge still get a complete view',() => {
  const panels = [{x:0,y:0,w:.5,h:.5},{x:.5,y:0,w:.5,h:.5}];
  const text = {x:.4,y:.1,w:.18,h:.15,detected:true,letterHeight:.02};
  const steps = readingSteps({...viewport,panels,dialogues:[text]});
  const view = steps.find(step => step.speech);
  assert.equal(view.index,0);
  assert.ok(view.x<=text.x && view.x+view.w>=text.x+text.w);
});

function boundaryOrder(gap,stopCount) {
  const panels = [{x:0,y:0,w:.5,h:.4},{x:.5,y:0,w:.5,h:.4}];
  const dialogues = [
    ['first',.44,.04,.09,.06],
    ['second',.455,.095+gap,.12,.05],
    ['third',.45,.14+gap,.13,.045],
    ['right',.81,.045,.1,.04],
  ].map(([id,x,y,w,h]) => ({
    id,x:x+.01,y:y+.005,w:w-.02,h:h-.01,bubble:{x,y,w,h},detected:true,letterHeight:.007,
  }));
  const steps = readingSteps({...viewport,panels,dialogues:dialogues.reverse()});
  const views = steps.filter(step => step.speech);
  assert.equal(views.length,stopCount);
  return views.flatMap(step => (step.text.members ?? [step.text]).map(box => [step.index,box.id]));
}

test('a connected stack crossing the gutter stays with its first balloon',() => {
  assert.deepEqual(boundaryOrder(0,2),[[0,'first'],[0,'second'],[0,'third'],[1,'right']]);
});

test('separate balloons across the same gutter keep their own panels',() => {
  assert.deepEqual(boundaryOrder(.05,3),[[0,'first'],[1,'right'],[1,'second'],[1,'third']]);
});

function speechBox(id,x,y,w,h,letterHeight) {
  return {id,x:x+.01,y:y+.005,w:w-.02,h:h-.01,bubble:{x,y,w,h},detected:true,letterHeight};
}

function stackedViews(dialogues,height=800) {
  const panels = [{x:0,y:0,w:.5,h:.37},{x:.5,y:0,w:.5,h:.37}];
  return readingSteps({...viewport,height,panels,dialogues}).filter(step => step.speech);
}

test('a wide connected speech finishes before its top-right reply and neighbours',() => {
  const dialogues = [
    speechBox(1,.03,.05,.38,.06,.003),
    speechBox(2,.05,.105,.23,.09,.003),
    speechBox(3,.14,.19,.19,.065,.003),
    speechBox(4,.54,.046,.16,.09,.003),
    speechBox(5,.78,.05,.13,.06,.003),
  ];
  const panels = [{x:0,y:0,w:1,h:.36},{x:0,y:.36,w:1,h:.64}];
  const order = () => readingSteps({...viewport,panels,dialogues:[...dialogues].reverse()})
    .filter(s => s.text).flatMap(({text}) => (text.members || [text]).map(part => part.id));
  assert.deepEqual(order(),[1,2,3,4,5]);
  // A continuation below the reply indicates another column.
  dialogues.push(speechBox(6,.54,.19,.16,.07,.003));
  assert.deepEqual(order(),[1,4,5,2,3,6]);
  dialogues.pop();
  dialogues[2] = speechBox(3,.14,.25,.19,.065,.003);
  assert.deepEqual(order(),[1,4,5,2,3]);
});

test('three touching lobes share one readable close-up in the right panel',() => {
  const dialogues = [
    speechBox(1,.68,.23,.12,.05,.008),
    speechBox(2,.68,.275,.10,.03,.007),
    speechBox(3,.70,.30,.12,.04,.008),
  ];
  const views = stackedViews([...dialogues].reverse());
  assert.equal(views.length,1);
  const view = views[0];
  assert.equal(view.index,1);
  assert.deepEqual(view.text.members,dialogues);
  assert.equal(view.text.letterHeight,.007);
  for (const {bubble} of dialogues) {
    for (const rect of [view,view.text.bubble]) {
      assert.ok(rect.x <= bubble.x && rect.y <= bubble.y);
      assert.ok(rect.x+rect.w >= bubble.x+bubble.w && rect.y+rect.h >= bubble.y+bubble.h);
    }
  }
  const short = stackedViews(dialogues,75);
  assert.equal(short.length,3);
  for (const step of short) assert.equal(correspondingStep(views,step),0);
  assert.equal(correspondingStep(short,view),0);
});

test('keep individual stops if the combined text is too small or unmeasured',() => {
  for (const height of [.001,undefined]) {
    const upper = speechBox(1,.68,.23,.12,.05,.008);
    const lower = speechBox(2,.68,.275,.12,.05,height);
    assert.deepEqual(stackedViews([upper,lower]).map(step => step.text.id),[1,2]);
  }
});

test('separate close-ups for a gap or insufficient horizontal overlap',() => {
  const upper = speechBox(1,.68,.23,.12,.05,.008);
  for (const lower of [speechBox(2,.68,.281,.12,.05,.008),speechBox(2,.75,.275,.12,.05,.008)]) {
    assert.deepEqual(stackedViews([upper,lower]).map(step => step.text.id),[1,2]);
  }
});

test('a stack almost as tall as the panel retains both individual close-ups',() => {
  const panels = [{x:0,y:0,w:.5,h:.65},{x:.5,y:0,w:.5,h:.65}];
  const dialogues = [speechBox(1,.68,.03,.12,.29,.008),speechBox(2,.68,.31,.12,.29,.008)];
  const views = readingSteps({...viewport,panels,dialogues}).filter(step => step.speech);
  assert.deepEqual(views.map(step => step.text.id),[1,2]);
});

// Two side-by-side balloons cross the horizontal rule. Only the one
// on the right touches the continuation entirely inside the next panel.
function rowExchange() {
  const outlines = [[498,809,670,956],[662,831,922,989],[722,989,883,1104]];
  return [[.2565,.2687,.076,.0412],[.338,.2788,.1177,.0425],[.3722,.3246,.0639,.0321]]
    .map(([x,y,w,h],i) => {
      const [l,t,r,b] = outlines[i];
      const bubble = {x:l/1988,y:t/3056,w:(r-l)/1988,h:(b-t)/3056};
      return {id:i+2,x,y,w,h,bubble,detected:true,letterHeight:11/1500};
    });
}

function rowViews(dialogues) {
  const panels = [{x:0,y:0,w:1,h:.305},{x:0,y:.305,w:1,h:.205}];
  return readingSteps({width:360,height:592,pageWidth:1988,pageHeight:3056,panels,
    dialogues:[...dialogues].reverse()}).filter(step => step.speech);
}

test('a connected exchange across a horizontal rule reads together in the lower panel',() => {
  const dialogues = rowExchange();
  const views = rowViews(dialogues);
  assert.deepEqual(views.map(view => view.index),[1]);
  const [view] = views;
  assert.deepEqual(view.text.members.map(part => part.id),[2,3,4]);
  for (const {bubble} of dialogues) {
    assert.ok(view.x <= bubble.x && view.y <= bubble.y);
    assert.ok(view.x+view.w >= bubble.x+bubble.w && view.y+view.h >= bubble.y+bubble.h);
  }
});

function localExchange() {
  return [
    [.24444,.26497,.09923,.05072],[.32641,.27497,.13816,.05138],[.3633,.31897,.08283,.04205],
  ].map(([x,y,w,h],i) => ({id:i+2,x,y,w,h,letterHeight:11/1500}));
}

test('local lettering across the horizontal rule follows the same lower continuation',() => {
  const dialogues = localExchange();
  const views = rowViews(dialogues);
  assert.ok(views.every(view => view.index === 1));
  for (const box of dialogues) {
    assert.ok(views.some(view => view.x <= box.x && view.y <= box.y &&
      view.x+view.w >= box.x+box.w && view.y+view.h >= box.y+box.h));
  }
});

test('crossing balloons stay above the rule without a connected lower continuation',() => {
  const [left,right,lower] = rowExchange();
  const separate = {...lower,y:lower.y+.05,bubble:{...lower.bubble,y:lower.bubble.y+.05}};
  for (const dialogues of [[left,right],[left,right,separate]]) {
    const actual = rowViews(dialogues).flatMap(({index,text}) =>
      (text.members ?? [text]).map(part => [index,part.id]));
    assert.deepEqual(actual,dialogues.map(box => [box === separate ? 1 : 0,box.id]));
  }
});

function asymmetricColumns() {
  const blocks = [
    [8179,3655,941,141,8109,3590,1086,252],
    [8571,3842,881,216,8486,3812,1046,285],
    [8179,4067,941,226,8084,4038,1131,278],
    [3164,4215,1413,726,3078,4166,1605,821],
    [8265,4319,1262,226,8169,4290,1398,298],
    [4487,4761,523,147,4452,4683,608,291],
  ];
  const heights = [9,9.5,9.5,11,9,11];
  const dialogues = rowExchange();
  for (const [i,block] of blocks.entries()) {
    const [x,y,w,h,bx,by,bw,bh] = block.map(n => n/10000);
    dialogues.push({id:i+5,x,y,w,h,letterHeight:heights[i]/1500,
      detected:true,bubble:{x:bx,y:by,w:bw,h:bh}});
  }
  return dialogues;
}

test('finish the left column before the higher right stack in a wide scene',() => {
  const views = rowViews(asymmetricColumns());
  assert.ok(views.every(view => view.index === 1));
  const ids = views.flatMap(({text}) => (text.members ?? [text]).map(part => part.id));
  assert.deepEqual(ids,[2,3,4,8,10,5,6,7,9]);
});

function localColumnOrder(dialogues) {
  const views = rowViews(dialogues);
  assert.ok(views.every(view => view.index === 1));
  assert.ok(views[0].y < views[1].y && views[1].x < views[2].x);
  // Local merges retain only their union. Recover the included text centres.
  return views.flatMap(({text}) => dialogues.filter(({x,y,w,h}) =>
    x+w/2 >= text.x && x+w/2 <= text.x+text.w &&
    y+h/2 >= text.y && y+h/2 <= text.y+text.h
  ).map(box => box.id));
}

test('narrow gaps between unpadded text blocks keep the right stack together',() => {
  const dialogues = localExchange().concat(asymmetricColumns().slice(3)
    .map(({id,x,y,w,h,letterHeight}) => ({id,x,y,w,h,letterHeight})));
  assert.deepEqual(localColumnOrder(dialogues),[2,3,4,8,10,5,6,7,9]);
});

test('local lettering stays in asymmetric column order when nearby fragments merge',() => {
  // The local scan misses #5 and reports #8 and #10 in a single box.
  const dialogues = localExchange().concat([
    [6,.84690,.37964,.10640,.03072,9.5],
    [7,.80694,.40297,.10947,.03072,9.5],
    [8,.30675,.41559,.20208,.08682,12],
    [9,.81719,.42697,.14124,.03072,9],
  ].map(([id,x,y,w,h,px]) => ({id,x,y,w,h,letterHeight:px/1500})));
  assert.deepEqual(localColumnOrder(dialogues),[2,3,4,8,6,7,9]);
});

test('a detached lower row follows the right stack instead of continuing the left column',() => {
  checkBalloonOrder([[70,512,80,40],[390,523,80,40],[390,558,80,40],
    [70,700,80,40],[390,700,80,40]]);
});

test('independent replies beside a staggered column keep their row order',() => {
  checkBalloonOrder([[15,510,290,38],[416,510,126,56],[26,545,180,66],[120,602,135,49]]);
});

test('a lone caption on the right follows all three connected balloons on the left',() => {
  checkBalloonOrder([[70,512,95,52],[72,558,92,55],[69,604,94,58],[389,566,108,66]]);
});

test('the right caption precedes a detached final balloon on the left',() => {
  checkBalloonOrder([[70,512,95,52],[72,558,92,55],[389,566,108,66],[69,700,94,58]]);
});

test('a right caption above a left stack still reads first',() => {
  checkBalloonOrder([[389,508,108,42],[70,566,95,52],[72,612,92,55],[69,658,94,58]]);
});

test('the bottom scene keeps the two touching left balloons in one view before the right caption',() => {
  const panels = [{x:0,y:0,w:1,h:.78375},{x:0,y:.78375,w:1,h:.21625}];
  const dialogues = [
    [714,7991,1781,618,604,7912,2012,697],
    [7399,8154,1540,328,7374,8128,1620,380],
    [634,8599,2515,822,573,8586,2656,897],
  ].map((block,i) => {
    const [x,y,w,h,bx,by,bw,bh] = block.map(n => n/10000);
    return {id:i+7,x,y,w,h,bubble:{x:bx,y:by,w:bw,h:bh},
      detected:true,letterHeight:[12,13,12][i]/1500};
  });
  const views = readingSteps({width:360,height:592,pageWidth:1988,pageHeight:3056,panels,
    dialogues:dialogues.reverse()}).filter(step => step.speech);
  assert.deepEqual(views.map(view => view.index),[1,1]);
  assert.deepEqual(views.map(({text}) => (text.members ?? [text]).map(part => part.id)),[[7,9],[8]]);
});

// At 412 and 432 CSS pixels wide only the 11-pixel lettering on the
// analysis raster needs enlargement. The left lobes form one utterance.
function mixedLettering(heights,local=false) {
  const blocks = local ? [
    [5180,5850,1300,610],[8700,6060,810,320],[5480,6400,1030,420],
  ] : [
    [5282,5890,1096,514,5211,5828,1238,602],
    [8848,6099,599,220,8758,6008,774,366],
    [5578,6456,835,324,5488,6414,1031,438],
  ];
  return blocks.map((block,i) => {
    const [x,y,w,h,bx,by,bw,bh] = block.map(n => n/10000);
    const box = {id:i+6,x,y,w,h,letterHeight:heights[i]/1500};
    return local ? box : {...box,detected:true,bubble:{x:bx,y:by,w:bw,h:bh}};
  });
}

function mixedViews(dialogues,width) {
  const panels = [{x:0,y:0,w:1,h:395/800},{x:265/520,y:395/800,w:255/520,h:197/800}];
  return readingSteps({width,height:700,pageWidth:1988,pageHeight:3056,panels,
    dialogues:[...dialogues].reverse()}).filter(step => step.speech);
}

test('a readable lobe stays with its smaller neighbour before the right caption',() => {
  for (const width of [412,432]) for (const heights of [[12,11,11],[11,11,12]]) {
    const dialogues = mixedLettering(heights);
    const views = mixedViews(dialogues,width);
    assert.deepEqual(views.map(view => view.index),[1,1]);
    assert.deepEqual(views.map(({text}) => (text.members ?? [text]).map(part => part.id)),[[6,8],[7]]);
    for (const {bubble} of [dialogues[0],dialogues[2]]) {
      const view = views[0];
      assert.ok(view.x<=bubble.x && view.y<=bubble.y);
      assert.ok(view.x+view.w>=bubble.x+bubble.w && view.y+view.h>=bubble.y+bubble.h);
    }
  }
});

test('local blocks with mixed letter sizes keep the entire left exchange visible',() => {
  for (const width of [412,432]) for (const heights of [[12,11,11],[11,11,12]]) {
    const dialogues = mixedLettering(heights,true);
    const views = mixedViews(dialogues,width);
    assert.equal(views.length,2);
    assert.ok(views[0].x < views[1].x);
    for (const box of [dialogues[0],dialogues[2]]) {
      for (const area of [views[0],views[0].text]) {
        assert.ok(area.x<=box.x && area.y<=box.y);
        assert.ok(area.x+area.w>=box.x+box.w && area.y+area.h>=box.y+box.h);
      }
    }
  }
});

test('a fully readable pair or isolated readable caption adds no close-up',() => {
  for (const local of [false,true]) {
    assert.equal(mixedViews(mixedLettering([12,12,12],local),412).length,0);
    assert.equal(mixedViews(mixedLettering([12,11,11],local),480).length,0);
    const views = mixedViews(mixedLettering([11,12,11],local),432);
    assert.equal(views.length,1);
    assert.ok(views[0].x+views[0].w < .87);
  }
});

test('a slight overlap of text rectangles does not turn two rows into a speech', () => {
  const panels = [{ x: 0, y: 0, w: 1, h: 1 }];
  for (const right of [499, 501, 420, 680]) {
    for (const [scale, dx, dy] of [[1, 0, 0], [0.7, 45, 80], [1.1, 25, 30]]) {
      for (const letterHeight of [undefined, 0.012]) {
        const dialogues = [
          ['A', 100, 100, 150, 100],
          ['B', 100, 195, 150, 100],
          ['C', right, 110, 150, 80],
        ].map(([id, x, y, w, h]) => {
          const bubble = {
            x: (x * scale + dx) / 1000, y: (y * scale + dy) / 1000,
            w: w * scale / 1000, h: h * scale / 1000,
          };
          return { id, ...bubble, bubble, detected: true, letterHeight };
        });
        const stops = (boxes) => readingSteps({
          panels, dialogues: boxes, pageWidth: 1000, pageHeight: 1000, width: 390, height: 844,
        }).filter(step => step.speech).map(step => step.text.id);
        assert.deepEqual(stops(dialogues), ['A', 'C', 'B']);
        assert.deepEqual(stops([...dialogues].reverse()), ['A', 'C', 'B']);
        assert.deepEqual(stops(dialogues.slice(0, 2)), ['A', 'B']);
      }
    }
  }
});

test('frame order precedes row order and survives a change of viewport', () => {
  const panels = [{x: 0, y: 0, w: 0.5, h: 1}, {x: 0.5, y: 0, w: 0.5, h: 1}];
  const dialogues = [
    speechBox('right', 0.6, 0.1, 0.2, 0.08, 0.004),
    speechBox('low', 0.1, 0.75, 0.2, 0.08, 0.004),
    speechBox('second', 0.3, 0.3, 0.1, 0.08, 0.004),
    speechBox('first', 0.1, 0.31, 0.1, 0.08, 0.004),
  ];
  for (const [width, height] of [[390, 844], [844, 390], [1280, 800]]) {
    const steps = readingSteps({...viewport, panels, dialogues, width, height});
    assert.deepEqual(steps.filter(s => s.speech).map(s => [s.index, s.text.id]), [
      [0, 'first'], [0, 'second'], [0, 'low'], [1, 'right'],
    ]);
  }
});

test('an editorial caption between touching balloons prevents a combined close-up', () => {
  const panels = [{x: 0, y: 0.1, w: 1, h: 0.8}];
  const dialogues = [
    speechBox('first', 0.1, 0.3, 0.2, 0.08, 0.012),
    {id: 'caption', x: 0.4, y: 0.02, w: 0.15, h: 0.04, detected: true},
    speechBox('last', 0.1, 0.375, 0.2, 0.08, 0.012),
  ].map((box, readingIndex) => ({...box, readingIndex}));
  const steps = readingSteps({...viewport, panels, dialogues: dialogues.reverse(), editorial: true});
  assert.deepEqual(steps.filter(s => s.speech).map(s => s.text.id), ['first', 'caption', 'last']);
});
