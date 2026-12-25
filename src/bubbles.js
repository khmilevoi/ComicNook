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
        if (dialogueResults.size>=48) dialogueResults.delete(dialogueResults.keys().next().value);
        dialogueResults.set(key,boxes);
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

export { combineDialogues, requestDialogues };
