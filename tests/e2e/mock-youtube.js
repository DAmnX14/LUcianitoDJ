// Simulador de la IFrame API de YouTube (solo pruebas): mismos métodos/estados/errores que la oficial.
(function () {
  const VIDEOS = {
    vid0000001A: { title: 'Cumbia de Prueba', author: 'Canal Uno', dur: 24 },
    vid0000002B: { title: 'Reggaetón de Prueba', author: 'Canal Dos', dur: 28 },
    vid0000003C: { title: 'Pop de Prueba', author: 'Canal Tres', dur: 22 },
    vid0000004D: { title: 'Rock de Prueba', author: 'Canal Cuatro', dur: 26 },
    vidSingle01: { title: 'Video Suelto', author: 'Canal Cinco', dur: 25 },
  };
  const ERR = { BADVIDEO150: 150 };
  const PLAYLISTS = { PLtest1234567: ['vid0000001A', 'BADVIDEO150', 'vid0000002B', 'vid0000003C', 'vid0000004D'] };
  const players = [];
  const mock = (window.__ytMock = { players, samples: [] });
  const S = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
  class Player {
    constructor(el, o) {
      el = typeof el === 'string' ? document.getElementById(el) : el;
      const f = document.createElement('div');
      f.style.cssText = 'width:100%;height:100%;background:#202020;color:#fff;font:13px sans-serif;display:grid;place-items:center';
      f.textContent = 'reproductor YouTube (simulado)';
      el.replaceWith(f);
      this.el = f; this.o = o; this.state = -1; this.vol = 100; this.id = null; this.t0 = 0; this.pos = 0; this.list = null;
      players.push(this);
      setTimeout(() => o.events?.onReady?.({ target: this }), 120);
    }
    _set(s) { this.state = s; this.o.events?.onStateChange?.({ data: s, target: this }); }
    _dur() { return VIDEOS[this.id]?.dur || 0; }
    _start(delay) {
      const id = this.id;
      this._set(S.BUFFERING);
      setTimeout(() => { if (this.id === id && this.state === S.BUFFERING) { this.t0 = performance.now() - this.pos * 1000; this._set(S.PLAYING); } }, delay);
    }
    loadVideoById(id) {
      this.id = id; this.pos = 0; this.el.textContent = '▶ ' + (VIDEOS[id]?.title || id);
      if (ERR[id]) { setTimeout(() => this.o.events?.onError?.({ data: ERR[id] }), 200); return; }
      this._start(400);
    }
    cueVideoById(id) {
      this.id = id; this.pos = 0; this.el.textContent = '⏸ ' + (VIDEOS[id]?.title || id);
      if (ERR[id]) { setTimeout(() => this.o.events?.onError?.({ data: ERR[id] }), 200); return; }
      this._set(S.CUED);
    }
    playVideo() { if (!this.id || ERR[this.id] || this.state === S.PLAYING || this.state === S.BUFFERING) return; this._start(500); }
    pauseVideo() { if (this.state === S.PLAYING) { this.pos = this.getCurrentTime(); this._set(S.PAUSED); } }
    stopVideo() { this.pos = 0; if (this.state !== S.UNSTARTED) this._set(S.UNSTARTED); }
    getCurrentTime() {
      if (this.state !== S.PLAYING) return this.pos;
      const t = (performance.now() - this.t0) / 1000;
      if (t >= this._dur()) { this.pos = this._dur(); this._set(S.ENDED); return this.pos; }
      return t;
    }
    getDuration() { return [S.PLAYING, S.PAUSED, S.ENDED].includes(this.state) ? this._dur() : 0; }
    getPlayerState() { if (this.state === S.PLAYING) this.getCurrentTime(); return this.state; }
    setVolume(v) { this.vol = v; }
    getVolume() { return this.vol; }
    getVideoData() { const v = VIDEOS[this.id]; return v ? { title: v.title, author: v.author, video_id: this.id } : {}; }
    cuePlaylist({ list }) { this.list = PLAYLISTS[list] || []; this.id = this.list[0] || null; this._set(S.CUED); }
    getPlaylist() { return this.list; }
  }
  window.YT = { Player, PlayerState: S };
  setInterval(() => {
    let audible = 0, playing = 0;
    for (const p of players) if (p.getPlayerState() === S.PLAYING) { playing++; audible += p.vol / 100; }
    mock.samples.push({ t: performance.now(), audible, playing });
    if (mock.samples.length > 20000) mock.samples.shift();
  }, 50);
  setTimeout(() => window.onYouTubeIframeAPIReady?.(), 50);
})();
