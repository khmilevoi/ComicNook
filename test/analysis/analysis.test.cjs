const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const read=name=>readFileSync(require.resolve('../../src/analysis/'+name+'.js'),'utf8');
const source=read('analysis').replace('/* DETECTORS */',()=>read('panels')+'\n;\n'+read('dialogues'));
const image={naturalWidth:80,naturalHeight:120};

function harness(options={}) {
  const calls=[],instances=[],sizes=[],replies=[];
  class Canvas {
    getContext(){
      return {
        drawImage(){},
        getImageData(x,y,width,height) {
          sizes.push([width,height]);
          return {width,height,data:new Uint8ClampedArray(width*height*4).fill(255)};
        }
      };
    }
  }
  class Worker {
    constructor(url){
      if(options.blocked) throw Error('CSP');
      instances.push(this);
      this.scope={OffscreenCanvas:Canvas,postMessage:data=>replies.push(()=>this.onmessage({data}))};
      this.scope.self=this.scope;
      runInNewContext(url,this.scope);
      if(options.DialogueDetector) this.scope.DialogueDetector=options.DialogueDetector;
    }
    postMessage(data,transfer){
      calls.push({data,transfer});
      this.scope.onmessage({data});
    }
    terminate(){this.stopped=true;}
  }
  const context={Worker,document:{createElement:()=>new Canvas()},URL:{createObjectURL:x=>x.source,revokeObjectURL(){}},
    Blob:class {constructor([source]){this.source=source;}},setTimeout,clearTimeout,...options};
  context.window=context;
  runInNewContext(source,context);
  if(options.DialogueDetector) context.DialogueDetector=options.DialogueDetector;
  return {api:context.PanelAnalysis,calls,instances,sizes,replies};
}

test('worker and fallback measure lettering on the same raster as local detection',async()=>{
  for(const blocked of [true,false]){
    let original;
    const box=Object.freeze({x:.1,y:.15,w:.2,h:.12});
    const DialogueDetector={
      detect(pixels){ original=pixels; return [box]; },
      letterHeight(pixels,region){
        assert.equal(pixels,original);
        assert.equal(region,box);
        return 12/pixels.height;
      }
    };
    const {api,sizes,replies}=harness({blocked,DialogueDetector});
    const result=api.detect({naturalWidth:2000,naturalHeight:3000});
    if(!blocked) replies.shift()();
    assert.equal((await result).dialogues[0].letterHeight,12/1500);
    assert.deepEqual(sizes,[[533,800],[1000,1500]]);
    api.cancel();
  }
});

test('worker transfers bounded rasters, reuses its instance and replaces pending pages',async()=>{
  const {api,calls,instances,sizes,replies}=harness();
  const first=api.detect({naturalWidth:2000,naturalHeight:3000},false);
  const stale=api.detect(image);
  const newest=api.detect(image);
  assert.equal(await stale,null);
  assert.equal(calls.length,1);
  assert.deepEqual(sizes,[[533,800]]);
  assert.equal(calls[0].transfer[0],calls[0].data.small.data.buffer);
  replies.shift()();
  assert.equal((await first).panels.length,1);
  assert.equal(calls[1].transfer.length,2);
  assert.equal(instances.length,1);
  replies.shift()();
  assert.equal((await newest).dialogues.length,0);
  api.cancel();
});

test('obsolete worker replies do not finish a later page',async()=>{
  const {api,instances,replies}=harness();
  const a=api.detect(image),b=api.detect(image);
  api.cancel();
  assert.equal(await a,null);
  assert.equal(await b,null);
  assert.ok(instances[0].stopped);
  const c=api.detect(image);
  replies.shift()();
  assert.equal(await Promise.race([c,Promise.resolve('waiting')]),'waiting');
  replies.shift()();
  assert.equal((await c).panels.length,1);
  api.cancel();
});

test('worker draws transferred bitmap, releases it and skips unused dialogue detection',async()=>{
  const bitmap={width:2400,height:3200,close(){this.closed=true;}};
  const {api,calls,sizes,replies}=harness({createImageBitmap:async()=>bitmap,OffscreenCanvas:class {}});
  const result=api.detect(image,false);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls[0].transfer[0],bitmap);
  assert.ok(bitmap.closed);
  assert.deepEqual(sizes,[[600,800]]);
  replies.shift()();
  assert.equal((await result).panels.length,1);
  api.cancel();
});

test('blocked workers fall back after yielding, worker errors recover',async()=>{
  for(const blocked of [true,false]){
    const {api,instances,sizes}=harness({blocked});
    const result=api.detect(image);
    if(blocked) assert.deepEqual(sizes,[]);
    else instances[0].onerror();
    assert.equal((await result).panels.length,1);
    api.cancel();
  }
});
