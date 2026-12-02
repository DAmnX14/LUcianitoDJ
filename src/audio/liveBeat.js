// Seguidor de beat en tiempo real (para fuentes sin análisis previo, p. ej. radio).
// Detecta golpes de graves con umbral adaptativo y estima el tempo por intervalos entre onsets.
export class LiveBeatTracker {
  constructor() { this.reset(); }
  reset() {
    this.prev = 0; this.mean = 0; this.varr = 0.01; this.lastOnset = -1;
    this.iois = []; this.period = 0.5; this.phaseT = 0; this.confidence = 0;
  }
  feed(t, bass) {
    const flux = Math.max(0, bass - this.prev);
    this.prev = bass;
    this.mean += (flux - this.mean) * 0.05;
    this.varr += ((flux - this.mean) ** 2 - this.varr) * 0.05;
    const th = this.mean + 1.6 * Math.sqrt(this.varr);
    if (flux > th && flux > 0.02 && t - this.lastOnset > 0.28) {
      if (this.lastOnset > 0) {
        let ioi = t - this.lastOnset;
        while (ioi > 0.75) ioi /= 2;
        while (ioi < 0.33) ioi *= 2;
        this.iois.push(ioi);
        if (this.iois.length > 24) this.iois.shift();
        const s = [...this.iois].sort((a, b) => a - b);
        const med = s[Math.floor(s.length / 2)];
        this.period += (med - this.period) * 0.3;
        const dev = s.reduce((a, x) => a + Math.abs(x - med), 0) / s.length;
        this.confidence = Math.max(0, Math.min(1, 1 - dev / 0.08));
      }
      this.lastOnset = t;
      // ajuste de fase hacia el golpe detectado
      const ph = (((t - this.phaseT) / this.period) % 1 + 1) % 1;
      const err = ph > 0.5 ? ph - 1 : ph;
      this.phaseT += err * this.period * 0.5;
    }
  }
  info(t) {
    const beats = (t - this.phaseT) / this.period;
    return { beatPhase: ((beats % 1) + 1) % 1, barPhase: (((beats / 4) % 1) + 1) % 1, bpm: 60 / this.period, confidence: this.confidence };
  }
}
