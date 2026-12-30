// Only the button submits work. A lost response must never repeat a charge.
async function refinePage(id,page,target,reader) {
  const endpoint = '/api/analysis';
  const request = (url,options) => fetch(url,{
    redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000),...options
  });
  const response = await request(endpoint,{
    method:'POST',headers:{'X-Panel':'1','Content-Type':'application/json'},
    body:JSON.stringify({id,page,sha256:target?.sha256,reader})
  });
  if (response.status===429) return {status:'busy'};
  if (response.status!==202) throw Error();
  const {request:token} = await response.json();
  if (!/^[a-f0-9-]{36}$/.test(token)) throw Error();
  const deadline = performance.now()+15*60*1000;
  while (performance.now()<deadline) {
    let report;
    try { report = await request(endpoint+'/'+token); }
    catch { /* A temporary network loss does not cancel server work. */ }
    if (report?.status===200) {
      const result = await report.json();
      if (result.id!==id || result.page!==page) throw Error();
      if (result.status==='changed' || (target?.sha256 && result.sha256!==target.sha256)) {
        return {status:'changed'};
      }
      return result;
    }
    if (report && report.status!==202 && report.status<500) break;
    await new Promise(resolve=>setTimeout(resolve,2500));
  }
  return {status:'unknown'};
}

async function refinedTranslation(store,id,page,revision,target) {
  const url = window.PanelTranslations.path(id,page)+'?revision='+revision;
  const response = await fetch(url,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)});
  if (!response.ok || !/^image\/jpeg\b/i.test(response.headers.get('Content-Type'))) throw Error();
  if (target && store.translationRevision(id,page)!==revision) {
    const saved = await store.storeTranslation(id,page,response.clone(),revision,target.token);
    if (saved) return saved;
  }
  const blob = await response.blob();
  if (window.crypto?.subtle) {
    const bytes = await window.crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
    if (Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')!==revision) throw Error();
  }
  return blob;
}

export { refinePage, refinedTranslation };
