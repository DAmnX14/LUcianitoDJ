// Cola de análisis: decodifica cada archivo a 22.05 kHz, lo analiza en un Web Worker
// y guarda el resultado en la biblioteca (backend/localStorage) por huella del archivo.
// Solo se mantiene en memoria el resultado (pequeño), nunca el audio completo.
import { ANALYSIS_VERSION, downmix } from './analysis.js';
import { readID3, parseFileName } from './metadata.js';
import { getCachedAnalysis, putCachedAnalysis } from '../api.js';

const ANALYSIS_SR = 22050;
const TIMEOUT_MS = 90000;

async function fingerprint(file, ab) {
  const head = ab.slice(0, Math.min(ab.byteLength, 256 * 1024));
  const meta = new TextEncoder().encode(`${file.size}|${file.name}`);
  const all = new Uint8Array(head.byteLength + meta.length);
  all.set(new Uint8Array(head), 0);
  all.set(meta, head.byteLength);
  if (crypto?.subtle) {
    const h = await crypto.subtle.digest('SHA-1', all);
    return Array.from(new Uint8Array(h), (x) => x.toString(16).padStart(2, '0')).join('');
  }
  let h = 2166136261;
  for (let i = 0; i < all.length; i += 7) h = Math.imul(h ^ all[i], 16777619);
  return (h >>> 0).toString(16) + file.size.toString(16);
}

export class Analyzer {
  constructor({ onUpdate }) {
    this.onUpdate = onUpdate;
    this.queue = [];
    this.busy = false;
    this.seq = 0;
    this.pending = new Map();
    this.priorityFn = null;
    this.spawnWorker();
  }

  spawnWorker() {
    try { this.worker?.terminate(); } catch { /* */ }
    this.worker = new Worker(new URL('./analysisWorker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error));
      else p.resolve(e.data.result);
    };
    this.worker.onerror = (e) => {
      // el worker murió: rechazar lo pendiente y recrearlo
      for (const p of this.pending.values()) p.reject(new Error('worker: ' + (e.message || 'error')));
      this.pending.clear();
      this.spawnWorker();
    };
  }

  runWorker(samples, sampleRate) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const to = setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('tiempo de análisis agotado')); this.spawnWorker(); }
      }, TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (r) => { clearTimeout(to); resolve(r); },
        reject: (e) => { clearTimeout(to); reject(e); },
      });
      this.worker.postMessage({ id, samples, sampleRate }, [samples.buffer]);
    });
  }

  enqueue(track) {
    this.queue.push(track);
    this.pump();
  }

  /** Permite al motor priorizar la pista que necesita primero */
  setPriority(fn) { this.priorityFn = fn; }

  async pump() {
    if (this.busy) return;
    const next = this.pickNext();
    if (!next) return;
    this.busy = true;
    try {
      await this.process(next);
    } finally {
      this.busy = false;
      setTimeout(() => this.pump(), 0);
    }
  }

  pickNext() {
    if (!this.queue.length) return null;
    let idx = 0;
    if (this.priorityFn) {
      const pr = this.priorityFn();
      const i = pr ? this.queue.findIndex((t) => t.id === pr) : -1;
      if (i >= 0) idx = i;
    }
    return this.queue.splice(idx, 1)[0];
  }

  async process(track) {
    const upd = (patch) => { Object.assign(track, patch); this.onUpdate(track); };
    upd({ status: 'analyzing' });
    try {
      const ab = await track.file.arrayBuffer();
      const tags = /\.mp3$/i.test(track.file.name) || track.file.type === 'audio/mpeg' ? readID3(ab) : {};
      const fromName = parseFileName(track.file.name);
      upd({ title: tags.title || fromName.title, artist: tags.artist || fromName.artist });
      const fp = await fingerprint(track.file, ab);
      track.fingerprint = fp;
      const cached = await getCachedAnalysis(fp);
      if (cached && cached.version === ANALYSIS_VERSION) {
        upd({ status: 'ready', analysis: cached, duration: cached.duration, fromCache: true });
        return;
      }
      if (this.debugFailIds?.has(track.id)) throw new Error('fallo simulado');
      const off = new OfflineAudioContext(1, 1, ANALYSIS_SR);
      let buf;
      try {
        buf = await off.decodeAudioData(ab);
      } catch {
        throw new Error('formato no soportado o archivo dañado');
      }
      if (!buf || buf.duration < 5) throw new Error('pista demasiado corta o vacía');
      upd({ duration: buf.duration });
      const chans = [];
      for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
      const mono = downmix(chans);
      const analysis = await this.runWorker(mono, buf.sampleRate);
      upd({ status: 'ready', analysis, duration: analysis.duration });
      putCachedAnalysis(fp, analysis);
    } catch (err) {
      upd({ status: 'error', error: String(err?.message || err) });
    }
  }
}
