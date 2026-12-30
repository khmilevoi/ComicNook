// This function is bundled once in the offline shell. Both the worker and
// the compatibility path run the exact same detector and raster sizing code.
(() => {
  'use strict';
  function install() {
    /* DETECTORS */
    function raster(image,limit) {
      const w=image.naturalWidth || image.width, h=image.naturalHeight || image.height;
      const ratio=Math.min(1,limit/Math.max(w,h));
      const width=Math.max(1,Math.round(w*ratio)), height=Math.max(1,Math.round(h*ratio));
      const canvas=typeof document==='undefined' ? new OffscreenCanvas(width,height) : document.createElement('canvas');
      canvas.width=width;
      canvas.height=height;
      const context=canvas.getContext('2d',{willReadFrequently:true});
      context.drawImage(image,0,0,width,height);
      const pixels=context.getImageData(0,0,width,height);
      canvas.width=0;
      return pixels;
    }
    function detectDialogues(pixels) {
      const detector=globalThis.DialogueDetector;
      return detector.detect(pixels).map(box=>({
        ...box,letterHeight:detector.letterHeight(pixels,box)
      }));
    }
    return {raster,detectDialogues};
  }
  function workerMain({raster,detectDialogues}) {
    self.onmessage=({data:{bitmap,small,large,includeDialogues}}) => {
      try {
        const panels=self.PanelDetector.detect(small || raster(bitmap,800));
        const dialogues=includeDialogues ? detectDialogues(large || raster(bitmap,1500)) : [];
        self.postMessage({panels,dialogues});
      } catch {
        self.postMessage(null);
      } finally {
        bitmap?.close();
      }
    };
  }

  const {raster,detectDialogues}=install();
  const yieldTask=()=>new Promise(resolve=>setTimeout(resolve,0));
  let worker, active, pending, timeout, unsupported=false;
  function stop() {
    clearTimeout(timeout);
    worker?.terminate();
    worker=null;
  }
  function finish(job,result) {
    if (active!==job) return;
    clearTimeout(timeout);
    active=null;
    job.resolve(result);
    if (pending) {
      const next=pending;
      pending=null;
      run(next);
    }
  }
  async function fallback(job) {
    let result=null;
    try {
      await yieldTask();
      if (active!==job) return;
      const panels=window.PanelDetector.detect(raster(job.image,800));
      let dialogues=[];
      if (job.includeDialogues) {
        await yieldTask();
        if (active!==job) return;
        dialogues=detectDialogues(raster(job.image,1500));
      }
      result={panels,dialogues};
    } catch {
      // Canvas readback can be blocked by browser privacy settings.
    }
    finish(job,result);
  }
  function fail(job) {
    if (active!==job || unsupported) return;
    unsupported=true;
    stop();
    fallback(job);
  }
  function createWorker() {
    const source='"use strict";(' + workerMain.toString() + ')((' + install.toString() + ')());';
    const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
    try {
      const instance=new Worker(url);
      instance.onmessage=({data})=>{
        if (instance!==worker || !active) return;
        if (data) finish(active,data);
        else fail(active);
      };
      instance.onerror=instance.onmessageerror=()=>{
        if (instance===worker && active) fail(active);
      };
      return instance;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  async function run(job) {
    active=job;
    if (unsupported) return fallback(job);
    const {image,includeDialogues}=job;
    try {
      worker ||= createWorker();
      timeout=setTimeout(()=>fail(job),15000);
      if (typeof createImageBitmap==='function' && typeof OffscreenCanvas==='function') {
        const bitmap=await createImageBitmap(image);
        if (active!==job || !worker) { bitmap.close(); return; }
        try {
          worker.postMessage({bitmap,includeDialogues},[bitmap]);
        } catch (error) {
          bitmap.close();
          throw error;
        }
      } else {
        // Older browsers without worker canvas support: transfer the bounded
        // pixel arrays instead of copying them or running detection here.
        const small=raster(image,800), large=includeDialogues ? raster(image,1500) : null;
        const buffers=[small.data.buffer];
        if (large) buffers.push(large.data.buffer);
        worker.postMessage({small,large,includeDialogues},buffers);
      }
    } catch {
      fail(job);
    }
  }
  window.PanelAnalysis={
    detect(image,includeDialogues=true) {
      return new Promise(resolve=>{
        const job={image,includeDialogues,resolve};
        if (!active) return void run(job);
        // Keep only the newest waiting page, without allocating its bitmap.
        pending?.resolve(null);
        pending=job;
      });
    },
    cancel() {
      stop();
      active?.resolve(null);
      pending?.resolve(null);
      active=pending=null;
    }
  };
})();
