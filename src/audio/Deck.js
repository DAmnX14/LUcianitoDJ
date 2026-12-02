// Un deck = un reproductor interno con su cadena de procesamiento:
// fuente -> trim (normalización) -> EQ graves/medios/agudos -> filtro paso alto -> fader -> salida
//                                                         \-> envío de eco (delay con realimentación) -> salida
// Lleva la cuenta exacta de la posición de reproducción integrando la curva de velocidad
// (playbackRate), de modo que la sincronización de beats es determinista.

const hasCancelAndHold = typeof AudioParam !== 'undefined' && 'cancelAndHoldAtTime' in AudioParam.prototype;

export function holdParam(param, t, valueAtT) {
  if (hasCancelAndHold) {
    param.cancelAndHoldAtTime(t);
  } else {
    param.cancelScheduledValues(t);
    param.setValueAtTime(valueAtT ?? param.value, t);
  }
}

export function equalPowerCurve(up, n = 64) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    c[i] = up ? Math.sin((x * Math.PI) / 2) : Math.cos((x * Math.PI) / 2);
  }
  return c;
}

export class Deck {
  constructor(ctx, output, name, events) {
    this.ctx = ctx;
    this.name = name;
    this.events = events; // { onUnexpectedEnd(deck) }
    this.trim = ctx.createGain();
    this.low = ctx.createBiquadFilter();
    this.low.type = 'lowshelf';
    this.low.frequency.value = 220;
    this.mid = ctx.createBiquadFilter();
    this.mid.type = 'peaking';
    this.mid.frequency.value = 1000;
    this.mid.Q.value = 0.8;
    this.high = ctx.createBiquadFilter();
    this.high.type = 'highshelf';
    this.high.frequency.value = 3500;
    this.hp = ctx.createBiquadFilter();
    this.hp.type = 'highpass';
    this.hp.frequency.value = 10;
    this.hp.Q.value = 0.7;
    this.fader = ctx.createGain();
    this.fader.gain.value = 0;
    this.trim.connect(this.low).connect(this.mid).connect(this.high).connect(this.hp).connect(this.fader).connect(output);
    // eco
    this.send = ctx.createGain();
    this.send.gain.value = 0;
    this.delay = ctx.createDelay(2.0);
    this.delay.delayTime.value = 0.35;
    this.feedback = ctx.createGain();
    this.feedback.gain.value = 0;
    this.echoOut = ctx.createGain();
    this.echoOut.gain.value = 0.8;
    this.hp.connect(this.send).connect(this.delay);
    this.delay.connect(this.feedback).connect(this.delay);
    this.delay.connect(this.echoOut).connect(output);

    this.track = null;
    this.buffer = null;
    this.source = null;
    this.playing = false;
    this.startCtx = 0;
    this.offset = 0;
    this.rateEvents = [];
    this.expectedEnd = Infinity;
    this.loadToken = 0;
  }

  get analysis() {
    return this.track?.analysis || null;
  }

  load(track, buffer) {
    this.track = track;
    this.buffer = buffer;
    this.trim.gain.value = track.analysis?.trimGain ?? 1;
  }

  /** Restablece todos los parámetros a su estado neutro en el instante t */
  resetParams(t = this.ctx.currentTime) {
    const set = (p, v) => { p.cancelScheduledValues(0); p.setValueAtTime(v, t); };
    set(this.fader.gain, 0);
    set(this.low.gain, 0);
    set(this.mid.gain, 0);
    set(this.high.gain, 0);
    set(this.hp.frequency, 10);
    set(this.send.gain, 0);
    set(this.feedback.gain, 0);
  }

  /** Programa la reproducción en el instante `when` desde `offset` (s de la pista) a velocidad `rate` */
  start(when, offset, rate = 1) {
    if (!this.buffer) throw new Error(`Deck ${this.name} sin audio cargado`);
    this.stopNow();
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.setValueAtTime(rate, when);
    src.connect(this.trim);
    src.onended = () => {
      if (this.source !== src) return;
      this.playing = false;
      this.source = null;
      if (this.ctx.currentTime < this.expectedEnd - 0.05) this.events?.onUnexpectedEnd?.(this);
    };
    src.start(when, Math.max(0, offset));
    this.source = src;
    this.playing = true;
    this.startCtx = when;
    this.offset = offset;
    this.rateEvents = [{ t: when, r: rate }];
    // fin natural esperado (si nada cambia la velocidad)
    this.expectedEnd = when + (this.buffer.duration - offset) / rate;
  }

  rateAt(t) {
    const ev = this.rateEvents;
    if (!ev.length) return 1;
    if (t <= ev[0].t) return ev[0].r;
    for (let i = 0; i < ev.length - 1; i++) {
      const a = ev[i], b = ev[i + 1];
      if (t <= b.t) return b.t === a.t ? b.r : a.r + ((b.r - a.r) * (t - a.t)) / (b.t - a.t);
    }
    return ev[ev.length - 1].r;
  }

  /** Posición (s de pista) en el instante de contexto t, integrando la velocidad */
  position(t = this.ctx.currentTime) {
    if (!this.rateEvents.length) return 0;
    if (t <= this.startCtx) return this.offset;
    let pos = this.offset;
    const ev = this.rateEvents;
    for (let i = 0; i < ev.length; i++) {
      const a = ev[i];
      const b = ev[i + 1];
      if (!b || t <= b.t) {
        const r1 = this.rateAt(t);
        pos += ((a.r + r1) / 2) * (t - a.t);
        return pos;
      }
      pos += ((a.r + b.r) / 2) * (b.t - a.t);
    }
    return pos;
  }

  /** Instante de contexto en el que se alcanza la posición `pos` (asume velocidad constante tras el último evento) */
  timeAtPosition(pos) {
    const now = this.ctx.currentTime;
    const cur = this.position(now);
    const ev = this.rateEvents;
    const last = ev[ev.length - 1];
    if (!last || now >= last.t) return now + (pos - cur) / this.rateAt(now);
    // búsqueda binaria sobre el tramo con rampas
    let lo = now, hi = now + 3600;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (this.position(mid) < pos) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }

  /** Congela la velocidad actual desde t (cancela rampas pendientes) */
  holdRate(t) {
    if (!this.source) return;
    const r = this.rateAt(t);
    holdParam(this.source.playbackRate, t, r);
    this.rateEvents = this.rateEvents.filter((e) => e.t < t);
    this.rateEvents.push({ t, r });
    this.expectedEnd = t + (this.buffer.duration - this.position(t)) / r;
  }

  /** Rampa lineal de velocidad (cambia tempo y pitch de forma progresiva) */
  rampRate(t0, t1, r1) {
    if (!this.source) return;
    const r0 = this.rateAt(t0);
    holdParam(this.source.playbackRate, t0, r0);
    this.source.playbackRate.linearRampToValueAtTime(r1, t1);
    this.rateEvents = this.rateEvents.filter((e) => e.t < t0);
    this.rateEvents.push({ t: t0, r: r0 }, { t: t1, r: r1 });
    const remaining = this.buffer.duration - this.position(t1);
    this.expectedEnd = t1 + remaining / r1;
  }

  stopAt(when) {
    if (!this.source) return;
    this.expectedEnd = Math.min(this.expectedEnd, when);
    try { this.source.stop(when); } catch { /* ya detenida */ }
  }

  stopNow() {
    if (!this.source) return;
    const src = this.source;
    this.source = null;
    this.playing = false;
    try { src.onended = null; src.stop(); src.disconnect(); } catch { /* ignorar */ }
  }

  unload() {
    this.stopNow();
    this.track = null;
    this.buffer = null; // libera memoria del audio decodificado
    this.rateEvents = [];
    this.expectedEnd = Infinity;
  }

  /** Fase de beat/compás (0..1) a partir de la rejilla analizada */
  beatInfo(t = this.ctx.currentTime) {
    const a = this.analysis;
    if (!a || !this.playing) return null;
    const pos = this.position(t);
    const beats = (pos - a.firstBeat) / a.beatPeriod;
    const bars = (pos - a.gridStart) / a.barDur;
    return {
      pos,
      beatPhase: ((beats % 1) + 1) % 1,
      barPhase: ((bars % 1) + 1) % 1,
      barIndex: Math.floor(bars),
      beatInBar: Math.floor((((bars % 1) + 1) % 1) * 4),
      bpm: a.bpm * this.rateAt(t),
      rate: this.rateAt(t),
    };
  }
}
