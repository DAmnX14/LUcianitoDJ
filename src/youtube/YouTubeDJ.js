// Modo YouTube: reproduce videos y playlists con el reproductor OFICIAL de YouTube (IFrame API).
// Dos reproductores se alternan como dos decks: mientras uno suena, el otro deja cargada la
// siguiente canción y, al acercarse el final, se hace un fundido cruzado de volumen.
//
// Limitación técnica y legal: el audio de un reproductor de YouTube no es accesible desde Web Audio
// (iframe de otro origen), así que no se analiza BPM ni se sincronizan beats. Tampoco se descarga
// ni se extrae audio: eso infringe los términos de servicio de YouTube.

const API_URL = 'https://www.youtube.com/iframe_api';

let apiPromise = null;
export function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(window.YT); };
    const s = document.createElement('script');
    // ?ytApi= permite usar un simulador de la API en pruebas automáticas
    s.src = new URLSearchParams(location.search).get('ytApi') || API_URL;
    s.async = true;
    s.onerror = () => { apiPromise = null; reject(new Error('No se pudo cargar el reproductor de YouTube (revisa tu conexión)')); };
    document.head.appendChild(s);
    setTimeout(() => { if (!window.YT?.Player) { apiPromise = null; reject(new Error('YouTube no respondió a tiempo')); } }, 15000);
  });
  return apiPromise;
}

const ID_RE = /^[A-Za-z0-9_-]{11}$/;
const LIST_RE = /^[A-Za-z0-9_-]{10,64}$/;

/** Extrae id de video y/o de playlist de cualquier formato habitual de link de YouTube */
export function parseYouTubeUrl(input) {
  const raw = (input || '').trim();
  if (!raw) return null;
  if (ID_RE.test(raw)) return { videoId: raw };
  let u;
  try {
    u = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  let videoId = null;
  if (host === 'youtu.be') videoId = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') videoId = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/(shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
      if (m) videoId = m[2];
    }
  } else return null;
  const listId = u.searchParams.get('list');
  const out = {};
  if (videoId && ID_RE.test(videoId)) out.videoId = videoId;
  // las "mix" automáticas (RD...) no se pueden cargar como playlist en el reproductor embebido
  if (listId && LIST_RE.test(listId) && !/^RD/.test(listId)) out.listId = listId;
  return out.videoId || out.listId ? out : null;
}

const YT_STATE = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
const ERRORS = {
  2: 'link inválido', 5: 'no se puede reproducir en HTML5', 100: 'video no encontrado o privado',
  101: 'el autor no permite reproducirlo fuera de YouTube', 150: 'el autor no permite reproducirlo fuera de YouTube',
};

let seq = 0;

export class YouTubeDJ {
  constructor({ onChange, onEvent }) {
    this.onChange = onChange;
    this.onEvent = onEvent || (() => {});
    this.queue = []; // { key, id, title, author, status: 'queued'|'playing'|'next'|'played'|'error', error }
    this.players = [null, null];
    this.ready = [false, false];
    this.loadedId = [null, null];
    this.cur = 0;
    this.curItem = null;
    this.nextItem = null;
    this.state = 'idle'; // idle | loading | playing | paused | error
    this.error = '';
    this.fade = null; // { start, dur, from, to, item, waitingSince, started }
    this.volume = 0.85;
    this.fadeLen = 8;
    this.shuffle = true;
    this.played = new Set();
    this.timer = null;
    this.els = null;
    this.stats = { transitions: 0, errors: 0 };
  }

  emit() { this.onChange?.(); }

  /** El componente de interfaz entrega los dos contenedores visibles de los reproductores */
  attach(elA, elB) { this.els = [elA, elB]; }

  async ensurePlayers() {
    if (this.players[0] && this.players[1]) return;
    if (!this.els) throw new Error('Reproductor no visible todavía');
    const YT = await loadYouTubeApi();
    await Promise.all([0, 1].map((i) => new Promise((resolve, reject) => {
      const host = document.createElement('div');
      this.els[i].innerHTML = '';
      this.els[i].appendChild(host);
      const to = setTimeout(() => reject(new Error('El reproductor de YouTube no se inició')), 15000);
      this.players[i] = new YT.Player(host, {
        width: '356', height: '200',
        playerVars: { playsinline: 1, rel: 0, controls: 1, origin: location.origin },
        events: {
          onReady: () => { clearTimeout(to); this.ready[i] = true; this.players[i].setVolume(0); resolve(); },
          onStateChange: (e) => this.onPlayerState(i, e.data),
          onError: (e) => this.onPlayerError(i, e.data),
        },
      });
    })));
    if (!this.timer) this.timer = setInterval(() => this.safeTick(), 200);
  }

  // ------------------------------------------------------------ cola
  async addUrl(url) {
    const parsed = parseYouTubeUrl(url);
    if (!parsed) throw new Error('Ese link no parece de YouTube (video o playlist)');
    await this.ensurePlayers();
    let ids = [];
    if (parsed.listId) {
      ids = await this.resolvePlaylist(parsed.listId);
      if (parsed.videoId) ids = [parsed.videoId, ...ids.filter((x) => x !== parsed.videoId)];
      if (!ids.length) throw new Error('La playlist está vacía, es privada o no se puede reproducir fuera de YouTube');
    } else ids = [parsed.videoId];
    const items = ids.map((id) => ({ key: 'y' + ++seq, id, title: '', author: '', status: 'queued' }));
    this.queue.push(...items);
    this.fetchTitles(items);
    this.onEvent('added', { count: items.length, playlist: !!parsed.listId });
    // si ya está sonando y la siguiente aún no se eligió, prepararla
    if (this.state === 'playing' && !this.nextItem && !this.fade) this.prepareNext();
    this.emit();
    return items.length;
  }

  /** Usa el reproductor en espera para leer los ids de la playlist (método oficial: cuePlaylist + getPlaylist) */
  resolvePlaylist(listId) {
    const i = 1 - this.cur;
    const p = this.players[i];
    if (this.fade) return Promise.reject(new Error('Espera a que termine el fundido y vuelve a intentar'));
    return new Promise((resolve) => {
      let done = false;
      const finish = (ids) => {
        if (done) return;
        done = true;
        clearInterval(poll);
        clearTimeout(to);
        this.loadedId[i] = null;
        try { p.stopVideo(); } catch { /* */ }
        if (this.nextItem) this.cueStandby(this.nextItem);
        resolve(ids || []);
      };
      p.cuePlaylist({ list: listId, listType: 'playlist', index: 0 });
      const poll = setInterval(() => {
        const ids = p.getPlaylist?.();
        if (ids && ids.length) finish(ids);
      }, 300);
      const to = setTimeout(() => finish(p.getPlaylist?.() || []), 12000);
    });
  }

  async fetchTitles(items) {
    // Títulos vía oEmbed oficial de YouTube; si falla, se toman del reproductor al cargar el video
    const work = [...items];
    const worker = async () => {
      while (work.length) {
        const it = work.shift();
        try {
          const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + it.id)}`);
          if (r.ok) {
            const j = await r.json();
            it.title = it.title || j.title;
            it.author = it.author || j.author_name;
            this.emit();
          }
        } catch { /* sin título por ahora */ }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  removeItem(key) {
    const it = this.queue.find((x) => x.key === key);
    if (!it || it === this.curItem || it === this.nextItem || it === this.fade?.item) return false;
    this.queue = this.queue.filter((x) => x !== it);
    this.emit();
    return true;
  }

  clearQueue() {
    this.stop();
    this.queue = [];
    this.played.clear();
    this.emit();
  }

  pickNext() {
    const usable = this.queue.filter((x) => x.status !== 'error' && x !== this.curItem);
    if (!usable.length) return null;
    let pool = usable.filter((x) => !this.played.has(x.key));
    if (!pool.length) {
      // se escucharon todas: nueva vuelta (la fiesta no se corta)
      this.played = new Set(this.curItem ? [this.curItem.key] : []);
      for (const x of this.queue) if (x.status === 'played') x.status = 'queued';
      pool = usable;
    }
    if (this.shuffle) return pool[Math.floor(Math.random() * pool.length)];
    const ci = this.curItem ? this.queue.indexOf(this.curItem) : -1;
    return pool.find((x) => this.queue.indexOf(x) > ci) || pool[0];
  }

  // ------------------------------------------------------------ reproducción
  async start() {
    await this.ensurePlayers();
    if (this.state === 'paused') return this.resume();
    if (this.state === 'playing' || this.state === 'loading') return;
    const first = this.pickNext();
    if (!first) throw new Error('Agrega un link de YouTube primero');
    this.state = 'loading';
    this.error = '';
    this.emit();
    this.playNow(first, this.cur);
  }

  playNow(item, i) {
    const p = this.players[i];
    this.cur = i;
    this.curItem = item;
    item.status = 'playing';
    this.played.add(item.key);
    this.loadedId[i] = item.id;
    p.setVolume(Math.round(this.volume * 100));
    p.loadVideoById(item.id);
    this.loadStartedAt = Date.now();
    this.nextItem = null;
    this.emit();
  }

  prepareNext() {
    const n = this.pickNext();
    if (this.nextItem && this.nextItem !== n && this.nextItem.status === 'next') this.nextItem.status = 'queued';
    this.nextItem = n;
    if (n) { n.status = 'next'; this.cueStandby(n); }
    this.emit();
  }

  cueStandby(item) {
    const i = 1 - this.cur;
    const p = this.players[i];
    if (!p) return;
    p.setVolume(0);
    p.cueVideoById(item.id);
    this.loadedId[i] = item.id;
  }

  beginFade(dur, reason) {
    if (this.fade || !this.curItem) return;
    if (!this.nextItem || this.nextItem.status === 'error') this.prepareNext();
    const item = this.nextItem;
    if (!item) return; // nada más que reproducir: la canción termina sola
    const i = 1 - this.cur;
    const p = this.players[i];
    if (this.loadedId[i] !== item.id) this.cueStandby(item);
    p.setVolume(0);
    p.playVideo();
    this.fade = { dur, from: this.cur, to: i, item, waitingSince: Date.now(), start: 0, reason };
    this.onEvent('fadeRequested', { to: item.id, dur, reason });
    this.emit();
  }

  safeTick() {
    try { this.tick(); } catch (e) { console.error(e); }
  }

  tick() {
    if (this.state !== 'playing' && this.state !== 'loading') return;
    const A = this.players[this.cur];
    if (!A?.getCurrentTime) return;
    if (this.state === 'loading' && Date.now() - this.loadStartedAt > 15000 && !this.fade) {
      this.markError(this.curItem, 'no cargó a tiempo');
      return this.skipBroken();
    }
    const f = this.fade;
    if (f) {
      const B = this.players[f.to];
      if (!f.start) {
        // esperar a que la siguiente esté sonando de verdad antes de bajar la actual (sin silencios)
        if (B.getPlayerState() === YT_STATE.PLAYING) {
          f.start = Date.now();
          this.onEvent('fadeStart', { to: f.item.id, dur: f.dur });
        } else if (Date.now() - f.waitingSince > 10000) {
          this.markError(f.item, 'no cargó a tiempo');
          try { B.stopVideo(); } catch { /* */ }
          this.fade = null;
          this.nextItem = null;
          this.prepareNext();
          return;
        } else return;
      }
      const p = Math.min(1, (Date.now() - f.start) / (f.dur * 1000));
      const v = this.volume * 100;
      A.setVolume(Math.round(v * Math.cos((p * Math.PI) / 2)));
      B.setVolume(Math.round(v * Math.sin((p * Math.PI) / 2)));
      this.fadeProgress = p;
      if (p >= 1) {
        try { A.stopVideo(); } catch { /* */ }
        if (this.curItem) this.curItem.status = 'played';
        this.cur = f.to;
        this.curItem = f.item;
        f.item.status = 'playing';
        this.played.add(f.item.key);
        this.fade = null;
        this.nextItem = null;
        this.stats.transitions++;
        this.celebrateUntil = Date.now() + 3500;
        this.onEvent('transition', { now: this.curItem.id });
        this.prepareNext();
      }
      this.emit();
      return;
    }
    const d = A.getDuration?.() || 0;
    const t = A.getCurrentTime?.() || 0;
    const st = A.getPlayerState?.();
    if (st === YT_STATE.ENDED) return this.beginFade(0.3, 'fin');
    if (d > 0 && this.state === 'playing') {
      if (!this.nextItem) this.prepareNext();
      const fl = Math.min(this.fadeLen, d / 4);
      if (d - t <= fl + 0.4) this.beginFade(fl, 'auto');
    }
  }

  onPlayerState(i, s) {
    // título de la siguiente en cuanto el reproductor en espera la tiene cargada
    if (s === YT_STATE.CUED && this.nextItem && this.loadedId[i] === this.nextItem.id && !this.nextItem.title) {
      const d = this.players[i].getVideoData?.();
      if (d?.title) { this.nextItem.title = d.title; this.nextItem.author = d.author; this.emit(); }
    }
    if (i === this.cur && !this.fade) {
      if (s === YT_STATE.PLAYING) {
        if (this.state === 'loading' || this.state === 'paused') this.state = 'playing';
        const data = this.players[i].getVideoData?.();
        if (data && this.curItem && !this.curItem.title) { this.curItem.title = data.title; this.curItem.author = data.author; }
        this.emit();
      }
    }
    if (s === YT_STATE.PLAYING && this.fade && i === this.fade.to) {
      const data = this.players[i].getVideoData?.();
      if (data && !this.fade.item.title) { this.fade.item.title = data.title; this.fade.item.author = data.author; }
    }
  }

  onPlayerError(i, code) {
    const msg = ERRORS[code] || `error ${code}`;
    this.stats.errors++;
    if (this.fade && i === this.fade.to) {
      this.markError(this.fade.item, msg);
      this.fade = null;
      this.nextItem = null;
      this.prepareNext();
      return;
    }
    if (i === this.cur && this.curItem && this.loadedId[i] === this.curItem.id) {
      this.markError(this.curItem, msg);
      return this.skipBroken();
    }
    if (this.nextItem && this.loadedId[i] === this.nextItem.id) {
      this.markError(this.nextItem, msg);
      this.nextItem = null;
      this.prepareNext();
    }
  }

  markError(item, msg) {
    if (!item) return;
    item.status = 'error';
    item.error = msg;
    this.onEvent('error', { id: item.id, msg, title: item.title });
    this.emit();
  }

  /** La canción actual falló: pasar directo a otra sin perder la fiesta */
  skipBroken() {
    const n = this.pickNext();
    if (!n) { this.state = 'error'; this.error = 'Ningún video de la lista se puede reproducir'; this.emit(); return; }
    this.state = 'loading';
    if (this.nextItem && this.nextItem !== n && this.nextItem.status === 'next') this.nextItem.status = 'queued';
    this.playNow(n, this.cur);
  }

  skip() {
    if (this.state !== 'playing' || this.fade) return false;
    this.beginFade(3, 'siguiente');
    return true;
  }

  pause() {
    if (this.state !== 'playing') return;
    for (const p of this.players) try { p.pauseVideo(); } catch { /* */ }
    this.state = 'paused';
    if (this.fade?.start) this.fade.pausedAt = Date.now();
    this.emit();
  }

  resume() {
    if (this.state !== 'paused') return;
    this.players[this.cur].playVideo();
    if (this.fade) {
      this.players[this.fade.to].playVideo();
      if (this.fade.pausedAt) { this.fade.start += Date.now() - this.fade.pausedAt; this.fade.pausedAt = 0; }
    }
    this.state = 'playing';
    this.emit();
  }

  stop() {
    for (const p of this.players) try { p?.stopVideo(); p?.setVolume(0); } catch { /* */ }
    this.fade = null;
    if (this.curItem) this.curItem.status = 'played';
    if (this.nextItem?.status === 'next') this.nextItem.status = 'queued';
    this.curItem = null;
    this.nextItem = null;
    this.loadedId = [null, null];
    this.state = 'idle';
    this.emit();
  }

  setVolume(v) {
    this.volume = v;
    if (!this.fade && this.players[this.cur] && this.state !== 'idle') this.players[this.cur].setVolume(Math.round(v * 100));
  }

  snapshot() {
    const A = this.players[this.cur];
    let pos = 0, dur = 0;
    try { pos = A?.getCurrentTime?.() || 0; dur = A?.getDuration?.() || 0; } catch { /* */ }
    return {
      state: this.state,
      error: this.error,
      current: this.curItem ? { ...this.curItem, pos, duration: dur } : null,
      next: this.nextItem ? { ...this.nextItem } : null,
      fade: this.fade ? { waiting: !this.fade.start, progress: this.fade.start ? this.fadeProgress || 0 : 0, dur: this.fade.dur, to: this.fade.item.title || this.fade.item.id } : null,
      activePlayer: this.fade?.start ? (this.fadeProgress > 0.5 ? this.fade.to : this.fade.from) : this.cur,
      fadeVisual: this.fade?.start ? { from: this.fade.from, to: this.fade.to, p: this.fadeProgress || 0 } : null,
      queue: this.queue.map((x) => ({ ...x })),
      shuffle: this.shuffle,
      stats: { ...this.stats },
    };
  }
}
