// Motor de mezcla automática con dos decks.
//
//  DECK A reproduce la pista actual mientras DECK B se carga, decodifica y planifica.
//  La IA (planner.js) decide qué pista sigue, con qué técnica y en qué compás;
//  el motor ejecuta esa decisión con automatizaciones de Web Audio programadas en
//  tiempo de contexto (muestra a muestra), así la mezcla no depende del temporizador JS.
//  Tras cada mezcla los decks intercambian papeles y el ciclo continúa indefinidamente.

import { Deck, equalPowerCurve, holdParam } from './Deck.js';
import { planTransition, chooseNext } from './planner.js';
import { Analyzer } from './analyzer.js';
import { createTicker } from './ticker.js';
import { LiveBeatTracker } from './liveBeat.js';
import { RadioPlayer } from './radio.js';
import { isAudioFile } from './metadata.js';
import { YouTubeDJ } from '../youtube/YouTubeDJ.js';

const LOOKAHEAD = 2.5; // s antes del inicio de una transición en que se programa en Web Audio
const LOCK_WINDOW = 20; // s: dentro de esta ventana ya no se cambia la pista siguiente
const DECODE_TIMEOUT = 45000;

let trackSeq = 0;

function hash01(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return ((h >>> 0) % 100000) / 100000;
}

const TECH_LABEL = { blend: 'Mezcla sincronizada', echo: 'Salida con eco', fade: 'Fundido' };

export class MixEngine {
  constructor() {
    this.listeners = new Set();
    this.tracks = [];
    this.prefs = { volume: 0.85, autoMix: true, smartShuffle: true, trackLength: 'normal', sunglasses: true };
    this.mode = 'idle'; // idle | waiting | playing | paused
    this.sourceMode = 'local'; // local | radio
    this.ctx = null;
    this.decks = [];
    this.cur = 0;
    this.next = null; // { track, deck }
    this.pending = null; // { plan, startCtx, executed }
    this.transition = null;
    this.preparing = false;
    this.playedIds = new Set();
    this.recentIds = [];
    this.failedIds = new Set();
    this.cycleSeed = 1;
    this.skipRequested = false;
    this.recoverPending = false;
    this.celebrateUntil = 0;
    this.sessionStartCtx = 0;
    this.stats = { tracksPlayed: 0, transitions: 0, recoveries: 0, errors: 0, silences: 0, overlaps: 0 };
    this.log = [];
    this.notices = [];
    this.radioState = { state: 'stopped' };
    this.liveBeat = new LiveBeatTracker();
    this.levels = { rms: 0, bass: 0, intensity: 0, peak: 0 };
    this.monitor = { silentAcc: 0, silenceFlag: false, lastTick: 0 };
    this.debug = { failNextDecode: false };
    this.snapshot = null;
    this.dirty = true;
    this.lastEmit = 0;

    this.analyzer = new Analyzer({ onUpdate: (t) => this.onTrackUpdate(t) });
    this.yt = new YouTubeDJ({
      onChange: () => this.emit(),
      onEvent: (type, d) => {
        this.addLog('yt_' + type, d);
        if (type === 'error') this.notify(`Se omitió un video de YouTube: ${d.msg}`, 'warn');
      },
    });
  }

  // ------------------------------------------------------------ suscripción (React)
  subscribe = (fn) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = () => {
    if (this.dirty || !this.snapshot) {
      this.snapshot = this.buildSnapshot();
      this.dirty = false;
    }
    return this.snapshot;
  };
  emit() {
    this.dirty = true;
    for (const fn of this.listeners) fn();
  }

  addLog(type, data = {}) {
    const entry = { type, t: this.ctx ? +this.ctx.currentTime.toFixed(3) : 0, wall: Date.now(), ...data };
    this.log.push(entry);
    if (this.log.length > 2000) this.log.splice(0, 500);
    return entry;
  }
  notify(msg, kind = 'info') {
    this.notices.push({ id: Date.now() + Math.random(), msg, kind, at: Date.now() });
    if (this.notices.length > 6) this.notices.shift();
    this.emit();
  }

  // ------------------------------------------------------------ audio
  ensureContext() {
    if (this.ctx) return;
    const ctx = new AudioContext({ latencyHint: 'playback' });
    this.ctx = ctx;
    this.master = ctx.createGain();
    // Compresión suave + limitador para un volumen equilibrado durante toda la fiesta
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -16;
    this.comp.knee.value = 10;
    this.comp.ratio.value = 2.5;
    this.comp.attack.value = 0.01;
    this.comp.release.value = 0.25;
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1.5;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.1;
    this.vol = ctx.createGain();
    this.vol.gain.value = this.prefs.volume ** 2;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.5;
    this.master.connect(this.comp).connect(this.limiter).connect(this.vol).connect(this.analyser).connect(ctx.destination);
    this.radioBus = ctx.createGain();
    this.radioBus.connect(this.vol);
    this.freq = new Uint8Array(this.analyser.frequencyBinCount);
    this.timeBuf = new Float32Array(this.analyser.fftSize);
    const events = { onUnexpectedEnd: (d) => this.onDeckFailure(d) };
    this.decks = [new Deck(ctx, this.master, 'A', events), new Deck(ctx, this.master, 'B', events)];
    this.radio = new RadioPlayer(ctx, this.radioBus, (s) => { this.radioState = s; this.emit(); });
    ctx.onstatechange = () => {
      // Recuperación ante interrupciones del sistema (llamadas, cambio de dispositivo, etc.)
      if (ctx.state !== 'running' && this.mode === 'playing') {
        this.addLog('ctxInterrupted', { state: ctx.state });
        setTimeout(() => this.mode === 'playing' && ctx.resume().catch(() => {}), 300);
      }
      this.emit();
    };
    this.ticker = createTicker(100, () => this.safeTick());
    if (typeof document !== 'undefined') {
      const kick = () => { if (this.mode === 'playing' && ctx.state !== 'running') ctx.resume().catch(() => {}); };
      document.addEventListener('visibilitychange', kick);
      window.addEventListener('focus', kick);
    }
  }

  get curDeck() { return this.decks[this.cur]; }
  get otherDeck() { return this.decks[1 - this.cur]; }

  // ------------------------------------------------------------ pistas
  addFiles(fileList) {
    const files = Array.from(fileList || []);
    let added = 0, rejected = 0;
    for (const file of files) {
      if (!isAudioFile(file)) { rejected++; continue; }
      const track = {
        id: 't' + ++trackSeq,
        file,
        name: file.name,
        title: file.name.replace(/\.[^.]+$/, ''),
        artist: '',
        duration: null,
        status: 'pending',
        playState: 'queued',
        analysis: null,
        error: null,
      };
      this.tracks.push(track);
      this.analyzer.enqueue(track);
      added++;
    }
    if (rejected) this.notify(`${rejected} archivo(s) ignorado(s): no son audio compatible`, 'warn');
    if (added) this.addLog('tracksAdded', { count: added });
    this.emit();
    return added;
  }

  removeTrack(id) {
    const t = this.tracks.find((x) => x.id === id);
    if (!t) return;
    const inUse = this.decks.some((d) => d.track?.id === id && d.playing) || this.next?.track.id === id;
    if (inUse) { this.notify('No se puede quitar una pista que está sonando o preparada', 'warn'); return; }
    this.tracks = this.tracks.filter((x) => x.id !== id);
    this.analyzer.queue = this.analyzer.queue.filter((x) => x.id !== id);
    this.emit();
  }

  onTrackUpdate(track) {
    if (track.status === 'error') {
      this.stats.errors++;
      this.addLog('analysisError', { track: track.name, error: track.error });
      this.notify(`No se pudo analizar "${track.name}": ${track.error}`, 'error');
    }
    if (track.status === 'ready') {
      this.addLog('analyzed', { track: track.name, bpm: track.analysis.bpm, key: track.analysis.key?.camelot, cache: !!track.fromCache });
      if (this.mode === 'waiting') { this.beginPlayback(); this.scheduleReconsider(); }
      else if (this.mode === 'playing' || this.mode === 'paused') this.scheduleReconsider();
    }
    this.emit();
  }

  // ------------------------------------------------------------ controles
  async start() {
    this.ensureContext();
    if (this.sourceMode === 'radio') this.stopRadio();
    if (this.sourceMode === 'youtube') this.stopYouTube();
    if (this.mode === 'paused') return this.resume();
    if (this.mode === 'playing' || this.mode === 'waiting') return;
    await this.ctx.resume().catch(() => {});
    this.playedIds.clear();
    this.recentIds = [];
    this.cycleSeed++;
    this.sessionStartCtx = this.ctx.currentTime;
    this.sessionStartWall = Date.now();
    this.mode = 'waiting';
    this.addLog('partyStart');
    this.emit();
    this.beginPlayback();
  }

  async pause() {
    if (this.sourceMode === 'radio') { this.radio?.pause(); this.emit(); return; }
    if (this.sourceMode === 'youtube') { this.yt.pause(); return; }
    if (this.mode !== 'playing') return;
    this.mode = 'paused';
    this.addLog('pause');
    await this.ctx.suspend(); // congela todo: audio, automatizaciones y reloj de mezcla
    this.emit();
  }

  async resume() {
    if (this.sourceMode === 'radio') { await this.radio?.resume(); this.emit(); return; }
    if (this.sourceMode === 'youtube') { this.yt.resume(); return; }
    if (this.mode !== 'paused') return;
    await this.ctx.resume();
    this.mode = 'playing';
    this.addLog('resume');
    this.emit();
  }

  async stop() {
    if (this.sourceMode === 'radio') { this.stopRadio(); return; }
    if (this.sourceMode === 'youtube') { this.stopYouTube(); return; }
    if (!this.ctx || this.mode === 'idle') return;
    const wasPaused = this.mode === 'paused';
    this.mode = 'idle';
    this.transition = null;
    this.visualMix = null;
    this.pending = null;
    this.skipRequested = false;
    this.recoverPending = false;
    if (wasPaused) {
      for (const d of this.decks) d.unload();
      await this.ctx.resume();
    } else {
      const t = this.ctx.currentTime;
      for (const d of this.decks) {
        holdParam(d.fader.gain, t);
        d.fader.gain.linearRampToValueAtTime(0, t + 0.35);
        d.stopAt(t + 0.4);
      }
      await new Promise((r) => setTimeout(r, 450));
      for (const d of this.decks) d.unload();
    }
    for (const d of this.decks) d.resetParams();
    if (this.next) this.next = null;
    for (const t of this.tracks) if (t.playState === 'playing' || t.playState === 'next') t.playState = 'queued';
    this.addLog('stop');
    this.flushStats();
    this.emit();
  }

  skip() {
    if (this.sourceMode === 'youtube') return this.yt.skip();
    if (this.mode !== 'playing' || this.sourceMode !== 'local') return false;
    if (this.transition) return false; // ya está mezclando
    if (this.pending?.executed) return false;
    this.skipRequested = true;
    this.addLog('skipRequested');
    if (this.next) this.planNext('skip');
    else this.prepareNext();
    this.emit();
    return true;
  }

  setVolume(v) {
    this.prefs.volume = v;
    if (this.vol) this.vol.gain.setTargetAtTime(v * v, this.ctx.currentTime, 0.03);
    this.radio?.setVolume(v);
    this.yt.setVolume(v);
    this.emit();
  }

  setPref(key, value) {
    this.prefs[key] = value;
    if (key === 'volume') return this.setVolume(value);
    if (['autoMix', 'trackLength'].includes(key) && this.next && !this.isLocked()) this.planNext(this.skipRequested ? 'skip' : 'auto');
    if (key === 'smartShuffle') { this.scheduleReconsider(0); this.yt.shuffle = value; }
    if (key === 'autoMix') this.yt.fadeLen = value ? 8 : 1.5;
    this.emit();
  }

  isLocked() {
    if (this.transition || this.pending?.executed) return true;
    if (this.pending && this.ctx && this.pending.startCtx - this.ctx.currentTime < LOCK_WINDOW) return true;
    return false;
  }

  // ------------------------------------------------------------ reproducción
  chooseCtx() {
    return {
      playedIds: this.playedIds,
      recentIds: this.recentIds,
      smartShuffle: this.prefs.smartShuffle,
      sessionMinutes: this.ctx ? (this.ctx.currentTime - this.sessionStartCtx) / 60 : 0,
      excludeIds: this.failedIds,
      jitter: (t) => hash01(t.id + ':' + this.cycleSeed + ':' + this.playedIds.size),
    };
  }

  async loadDeck(deck, track) {
    const token = ++deck.loadToken;
    const ab = await track.file.arrayBuffer();
    if (this.debug.failNextDecode) { this.debug.failNextDecode = false; throw new Error('fallo de decodificación simulado'); }
    const buffer = await Promise.race([
      this.ctx.decodeAudioData(ab),
      new Promise((_, rej) => setTimeout(() => rej(new Error('decodificación demasiado lenta')), DECODE_TIMEOUT)),
    ]);
    if (deck.loadToken !== token) throw Object.assign(new Error('cancelado'), { cancelled: true });
    deck.load(track, buffer);
  }

  markTrackFailed(track, err) {
    this.failedIds.add(track.id);
    track.playState = 'error';
    track.error = err?.message || String(err);
    this.stats.errors++;
    this.addLog('decodeError', { track: track.name, error: track.error });
    this.notify(`Se omitió "${track.title}": ${track.error}`, 'error');
  }

  async beginPlayback() {
    if (this.mode !== 'waiting' || this.starting) return;
    const first = chooseNext(null, this.tracks, this.chooseCtx());
    if (!first) { this.emit(); return; }
    this.starting = true;
    const deck = this.decks[0];
    try {
      deck.unload();
      await this.loadDeck(deck, first);
    } catch (e) {
      this.starting = false;
      if (!e.cancelled) this.markTrackFailed(first, e);
      return this.beginPlayback();
    }
    this.starting = false;
    if (this.mode !== 'waiting') { deck.unload(); return; }
    this.cur = 0;
    this.startDeckNow(deck, first.analysis.startSound, 0.08);
    this.mode = 'playing';
    this.emit();
    this.prepareNext();
  }

  /** Arranca un deck de inmediato (inicio de fiesta o recuperación) */
  startDeckNow(deck, offset, fadeIn = 0.08) {
    const t = this.ctx.currentTime + 0.06;
    deck.resetParams(t - 0.01);
    deck.start(t, Math.max(0, offset - 0.01), 1);
    deck.fader.gain.setValueAtTime(0, t);
    deck.fader.gain.linearRampToValueAtTime(1, t + fadeIn);
    this.cur = this.decks.indexOf(deck);
    this.markPlaying(deck.track);
  }

  markPlaying(track) {
    this.hasPlayed = true;
    track.playState = 'playing';
    track.startedAtWall = Date.now();
    this.stats.tracksPlayed++;
    this.addLog('trackStart', { track: track.name, bpm: track.analysis.bpm, deck: this.curDeck.name });
  }

  async prepareNext() {
    if (this.mode !== 'playing' && this.mode !== 'paused') return;
    if (this.preparing || this.transition || this.next) return;
    const A = this.curDeck;
    if (!A.track) return;
    let cand = chooseNext(A.track, this.tracks, this.chooseCtx());
    if (!cand) {
      // Otras pistas aún en análisis: esperar (el bucle de control reintenta) en vez de repetir la actual
      const analyzing = this.tracks.some((t) => t.status === 'pending' || t.status === 'analyzing');
      const remaining = A.expectedEnd - this.ctx.currentTime;
      if (analyzing && remaining > 25) return;
      // única pista disponible: se vuelve a mezclar consigo misma
      if (A.track.status === 'ready' && !this.failedIds.has(A.track.id)) cand = A.track;
    }
    if (!cand) return;
    this.preparing = true;
    const B = this.otherDeck;
    try {
      B.unload();
      await this.loadDeck(B, cand);
    } catch (e) {
      this.preparing = false;
      if (e.cancelled) return;
      this.markTrackFailed(cand, e);
      return this.prepareNext();
    }
    this.preparing = false;
    if (this.mode !== 'playing' && this.mode !== 'paused') { B.unload(); return; }
    if (this.curDeck !== A) { B.unload(); return this.prepareNext(); }
    this.next = { track: cand, deck: B };
    if (cand.playState !== 'playing') cand.playState = 'next';
    this.addLog('nextPrepared', { track: cand.name, deck: B.name });
    if (this.recoverPending) {
      this.recoverPending = false;
      this.next = null;
      this.startDeckNow(B, cand.analysis.mixIn, 0.3);
      this.stats.recoveries++;
      this.addLog('recovered', { how: 'nueva pista tras fallo' });
      A.unload();
      this.emit();
      return this.prepareNext();
    }
    this.planNext(this.skipRequested ? 'skip' : 'auto');
  }

  planNext(mode = 'auto') {
    if (!this.next || this.transition) return;
    const A = this.curDeck;
    const B = this.next.deck;
    if (!A.playing || !A.analysis || !B.analysis) return;
    const now = this.ctx.currentTime;
    const finalRateA = A.rateEvents.length ? A.rateEvents[A.rateEvents.length - 1].r : 1;
    const plan = planTransition(A.analysis, B.analysis, {
      posA: A.position(now),
      rateA: finalRateA,
      mode,
      autoMix: this.prefs.autoMix,
      trackLength: this.testTrackSeconds ?? this.prefs.trackLength,
      minLead: mode === 'skip' ? 0.6 : 3,
    });
    const startCtx = A.timeAtPosition(plan.exitTime);
    this.pending = { plan, startCtx, executed: false, mode };
    this.addLog('planned', { technique: plan.technique, bars: plan.bars, exitTime: +plan.exitTime.toFixed(3), in: +(startCtx - now).toFixed(2), to: B.track.name, reasons: plan.reasons });
    this.emit();
  }

  // ------------------------------------------------------------ ejecución de transiciones
  executeTransition(forceEmergency = false) {
    const A = this.curDeck;
    const B = this.next.deck;
    const a = A.analysis, b = B.analysis;
    const now = this.ctx.currentTime;
    this.pending.executed = true;
    A.holdRate(now);
    const rA = A.rateAt(now);
    const pos = A.position(now);
    let plan = this.pending.plan;
    let T0;
    const opts = { posA: pos, rateA: rA, autoMix: this.prefs.autoMix, trackLength: this.prefs.trackLength };
    if (forceEmergency || !A.playing || !plan || !a) {
      // recuperación: fundido inmediato hacia la pista preparada (no requiere análisis de A)
      plan = { technique: 'fade', bars: 0, exitTime: pos, exitBar: null, entryTime: b.mixIn, durationReal: A.playing ? 1.5 : 0.4, rateB: 1, reasons: ['recuperación automática'], keyLabel: '-' };
      T0 = now + 0.08;
    } else if ((T0 = now + (plan.exitTime - pos) / rA) < now + 0.1) {
      // llegamos tarde (p. ej. pestaña congelada): replanificar al siguiente compás posible
      this.addLog('lateReplan', { lateBy: +(now - T0).toFixed(3) });
      plan = planTransition(a, b, { ...opts, mode: 'skip', minLead: 0.4 });
      T0 = now + (plan.exitTime - pos) / rA;
      if (T0 < now + 0.08) { plan = planTransition(a, b, { ...opts, mode: 'emergency', minLead: 0.12 }); T0 = now + 0.12; }
    }
    B.resetParams(now);
    const beatA = a.beatPeriod / rA;
    let endCtx, visualSwitch, mixEnd, Tb = T0;

    if (plan.technique === 'blend') {
      const rateB = (rA * a.bpm) / (b.bpm * plan.tempoMult);
      const D = (plan.bars * a.barDur) / rA;
      const Tm = T0 + D / 2;
      const T1 = T0 + D;
      B.start(T0, plan.entryTime, rateB);
      // B entra: volumen sube con curva de potencia constante, graves cortados y agudos suaves
      B.fader.gain.setValueCurveAtTime(equalPowerCurve(true), T0, D / 2);
      B.low.gain.setValueAtTime(-26, T0);
      B.high.gain.setValueAtTime(-8, T0);
      B.high.gain.linearRampToValueAtTime(0, Tm);
      // A: medios ligeramente atenuados durante la superposición
      A.mid.gain.setValueAtTime(0, T0);
      A.mid.gain.linearRampToValueAtTime(-4, Tm);
      // Intercambio de graves exactamente en el compás central (sin dos bombos a la vez)
      const sw = Math.min(beatA / 2, 0.25);
      A.low.gain.setValueAtTime(0, Tm - sw);
      A.low.gain.linearRampToValueAtTime(-26, Tm);
      B.low.gain.setValueAtTime(-26, Tm);
      B.low.gain.linearRampToValueAtTime(0, Tm + sw);
      // A sale
      A.high.gain.setValueAtTime(0, Tm);
      A.high.gain.linearRampToValueAtTime(-10, T1);
      A.fader.gain.setValueAtTime(1, Tm - 0.002);
      A.fader.gain.setValueCurveAtTime(equalPowerCurve(false), Tm, D / 2);
      A.stopAt(T1 + 0.05);
      endCtx = T1 + 0.1;
      visualSwitch = Tm;
      mixEnd = T1;
      plan.rateB = rateB;
    } else if (plan.technique === 'echo') {
      const build = plan.entryDelayReal || 2 * a.barDur / rA;
      Tb = T0 + build;
      // A: filtro paso alto ascendente + eco a 3/4 de beat, luego corte seco en el compás
      A.delay.delayTime.setValueAtTime(Math.min(1.9, beatA * 0.75), T0);
      A.feedback.gain.setValueAtTime(0.45, T0);
      A.send.gain.setValueAtTime(0, T0);
      A.send.gain.linearRampToValueAtTime(0.7, Tb);
      A.hp.frequency.setValueAtTime(10, T0);
      A.hp.frequency.exponentialRampToValueAtTime(900, Tb);
      A.fader.gain.setValueAtTime(1, Tb - 0.03);
      A.fader.gain.linearRampToValueAtTime(0, Tb + 0.02);
      A.send.gain.setValueAtTime(0.7, Tb);
      A.send.gain.linearRampToValueAtTime(0, Tb + 0.05);
      A.feedback.gain.setValueAtTime(0.45, Tb + 2.5);
      A.feedback.gain.linearRampToValueAtTime(0, Tb + 4);
      A.stopAt(Tb + 0.1);
      // B entra en su primer downbeat justo en el inicio de frase
      B.start(Tb, plan.entryTime, 1);
      B.fader.gain.setValueAtTime(0, Tb);
      B.fader.gain.linearRampToValueAtTime(1, Tb + 0.03);
      const beatB = b.beatPeriod;
      B.low.gain.setValueAtTime(-14, Tb);
      B.low.gain.linearRampToValueAtTime(0, Tb + beatB * 2);
      endCtx = Tb + 4.1; // deja sonar la cola del eco antes de reutilizar el deck
      visualSwitch = Tb;
      mixEnd = Tb + beatB * 2;
    } else {
      const D = plan.durationReal;
      const entry = this.prefs.autoMix ? plan.entryTime : Math.max(0, b.startSound - 0.01);
      B.start(T0, entry, 1);
      B.fader.gain.setValueCurveAtTime(equalPowerCurve(true), T0, D);
      if (A.playing) {
        const g = A.fader.gain.value || 1;
        holdParam(A.fader.gain, now, g);
        A.fader.gain.setValueCurveAtTime(Float32Array.from(equalPowerCurve(false), (v) => v * g), T0, D);
        A.low.gain.setValueAtTime(0, T0);
        A.low.gain.linearRampToValueAtTime(-20, T0 + D * 0.6);
        A.stopAt(T0 + D + 0.05);
      }
      endCtx = T0 + D + 0.1;
      visualSwitch = T0 + D / 2;
      mixEnd = T0 + D;
    }

    this.transition = { plan, from: A, to: B, T0, Tb, endCtx, visualSwitch, mixEnd, track: B.track, fromTrack: A.track, mode: this.pending.mode };
    // datos para la coreografía del avatar (se mantienen hasta terminar el festejo)
    {
      const swapT = plan.technique === 'blend' ? visualSwitch : plan.technique === 'echo' ? Tb : T0 + (mixEnd - T0) / 2;
      const barB = b.barDur / (plan.rateB || 1);
      this.visualMix = {
        technique: plan.technique, from: A, to: B, T0, mixEnd, swapT, fromSide: this.decks.indexOf(A), toSide: this.decks.indexOf(B),
        celebrateEnd: mixEnd + Math.max(2.5, Math.min(5, 2 * barB)),
      };
    }
    this.addLog('transitionStart', {
      technique: plan.technique, bars: plan.bars, T0: +T0.toFixed(3), mixEnd: +mixEnd.toFixed(3),
      from: A.track.name, to: B.track.name, rateB: +(plan.rateB || 1).toFixed(4),
      exitBar: plan.exitBar, exitTime: +plan.exitTime.toFixed(3), entryTime: plan.entryTime, mode: this.pending.mode,
      bpmA: +(a.bpm * rA).toFixed(2), bpmB: +b.bpm.toFixed(2),
    });
    this.emit();
  }

  finalizeTransition() {
    const tr = this.transition;
    const A = tr.from, B = tr.to;
    const t = this.ctx.currentTime;
    A.stopNow();
    A.resetParams(t);
    const prevTrack = A.track;
    if (prevTrack && prevTrack !== B.track) prevTrack.playState = 'played';
    if (prevTrack) {
      this.playedIds.add(prevTrack.id);
      this.recentIds.push(prevTrack.id);
      if (this.recentIds.length > 200) this.recentIds.shift();
    }
    A.unload();
    this.cur = this.decks.indexOf(B);
    this.next = null;
    this.pending = null;
    this.transition = null;
    this.skipRequested = false;
    this.stats.transitions++;
    this.celebrateUntil = t + 3.5;
    this.markPlaying(B.track);
    // Volver progresivamente al tempo original de la nueva pista (32 compases)
    const r = B.rateAt(t);
    if (Math.abs(r - 1) > 0.002 && B.analysis) {
      const dur = (32 * B.analysis.barDur) / r;
      B.rampRate(t + 0.05, t + 0.05 + dur, 1);
    }
    this.addLog('transitionEnd', { technique: tr.plan.technique, now: B.track.name });
    if (this.stats.transitions % 5 === 0) this.flushStats();
    this.emit();
    this.prepareNext();
  }

  onDeckFailure(deck) {
    if (this.mode !== 'playing' && this.mode !== 'paused') return;
    this.stats.errors++;
    this.addLog('playbackError', { deck: deck.name, track: deck.track?.name });
    const isCurrent = deck === this.curDeck;
    if (this.transition && deck === this.transition.from) return; // A terminó durante la mezcla: B ya suena
    if (this.transition && deck === this.transition.to) {
      // la pista entrante falló: abortar mezcla y mantener la actual si sigue sonando
      this.transition = null; this.pending = null; this.next = null;
      if (deck.track) this.markTrackFailed(deck.track, new Error('falló durante la mezcla'));
      deck.unload();
      if (!this.curDeck.playing) this.recover();
      else { holdParam(this.curDeck.fader.gain, this.ctx.currentTime); this.curDeck.fader.gain.linearRampToValueAtTime(1, this.ctx.currentTime + 0.3); this.prepareNext(); }
      return;
    }
    if (isCurrent) this.recover();
  }

  /** La pista actual dejó de sonar inesperadamente: continuar con la siguiente sin perder el estado */
  recover() {
    this.notify('Se recuperó la reproducción tras un error', 'warn');
    if (this.next && !this.pending?.executed) {
      this.pending = { plan: null, startCtx: 0, executed: false, mode: 'emergency' };
      this.stats.recoveries++;
      this.addLog('recovered', { how: 'pista preparada' });
      this.executeTransition(true);
      return;
    }
    this.recoverPending = true;
    if (!this.preparing) this.prepareNext();
  }

  // ------------------------------------------------------------ bucle de control
  safeTick() {
    try {
      this.tick();
    } catch (e) {
      this.stats.errors++;
      this.addLog('tickError', { error: String(e?.message || e) });
      console.error(e);
    }
  }

  tick() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.monitorLevels(t);
    if (this.mode === 'playing' && this.sourceMode === 'local') {
      const tr = this.transition;
      if (tr) {
        if (t >= tr.endCtx) this.finalizeTransition();
      } else if (this.pending && !this.pending.executed && this.next) {
        if (t >= this.pending.startCtx - LOOKAHEAD) this.executeTransition();
      } else if (!this.next && !this.preparing) {
        if (!this.lastPrepTry || t - this.lastPrepTry > 2) { this.lastPrepTry = t; this.prepareNext(); }
      }
      // Vigilancia: el deck actual debería estar sonando
      if (!this.transition && !this.curDeck.playing && !this.recoverPending && !this.starting) {
        if (this.curDeck.track) this.addLog('watchdog', { reason: 'deck detenido' });
        this.recover();
      }
    }
    if (t - this.lastEmit > 0.25) { this.lastEmit = t; this.emit(); }
  }

  monitorLevels(t) {
    const dt = this.monitor.lastTick ? t - this.monitor.lastTick : 0;
    this.monitor.lastTick = t;
    if (!this.analyser || this.mode !== 'playing' || this.sourceMode !== 'local' || this.ctx.state !== 'running') {
      this.monitor.silentAcc = 0;
      return;
    }
    this.analyser.getFloatTimeDomainData(this.timeBuf);
    let s = 0;
    for (let i = 0; i < this.timeBuf.length; i++) s += this.timeBuf[i] * this.timeBuf[i];
    const rms = Math.sqrt(s / this.timeBuf.length) / Math.max(0.05, this.prefs.volume ** 2);
    if (rms < 0.0015 && this.curDeck.playing) {
      this.monitor.silentAcc += dt;
      if (this.monitor.silentAcc > 0.3 && !this.monitor.silenceFlag) {
        this.monitor.silenceFlag = true;
        this.stats.silences++;
        this.addLog('silence', { track: this.curDeck.track?.name, pos: +this.curDeck.position(t).toFixed(2) });
      }
    } else {
      this.monitor.silentAcc = 0;
      this.monitor.silenceFlag = false;
    }
    // Superposición incorrecta: dos decks audibles fuera de una transición
    const audible = this.decks.filter((d) => d.playing && d.fader.gain.value > 0.02).length;
    if (audible > 1 && !this.transition && !this.starting) {
      if (!this.monitor.overlapFlag) {
        this.monitor.overlapFlag = true;
        this.stats.overlaps++;
        this.addLog('overlap', { decks: this.decks.map((d) => [d.name, d.playing, +d.fader.gain.value.toFixed(3)]) });
      }
    } else this.monitor.overlapFlag = false;
  }

  scheduleReconsider(delay = 1500) {
    clearTimeout(this.reconsiderTimer);
    this.reconsiderTimer = setTimeout(() => this.reconsiderNext(), delay);
  }

  /** Al llegar pistas nuevas o cambiar preferencias, reevaluar la siguiente si aún hay margen */
  reconsiderNext() {
    if (this.mode !== 'playing' && this.mode !== 'paused') return;
    if (!this.next) { if (!this.preparing) this.prepareNext(); return; }
    if (this.preparing || this.transition || this.pending?.executed) return;
    const A = this.curDeck;
    const cand = chooseNext(A.track, this.tracks, this.chooseCtx());
    const selfReplay = this.next.track.id === A.track?.id;
    if (selfReplay && cand && this.pending && !this.pending.executed && this.pending.startCtx - this.ctx.currentTime > 6) {
      // sustituir la repetición de la misma pista aunque falte poco
    } else if (this.isLocked()) return;
    if (cand && cand.id !== this.next.track.id) {
      this.addLog('nextChanged', { from: this.next.track.name, to: cand.name });
      if (this.next.track.playState === 'next') this.next.track.playState = this.playedIds.has(this.next.track.id) ? 'played' : 'queued';
      this.next.deck.unload();
      this.next = null;
      this.pending = null;
      this.prepareNext();
    }
  }

  // ------------------------------------------------------------ radio
  async playRadio(station) {
    this.ensureContext();
    await this.ctx.resume().catch(() => {});
    if (this.sourceMode === 'youtube') this.stopYouTube();
    if (this.mode !== 'idle') await this.stop();
    this.sourceMode = 'radio';
    this.liveBeat.reset();
    this.radio.setVolume(this.prefs.volume);
    this.emit();
    try {
      await this.radio.play(station);
      this.addLog('radioPlaying', { station: station.name, analyzed: this.radio.analyzed });
    } catch (e) {
      this.addLog('radioError', { station: station.name, error: e.message });
      throw e;
    }
  }

  stopRadio() {
    this.radio?.stop();
    this.sourceMode = 'local';
    this.emit();
  }

  // ------------------------------------------------------------ YouTube
  async startYouTube() {
    if (this.sourceMode === 'radio') this.stopRadio();
    if (this.sourceMode === 'local' && this.mode !== 'idle') await this.stop();
    this.sourceMode = 'youtube';
    this.yt.shuffle = this.prefs.smartShuffle;
    this.yt.fadeLen = this.prefs.autoMix ? 8 : 1.5;
    this.yt.setVolume(this.prefs.volume);
    this.emit();
    try {
      await this.yt.start();
      this.hasPlayed = true;
      this.addLog('ytStart');
    } catch (e) {
      this.sourceMode = 'local';
      this.emit();
      throw e;
    }
  }

  stopYouTube() {
    this.yt.stop();
    this.sourceMode = 'local';
    this.emit();
  }

  // ------------------------------------------------------------ visual / avatar
  /** Llamado en cada frame por el avatar: niveles reales del audio + fase de beat */
  getVisual() {
    const ctx = this.ctx;
    const out = {
      mode: 'idle', beatPhase: 0, barPhase: 0, bpm: 0, beatInBar: 0, barIndex: 0, phrase: 0, intensity: 0, bass: 0, kick: 0, groove: 0,
      section: 'main', build: 0, impact: 0, mixing: false, mixProgress: 0, cue: 0, technique: null, swap: 0, sinceSwap: 99,
      celebrate: false, celebrateBeat: 0, fromSide: 0, toSide: 1, trackKey: '', rateA: 1, rateB: 1, analyzed: true,
    };
    const L = this.levels;
    if (this.sourceMode === 'youtube') {
      // Sin acceso al audio de YouTube (iframe de otro origen): ritmo genérico, pero las animaciones
      // de cambio de canción siguen el fundido real entre los dos reproductores.
      const y = this.yt;
      out.analyzed = false;
      const wall = performance.now() / 1000;
      if (y.state === 'playing') {
        out.mode = 'dance';
        const beats = wall / 0.5;
        Object.assign(out, { beatPhase: beats % 1, barPhase: (beats / 4) % 1, beatInBar: Math.floor(beats) % 4, barIndex: Math.floor(beats / 4), bpm: 120, intensity: 0.55, groove: 0.6 });
        out.phrase = Math.floor(out.barIndex / 8);
        out.trackKey = y.curItem?.key || '';
        out.fromSide = y.cur || 0; out.toSide = 1 - out.fromSide;
        const P = y.players?.[y.cur];
        const d = P?.getDuration?.() || 0, ct = P?.getCurrentTime?.() || 0;
        const fl = this.prefs.autoMix ? 8 : 1.5;
        if (y.fade?.start) {
          const p = y.fadeProgress || 0;
          Object.assign(out, { mode: 'mix', mixing: true, mixProgress: p, technique: 'fade', fromSide: y.fade.from, toSide: y.fade.to });
          const sw = (p - 0.5) * y.fade.dur;
          out.sinceSwap = sw; out.swap = sw >= 0 ? Math.exp(-sw * 3) : 0;
        } else if (Date.now() < (y.celebrateUntil || 0)) {
          const since = 3.5 - ((y.celebrateUntil - Date.now()) / 1000);
          Object.assign(out, { mode: 'celebrate', celebrate: true, celebrateBeat: since / 0.5 });
        } else if (d > 0 && d - ct < fl + 4) out.cue = Math.max(0, Math.min(1, 1 - (d - ct - fl) / 4));
      } else out.mode = y.state === 'loading' ? 'wait' : 'rest';
      L.intensity = out.intensity;
      return out;
    }
    if (!ctx) return out;
    const t = ctx.currentTime;
    // Lo que se oye ahora fue programado hace "latencia de salida" segundos: el baile se compensa
    // para coincidir con el sonido real (importante con parlantes Bluetooth).
    const lat = Math.max(0, Math.min(0.5, (ctx.outputLatency || 0) + (ctx.baseLatency || 0)));
    const tv = t - lat;
    // niveles medidos sobre la salida real
    let bass = 0, rms = 0;
    if (this.analyser && ctx.state === 'running') {
      this.analyser.getByteFrequencyData(this.freq);
      const binHz = ctx.sampleRate / this.analyser.fftSize;
      const nb = Math.max(2, Math.round(150 / binHz));
      for (let i = 1; i <= nb; i++) bass += this.freq[i];
      bass /= nb * 255;
      this.analyser.getFloatTimeDomainData(this.timeBuf);
      let s = 0;
      for (let i = 0; i < this.timeBuf.length; i += 2) s += this.timeBuf[i] * this.timeBuf[i];
      rms = Math.sqrt(s / (this.timeBuf.length / 2)) / Math.max(0.05, this.prefs.volume ** 2);
    }
    // golpe de bombo real: subida brusca de graves (envolvente que decae)
    const flux = Math.max(0, bass - (L.bassPrev ?? bass));
    L.bassPrev = bass;
    L.kick = Math.max((L.kick || 0) * 0.86, Math.min(1, flux * 6));
    L.bass += (bass - L.bass) * 0.35;
    L.bassSlow = (L.bassSlow ?? 0) + (bass - (L.bassSlow ?? 0)) * 0.03;
    L.rms += (rms - L.rms) * 0.2;
    const loud = Math.max(0, Math.min(1, (20 * Math.log10(L.rms + 1e-6) + 36) / 28));
    out.bass = L.bass;
    out.kick = L.kick;
    out.groove = Math.max(0, Math.min(1, (L.bassSlow - 0.12) / 0.4)); // ¿hay bombo/bajo sonando?

    if (this.sourceMode === 'radio') {
      const playing = this.radioState.state === 'playing';
      out.mode = playing ? 'dance' : this.radioState.state === 'connecting' || this.radioState.state === 'reconnecting' ? 'wait' : 'rest';
      out.analyzed = !!this.radio?.analyzed;
      if (playing) this.hasPlayed = true;
      if (!playing && !this.hasPlayed && this.radioState.state === 'stopped') out.mode = 'idle';
      if (playing && out.analyzed) {
        this.liveBeat.feed(t, bass);
        const li = this.liveBeat.info(tv);
        Object.assign(out, li);
        const beats = (tv - this.liveBeat.phaseT) / this.liveBeat.period;
        out.beatInBar = ((Math.floor(beats) % 4) + 4) % 4;
        out.barIndex = Math.floor(beats / 4);
        out.intensity = Math.min(1, 0.25 + 0.75 * loud);
      } else if (playing) {
        // emisora sin acceso a las muestras (sin CORS): ritmo genérico moderado, señalado en la interfaz
        const beats = t / 0.5;
        Object.assign(out, { beatPhase: beats % 1, barPhase: (beats / 4) % 1, beatInBar: Math.floor(beats) % 4, barIndex: Math.floor(beats / 4), bpm: 120, intensity: 0.5, groove: 0.6 });
      }
      out.phrase = Math.floor(out.barIndex / 8);
      out.trackKey = this.radio?.station?.id || 'radio';
      L.intensity = out.intensity;
      return out;
    }

    if (this.mode === 'idle') { out.mode = this.hasPlayed ? 'rest' : 'idle'; return out; }
    if (this.mode === 'paused') { out.mode = 'rest'; return out; }
    const tr = this.transition;
    const vm = this.visualMix;
    // (al final de una mezcla el deck saliente ya paró unos ms antes de intercambiarse: no es una espera)
    if (this.mode === 'waiting' || (!this.curDeck.playing && !(tr && tr.to.playing))) { out.mode = 'wait'; return out; }
    const deck = vm && vm.to.playing && tv >= vm.swapT ? vm.to : (vm && vm.from.playing && tv < vm.swapT ? vm.from : this.curDeck);
    const bi = deck.beatInfo(tv) || this.curDeck.beatInfo(t);
    const a = deck.analysis;
    if (bi) {
      Object.assign(out, { beatPhase: bi.beatPhase, barPhase: bi.barPhase, bpm: bi.bpm, beatInBar: bi.beatInBar, barIndex: bi.barIndex });
      out.phrase = Math.floor((bi.barIndex - (a?.phraseOffset || 0)) / 8);
      // sección de la canción según la energía analizada por compás
      const E = a?.barEnergy;
      if (E && E.length) {
        const j = Math.max(0, Math.min(E.length - 1, bi.barIndex));
        const main = a.mainLevel;
        const rel = E[j] - main;
        if (rel < -4) out.section = 'break';
        // subida: dentro de un tramo flojo y la energía salta en los próximos 1-4 compases
        for (let k = 1; k <= 4 && j + k < E.length; k++) {
          if (E[j + k] - E[j] >= 4 && E[j + k] >= main - 2) {
            out.section = 'build';
            out.build = Math.max(0, Math.min(1, 1 - (k - bi.barPhase) / 4));
            break;
          }
        }
        // impacto: primer beat del compás donde entra el "drop"
        if (j > 0 && E[j] - E[j - 1] >= 4 && rel >= -2) out.impact = Math.max(0, 1 - bi.barPhase * 4);
      }
    }
    out.trackKey = deck.track?.id || '';
    const energyA = a?.energy ?? 0.5;
    // intensidad = sonoridad real medida + golpe de graves + carácter de la pista
    out.intensity = Math.max(0, Math.min(1, 0.55 * loud + 0.3 * Math.min(1, L.bass * 1.4) + 0.15 * energyA));
    L.intensity = out.intensity;
    out.mode = 'dance';
    out.fromSide = this.cur;
    out.toSide = 1 - this.cur;
    // anticipación: el DJ se pone el auricular y prepara el otro plato antes de mezclar
    const startAt = vm ? vm.T0 : this.pending && !this.pending.executed && this.pending.plan ? this.pending.startCtx : null;
    if (startAt != null && a && tv < startAt) {
      const lead = Math.min(5, Math.max(1.5, 2 * a.barDur / (bi?.rate || 1)));
      out.cue = Math.max(0, Math.min(1, 1 - (startAt - tv) / lead));
      out.technique = vm ? vm.technique : this.pending.plan.technique;
    }
    if (vm) {
      // después de la mezcla, el plato "actual" pasa a ser el que entró
      if (tv > vm.mixEnd) { out.fromSide = vm.toSide; out.toSide = vm.fromSide; } else { out.fromSide = vm.fromSide; out.toSide = vm.toSide; }
      out.technique = vm.technique;
      out.sinceSwap = tv - vm.swapT;
      out.swap = out.sinceSwap >= 0 ? Math.exp(-out.sinceSwap * 3) : 0;
      if (tv >= vm.T0 && tv <= vm.mixEnd) {
        out.mixing = true;
        out.mode = 'mix';
        out.cue = 0;
        out.mixProgress = Math.max(0, Math.min(1, (tv - vm.T0) / Math.max(0.1, vm.mixEnd - vm.T0)));
      } else if (tv > vm.mixEnd && tv < vm.celebrateEnd) {
        out.celebrate = true;
        out.mode = 'celebrate';
        out.celebrateBeat = (tv - vm.mixEnd) / Math.max(0.25, 60 / (out.bpm || 120));
      } else if (tv >= vm.celebrateEnd && !tr) this.visualMix = null;
    }
    out.rateA = this.decks[0].playing ? this.decks[0].rateAt(t) : 0;
    out.rateB = this.decks[1].playing ? this.decks[1].rateAt(t) : 0;
    return out;
  }

  // ------------------------------------------------------------ estado para la interfaz
  buildSnapshot() {
    const ctx = this.ctx;
    const t = ctx ? ctx.currentTime : 0;
    const deckInfo = (d) => {
      if (!d || !d.track) return null;
      const a = d.analysis;
      const bi = d.playing ? d.beatInfo(t) : null;
      return {
        id: d.track.id, title: d.track.title, artist: d.track.artist, duration: a?.endSound || d.track.duration,
        pos: d.playing ? d.position(t) : 0, bpm: bi ? bi.bpm : a?.bpm, key: a?.key?.camelot, keyName: a?.key?.name,
        rate: bi ? bi.rate : 1, deck: d.name, energy: a?.energy,
      };
    };
    let current = null, next = null, mix = null;
    if (this.mode !== 'idle' && this.sourceMode === 'local') {
      const tr = this.transition;
      current = deckInfo(tr && t >= tr.visualSwitch ? tr.to : this.curDeck);
      const n = tr ? null : this.next;
      if (n) next = deckInfo(n.deck);
      if (tr) {
        const p = tr.plan;
        const mixing = t >= tr.T0 && t <= tr.mixEnd;
        mix = {
          state: mixing ? 'mixing' : t < tr.T0 ? 'armed' : 'settling',
          technique: p.technique, label: TECH_LABEL[p.technique], bars: p.bars,
          progress: Math.max(0, Math.min(1, (t - tr.T0) / Math.max(0.1, tr.mixEnd - tr.T0))),
          startsIn: Math.max(0, tr.T0 - t), reasons: p.reasons, key: p.keyLabel, rateB: p.rateB || 1,
          from: tr.fromTrack.title, to: tr.track.title,
        };
      } else if (this.pending && this.pending.plan) {
        const p = this.pending.plan;
        mix = {
          state: 'planned', technique: p.technique, label: TECH_LABEL[p.technique], bars: p.bars,
          startsIn: Math.max(0, this.pending.startCtx - t), reasons: p.reasons, key: p.keyLabel, progress: 0,
        };
      } else if (this.preparing) mix = { state: 'preparing' };
    }
    const trackList = this.tracks.map((x) => ({
      id: x.id, title: x.title, artist: x.artist, name: x.name, duration: x.analysis?.duration ?? x.duration,
      status: x.status, playState: x.playState, error: x.error, bpm: x.analysis?.bpm, key: x.analysis?.key?.camelot,
      energy: x.analysis?.energy, fromCache: x.fromCache,
    }));
    return {
      mode: this.mode,
      sourceMode: this.sourceMode,
      ctxState: ctx?.state || 'none',
      tracks: trackList,
      readyCount: this.tracks.filter((x) => x.status === 'ready').length,
      analyzingCount: this.tracks.filter((x) => x.status === 'pending' || x.status === 'analyzing').length,
      current, next, mix,
      prefs: { ...this.prefs },
      stats: { ...this.stats, sessionMinutes: ctx && this.mode !== 'idle' ? (t - this.sessionStartCtx) / 60 : 0 },
      radio: { ...this.radioState, analyzed: !!this.radio?.analyzed },
      youtube: this.yt.snapshot(),
      notices: [...this.notices],
      skipAvailable: this.sourceMode === 'youtube' ? this.yt.state === 'playing' && !this.yt.fade : this.mode === 'playing' && !this.transition && !this.pending?.executed && this.sourceMode === 'local',
    };
  }

  flushStats() {
    this.onStats?.({ ...this.stats });
  }
}
