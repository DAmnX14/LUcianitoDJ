// Temporizador en un Worker: no se ralentiza tanto como setInterval cuando la pestaña queda en segundo plano.
export function createTicker(intervalMs, fn) {
  let worker = null;
  try {
    const src = `let h=null;onmessage=(e)=>{if(e.data==='start'){clearInterval(h);h=setInterval(()=>postMessage(0),${intervalMs});}else{clearInterval(h);}}`;
    worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    worker.onmessage = fn;
    worker.postMessage('start');
    return { stop: () => { worker.postMessage('stop'); worker.terminate(); } };
  } catch {
    const h = setInterval(fn, intervalMs);
    return { stop: () => clearInterval(h) };
  }
}
