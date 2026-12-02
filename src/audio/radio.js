// Radio online usando el directorio público y abierto Radio Browser (https://www.radio-browser.info).
// Solo se muestran emisoras cuyo último chequeo del directorio fue correcto (lastcheckok=1) y,
// además, cada emisora se verifica de verdad al reproducirla: si no suena, se informa y no se simula nada.

const MIRRORS = [
  'https://de1.api.radio-browser.info',
  'https://de2.api.radio-browser.info',
  'https://fi1.api.radio-browser.info',
  'https://nl1.api.radio-browser.info',
  'https://at1.api.radio-browser.info',
];
let mirrorIdx = Math.floor(Math.random() * MIRRORS.length);
// Permite apuntar a un directorio propio/servidor de pruebas: ?radioApi=http://...
const override = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('radioApi') : null;

export const GENRES = [
  { id: 'electronica', label: 'Electrónica', tags: ['electronic', 'house', 'techno', 'dance'] },
  { id: 'reggaeton', label: 'Reggaetón', tags: ['reggaeton'] },
  { id: 'cumbia', label: 'Cumbia', tags: ['cumbia'] },
  { id: 'pop', label: 'Pop', tags: ['pop'] },
  { id: 'rock', label: 'Rock', tags: ['rock'] },
  { id: 'variada', label: 'Variada', tags: ['hits', 'top 40', 'variety'] },
];

const OK_CODECS = new Set(['MP3', 'AAC', 'AAC+', 'OGG', 'OPUS', 'UNKNOWN', '']);

async function apiGet(path) {
  const bases = override ? [override] : MIRRORS.map((_, i) => MIRRORS[(mirrorIdx + i) % MIRRORS.length]);
  let lastErr;
  for (let i = 0; i < bases.length; i++) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 7000);
    try {
      const r = await fetch(bases[i] + path, { signal: ctrl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (!override) mirrorIdx = (mirrorIdx + i) % MIRRORS.length;
      return j;
    } catch (e) {
      lastErr = e;
    } finally {
      clearTimeout(to);
    }
  }
  throw new Error('No se pudo conectar con el directorio de radios (' + (lastErr?.message || 'red') + ')');
}

function mapStation(s) {
  return {
    id: s.stationuuid,
    name: (s.name || '').trim(),
    url: s.url_resolved || s.url,
    favicon: s.favicon || '',
    country: s.countrycode || s.country || '',
    codec: (s.codec || '').toUpperCase(),
    bitrate: s.bitrate || 0,
    tags: (s.tags || '').split(',').slice(0, 3).join(', '),
    votes: s.votes || 0,
  };
}

function usable(s) {
  if (s.lastcheckok !== 1) return false;
  const url = s.url_resolved || s.url || '';
  if (!/^https?:\/\//.test(url)) return false;
  if (typeof location !== 'undefined' && location.protocol === 'https:' && !url.startsWith('https:')) return false; // contenido mixto bloqueado
  if (/\.(m3u8?|pls|asx)(\?|$)/i.test(url) || s.hls === 1) return false; // listas/HLS no reproducibles de forma fiable
  return OK_CODECS.has((s.codec || '').toUpperCase());
}

export async function searchStations({ genreId, query, limit = 40 }) {
  const params = new URLSearchParams({ hidebroken: 'true', order: 'clickcount', reverse: 'true', limit: String(limit * 2) });
  let lists = [];
  if (query && query.trim()) {
    params.set('name', query.trim());
    lists.push(await apiGet('/json/stations/search?' + params));
  } else {
    const g = GENRES.find((x) => x.id === genreId) || GENRES[0];
    const res = await Promise.allSettled(
      g.tags.slice(0, 2).map((tag) => {
        const p = new URLSearchParams(params);
        p.set('tag', tag);
        return apiGet('/json/stations/search?' + p);
      }),
    );
    lists = res.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    if (!lists.length) throw res[0].reason;
  }
  const seen = new Set();
  const out = [];
  for (const s of lists.flat()) {
    if (!usable(s)) continue;
    const key = (s.name || '').toLowerCase().trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(mapStation(s));
  }
  out.sort((a, b) => b.votes - a.votes);
  return out.slice(0, limit);
}

export function reportClick(id) {
  // Registro de clic recomendado por la API (ayuda a mantener el directorio)
  if (override) return;
  apiGet('/json/url/' + encodeURIComponent(id)).catch(() => {});
}

/** Reproductor de radio con verificación real, análisis cuando CORS lo permite y reconexión automática */
export class RadioPlayer {
  constructor(ctx, destination, onStatus) {
    this.ctx = ctx;
    this.dest = destination;
    this.onStatus = onStatus;
    this.el = null;
    this.node = null;
    this.station = null;
    this.analyzed = false;
    this.token = 0;
    this.volume = 0.85;
    this.retries = 0;
  }

  status(s, extra = {}) {
    this.state = s;
    this.onStatus?.({ state: s, station: this.station, analyzed: this.analyzed, ...extra });
  }

  async play(station) {
    this.stop(true);
    const token = ++this.token;
    this.station = station;
    this.retries = 0;
    this.status('connecting');
    try {
      await this.connect(station, token);
      reportClick(station.id);
    } catch (e) {
      if (token !== this.token) return;
      this.cleanup();
      this.status('error', { error: e.message || 'La emisora no responde' });
      throw e;
    }
  }

  async connect(station, token) {
    try {
      await this.attempt(station.url, true, token);
      return;
    } catch (e) {
      if (token !== this.token) throw e;
    }
    // Sin CORS el audio suena, pero no se puede analizar (el avatar usa un ritmo genérico)
    await this.attempt(station.url, false, token);
  }

  attempt(url, cors, token) {
    this.cleanup();
    return new Promise((resolve, reject) => {
      const el = new Audio();
      if (cors) el.crossOrigin = 'anonymous';
      el.preload = 'none';
      this.el = el;
      let done = false;
      const fail = (msg) => { if (done) return; done = true; clearTimeout(to); reject(new Error(msg)); };
      const to = setTimeout(() => fail('La emisora no respondió a tiempo'), 12000);
      el.addEventListener('playing', () => {
        if (done || token !== this.token) return;
        done = true;
        clearTimeout(to);
        this.analyzed = cors;
        this.status('playing');
        resolve();
      });
      el.addEventListener('error', () => {
        if (!done) fail('La emisora no se puede reproducir en el navegador');
        else if (token === this.token) this.reconnect(token);
      });
      el.addEventListener('stalled', () => { if (done && token === this.token) this.scheduleStallCheck(token); });
      el.addEventListener('waiting', () => { if (done && token === this.token) this.scheduleStallCheck(token); });
      try {
        if (cors) {
          this.node = this.ctx.createMediaElementSource(el);
          this.node.connect(this.dest);
          el.volume = 1;
        } else {
          el.volume = this.volume;
        }
      } catch {
        /* sin grafo */
      }
      el.src = url;
      el.play().catch((e) => fail(e?.name === 'NotAllowedError' ? 'El navegador bloqueó la reproducción' : 'La emisora no se puede reproducir'));
    });
  }

  scheduleStallCheck(token) {
    clearTimeout(this.stallTimer);
    const t0 = this.el?.currentTime;
    this.stallTimer = setTimeout(() => {
      if (token !== this.token || !this.el) return;
      if (this.el.currentTime === t0 && !this.el.paused) this.reconnect(token);
    }, 8000);
  }

  async reconnect(token) {
    if (this.retries >= 4 || !this.station) { this.status('error', { error: 'Se perdió la conexión con la emisora' }); return; }
    this.retries++;
    this.status('reconnecting', { attempt: this.retries });
    await new Promise((r) => setTimeout(r, 1000 * this.retries));
    if (token !== this.token) return;
    try { await this.connect(this.station, token); this.retries = 0; } catch { if (token === this.token) this.reconnect(token); }
  }

  setVolume(v) {
    this.volume = v;
    if (this.el && !this.node) this.el.volume = v;
  }

  pause() { this.el?.pause(); this.status('paused'); }
  async resume() { if (this.el) { await this.el.play().catch(() => {}); this.status('playing'); } }

  cleanup() {
    clearTimeout(this.stallTimer);
    if (this.el) {
      try { this.el.pause(); this.el.removeAttribute('src'); this.el.load(); } catch { /* */ }
    }
    if (this.node) { try { this.node.disconnect(); } catch { /* */ } }
    this.el = null;
    this.node = null;
  }

  stop(silent) {
    this.token++;
    this.cleanup();
    this.station = null;
    this.analyzed = false;
    if (!silent) this.status('stopped');
  }
}
