// The reader can use the same geometry before and after a translation arrives.
function combineDialogues(detected,local = []) {
  // An empty model result is different from an unavailable service.
  if (!detected) return local;
  const result = detected.map(box => ({...box,detected:true}));
  // A local word can sit inside a much larger balloon. IoU alone would
  // count it twice. Compare against the smaller region instead.
  function overlaps(a,b) {
    const w = Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x);
    const h = Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y);
    return w>0 && h>0 && w*h>=.25*Math.min(a.w*a.h,b.w*b.h);
  }
  for (const box of local) {
    if (box.supplemental && !result.some(b => overlaps(box,b) || (b.bubble && overlaps(box,b.bubble)))) {
      result.push({...box,detected:true});
    }
  }
  return result;
}

const dialogueResults = new Map();
function rememberDialogues(id,page,boxes) {
  const key = id+'/'+page;
  if (dialogueResults.size>=48 && !dialogueResults.has(key)) dialogueResults.delete(dialogueResults.keys().next().value);
  dialogueResults.set(key,boxes);
}
async function requestDialogues(id,page,signal) {
  const store = window.PanelOffline;
  const key = id+'/'+page;
  const saved = store?.pageDialogues?.(id,page);
  if (saved) return saved;
  const cached = dialogueResults.get(key);
  if (cached) {
    if (store.has(id,page)) store.storePageDialogues(id,page,cached).catch(()=>{});
    return cached;
  }
  if (!window.fetch || navigator.onLine === false || window.PanelDownloads?.offline) return;
  // Never send this request to the translation queue, even on older servers.
  const timeout = AbortSignal.timeout(45000);
  const stop = signal ? AbortSignal.any([signal,timeout]) : timeout;
  try {
    for (let attempt=0;attempt<16 && !stop.aborted;attempt++) {
      const response = await window.fetch('/api/translation/dialogues',{
        method:'POST',headers:{'Content-Type':'application/json','X-Panel':'1'},
        body:JSON.stringify({id,page}),redirect:'error',cache:'no-store',signal:stop
      });
      if (response.status===200) {
        const {dialogues} = await response.json();
        const boxes = Array.isArray(dialogues) && !dialogues.length ? [] : store.validateDialogues(dialogues);
        if (!boxes || stop.aborted) return;
        rememberDialogues(id,page,boxes);
        if (store.has(id,page)) store.storePageDialogues(id,page,boxes).catch(()=>{});
        return boxes;
      }
      if (response.status!==202 && response.status!==429) return;
      await new Promise(resolve => {
        function done() {
          clearTimeout(timer);
          stop.removeEventListener('abort',done);
          resolve();
        }
        const timer = setTimeout(done,Math.min(3000,750*(attempt+1)));
        stop.addEventListener('abort',done,{once:true});
      });
    }
  } catch { /* The local detector remains available offline or on an older server. */ }
}

// Look for a single outlined wordmark or a row of aligned display capitals.
// This runs only on a small portrait preview, never on a full-resolution scan.
function displayTitle({width:w,height:h,data}) {
  if (!data || w>=h || h<160) return false;
  const n = w*Math.ceil(h*.62);
  const ink = new Uint8Array(n), queue = new Int32Array(n);
  for (let i=0;i<n;i++) {
    ink[i] = Math.min(data[4*i],data[4*i+1],data[4*i+2])>175;
  }
  const letters = [];
  for (let start=0;start<n;start++) {
    if (ink[start]!==1) continue;
    let left=w,right=0,bottom=0,size=0;
    const top=Math.floor(start/w);
    function add(i) {
      if (ink[i]!==1) return;
      ink[i]=2;
      queue[size++]=i;
    }
    add(start);
    for (let k=0;k<size;k++) {
      const i=queue[k],x=i%w;
      left=Math.min(left,x);
      right=Math.max(right,x);
      bottom=Math.max(bottom,Math.floor(i/w));
      if (x) add(i-1);
      if (x<w-1) add(i+1);
      add(i-w);
      add(i+w);
    }
    const width=right-left+1,height=bottom-top+1,fill=size/(width*height);
    if (!top || !left || right===w-1 || bottom===n/w-1 || height<h*.09 ||
        height>h*.28 || fill<.09) continue;
    if (width>w*.6 && fill<.35) {
      // Count distinct strokes on each scanline, excluding simple borders.
      const strokes = new Uint16Array(height);
      for (let k=0;k<size;k++) {
        const i=queue[k];
        if (!ink[i-1]) strokes[Math.floor(i/w)-top]++;
      }
      if (strokes.filter(count => count>=7).length>height*.35) return true;
    }
    if (width>w*.025 && width<w*.2 && fill>.2) letters.push({top,bottom,left,right});
  }
  return letters.some(a => {
    const row=letters.filter(b => Math.abs(a.top-b.top)<h*.01 && Math.abs(a.bottom-b.bottom)<h*.01);
    return row.length>=5 && Math.max(...row.map(b=>b.right))-Math.min(...row.map(b=>b.left))>w*.5;
  });
}

export { combineDialogues, requestDialogues, rememberDialogues, displayTitle };
