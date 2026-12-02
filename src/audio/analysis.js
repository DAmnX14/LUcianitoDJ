// Análisis musical offline (puro, sin dependencias del navegador).
// Se ejecuta dentro de un Web Worker en la app y directamente en Node en las pruebas.
//
// Entrada: señal mono Float32Array + sampleRate (normalmente 22050 Hz).
// Salida: objeto serializable con BPM, rejilla de beats, compases, frases,
// energía por compás, tonalidad, sonoridad y puntos de entrada/salida.

export const ANALYSIS_VERSION = 5;

// ---------------------------------------------------------------- FFT
function makeFFT(n) {
  const levels = Math.log2(n) | 0;
  if (1 << levels !== n) throw new Error('FFT size must be power of 2');
  const cos = new Float32Array(n / 2);
  const sin = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let x = i, r = 0;
    for (let b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>>= 1; }
    rev[i] = r;
  }
  return function fft(re, im) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const halfsize = size >>> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + halfsize; j++, k += step) {
          const l = j + halfsize;
          const tre = re[l] * cos[k] + im[l] * sin[k];
          const tim = -re[l] * sin[k] + im[l] * cos[k];
          re[l] = re[j] - tre; im[l] = im[j] - tim;
          re[j] += tre; im[j] += tim;
        }
      }
    }
  };
}

function hann(n) {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}

const db = (x) => 10 * Math.log10(x + 1e-12);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = Array.from(arr).sort((a, b) => a - b);
  return s[clamp(Math.floor(p * (s.length - 1)), 0, s.length - 1)];
}

function normalize(arr) {
  let max = 0;
  for (let i = 0; i < arr.length; i++) if (arr[i] > max) max = arr[i];
  if (max > 0) for (let i = 0; i < arr.length; i++) arr[i] /= max;
  return arr;
}

// ---------------------------------------------------------------- tonalidad
const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
// Rueda Camelot: índice = nota raíz (C=0)
const CAMELOT_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const CAMELOT_MINOR = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];

function correlate(a, b) {
  const n = a.length;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let num = 0, da = 0, dbb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; dbb += y * y;
  }
  return num / Math.sqrt(da * dbb + 1e-12);
}

export function estimateKey(chroma) {
  const scores = [];
  for (let root = 0; root < 12; root++) {
    const rot = (p) => Array.from({ length: 12 }, (_, i) => p[(i - root + 12) % 12]);
    scores.push({ root, mode: 'major', r: correlate(chroma, rot(MAJOR_PROFILE)) });
    scores.push({ root, mode: 'minor', r: correlate(chroma, rot(MINOR_PROFILE)) });
  }
  scores.sort((a, b) => b.r - a.r);
  const best = scores[0];
  const camelotNum = best.mode === 'major' ? CAMELOT_MAJOR[best.root] : CAMELOT_MINOR[best.root];
  return {
    name: KEY_NAMES[best.root] + (best.mode === 'minor' ? 'm' : ''),
    root: best.root,
    mode: best.mode,
    camelot: `${camelotNum}${best.mode === 'major' ? 'B' : 'A'}`,
    camelotNum,
    camelotLetter: best.mode === 'major' ? 'B' : 'A',
    confidence: round(clamp((best.r - scores[1].r) * 4 + (best.r - 0.5), 0, 1), 2),
  };
}

// ---------------------------------------------------------------- análisis principal
export function analyzeTrack(mono, sr) {
  const duration = mono.length / sr;
  const N = 1024;
  const hop = 256;
  const fr = sr / hop; // frames por segundo
  const nFrames = Math.max(1, Math.floor((mono.length - N) / hop) + 1);
  const win = hann(N);
  const fft = makeFFT(N);
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const half = N / 2;
  const binHz = sr / N;
  const lowBin = Math.max(2, Math.round(160 / binHz));
  const prev = new Float32Array(half);

  const flux = new Float32Array(nFrames);
  const lowFlux = new Float32Array(nFrames);
  const rms = new Float32Array(nFrames);
  const lowE = new Float32Array(nFrames);
  let centroidSum = 0, centroidW = 0;

  for (let f = 0; f < nFrames; f++) {
    const off = f * hop;
    let e = 0;
    for (let i = 0; i < N; i++) {
      const s = mono[off + i] || 0;
      e += s * s;
      re[i] = s * win[i];
      im[i] = 0;
    }
    rms[f] = Math.sqrt(e / N);
    fft(re, im);
    let fl = 0, lfl = 0, le = 0, cs = 0, cw = 0;
    for (let k = 1; k < half; k++) {
      const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      const c = Math.log1p(20 * m);
      const d = c - prev[k];
      prev[k] = c;
      if (d > 0) {
        fl += d;
        if (k <= lowBin) lfl += d;
      }
      if (k <= lowBin) le += m * m;
      cs += k * binHz * m; cw += m;
    }
    flux[f] = fl;
    lowFlux[f] = lfl;
    lowE[f] = le;
    if (rms[f] > 0.01) { centroidSum += cs / (cw + 1e-9); centroidW++; }
  }
  flux[0] = 0; lowFlux[0] = 0;

  // Límites de sonido (evitar silencios al inicio/fin)
  let maxRms = 0;
  for (let f = 0; f < nFrames; f++) if (rms[f] > maxRms) maxRms = rms[f];
  const silTh = Math.max(0.0025, maxRms * 0.02); // ~ -34 dB relativo
  let sFrame = 0, eFrame = nFrames - 1;
  while (sFrame < nFrames - 1 && rms[sFrame] < silTh) sFrame++;
  while (eFrame > sFrame && rms[eFrame] < silTh) eFrame--;
  const frameTime = (f) => (f * hop + N / 2) / sr;
  const startSound = Math.max(0, (sFrame * hop) / sr);
  const endSound = Math.min(duration, (eFrame * hop + N) / sr);

  // Envolvente de onsets: flujo espectral + énfasis en graves, sin tendencia
  const env = new Float32Array(nFrames);
  normalize(flux); normalize(lowFlux);
  for (let f = 0; f < nFrames; f++) env[f] = flux[f] + 1.5 * lowFlux[f];
  const W = Math.round(fr * 0.4);
  {
    const tmp = new Float32Array(nFrames);
    let acc = 0;
    const pre = new Float64Array(nFrames + 1);
    for (let f = 0; f < nFrames; f++) { acc += env[f]; pre[f + 1] = acc; }
    for (let f = 0; f < nFrames; f++) {
      const a = Math.max(0, f - W), b = Math.min(nFrames, f + W + 1);
      const mean = (pre[b] - pre[a]) / (b - a);
      tmp[f] = Math.max(0, env[f] - mean);
    }
    env.set(tmp);
  }

  // ---------------- Tempo: autocorrelación con refuerzo armónico + prior perceptual
  const minBpm = 60, maxBpm = 200;
  const minLag = Math.floor((60 * fr) / maxBpm);
  const maxLag = Math.ceil((60 * fr) / minBpm);
  const acf = new Float32Array(maxLag * 4 + 2);
  const a0 = sFrame, a1 = eFrame;
  // Envolvente suavizada solo para la autocorrelación: los picos quedan más anchos que la
  // resolución de lag entera, así un periodo fraccionario (p. ej. 41,3 frames) no pierde peso.
  const envS = new Float32Array(nFrames);
  const K = [0.25, 0.6, 1, 0.6, 0.25];
  for (let f = 0; f < nFrames; f++) {
    let v = 0;
    for (let k = -2; k <= 2; k++) v += K[k + 2] * (env[f + k] || 0);
    envS[f] = v;
  }
  for (let L = minLag; L < acf.length; L++) {
    let s = 0;
    for (let n = a0; n + L <= a1; n++) s += envS[n] * envS[n + L];
    acf[L] = s / Math.max(1, a1 - a0 - L);
  }
  let bestL = minLag, bestS = -1;
  const scoreLag = new Float32Array(maxLag + 1);
  for (let L = minLag; L <= maxLag; L++) {
    const bpm = (60 * fr) / L;
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.75) ** 2);
    const s = (acf[L] + 0.5 * acf[2 * L] + 0.25 * acf[Math.min(acf.length - 1, 4 * L)]) * prior;
    scoreLag[L] = s;
    if (s > bestS) { bestS = s; bestL = L; }
  }
  // interpolación parabólica
  let lagF = bestL;
  if (bestL > minLag && bestL < maxLag) {
    const y0 = scoreLag[bestL - 1], y1 = scoreLag[bestL], y2 = scoreLag[bestL + 1];
    const den = y0 - 2 * y1 + y2;
    if (den !== 0) lagF = bestL + clamp((0.5 * (y0 - y2)) / den, -0.5, 0.5);
  }
  let bpm0 = (60 * fr) / lagF;
  while (bpm0 < 78) bpm0 *= 2;
  while (bpm0 > 180) bpm0 /= 2;

  // ---------------- Ajuste fino de periodo y fase (rejilla de tempo constante)
  const B = 96;
  const hist = new Float32Array(B);
  function foldScore(P) {
    hist.fill(0);
    for (let n = a0; n <= a1; n++) {
      const v = env[n];
      if (v <= 0) continue;
      const ph = (n % P) / P;
      hist[Math.floor(ph * B) % B] += v;
    }
    // suavizado circular y pico
    let best = -1, bi = 0, total = 0;
    for (let i = 0; i < B; i++) {
      const s = hist[(i - 1 + B) % B] * 0.5 + hist[i] + hist[(i + 1) % B] * 0.5;
      total += hist[i];
      if (s > best) { best = s; bi = i; }
    }
    return { score: best / (total + 1e-9), bin: bi };
  }
  let P = (60 * fr) / bpm0;
  let best = { score: -1, P, bin: 0 };
  for (let pass = 0, span = 0.015, steps = 60; pass < 3; pass++, span /= 8) {
    const center = best.P;
    for (let i = -steps / 2; i <= steps / 2; i++) {
      const p = center * (1 + (span * i) / (steps / 2));
      const r = foldScore(p);
      if (r.score > best.score) best = { score: r.score, P: p, bin: r.bin };
    }
  }
  P = best.P;
  const r = foldScore(P);
  // fase con interpolación parabólica sobre el histograma
  const h = (i) => hist[(i + B) % B];
  let binF = r.bin;
  {
    const y0 = h(r.bin - 1), y1 = h(r.bin), y2 = h(r.bin + 1);
    const den = y0 - 2 * y1 + y2;
    if (den !== 0) binF = r.bin + clamp((0.5 * (y0 - y2)) / den, -0.5, 0.5);
  }
  let phaseFrames = ((binF + 0.5) / B) * P;
  // Desambiguación de medio beat: el pulso va donde golpean los graves (bombo), no el hi-hat
  {
    const lowAt = (ph) => {
      let sum = 0;
      for (let x = ph; x < a1; x += P) {
        if (x < a0) continue;
        const f = Math.round(x);
        let m = 0;
        for (let d = -2; d <= 2; d++) m = Math.max(m, lowFlux[clamp(f + d, 0, nFrames - 1)]);
        sum += m;
      }
      return sum;
    };
    const alt = (phaseFrames + P / 2) % P;
    if (lowAt(alt) > lowAt(phaseFrames) * 1.15) phaseFrames = alt;
  }
  const beatPeriod = P / fr;
  const bpm = 60 / beatPeriod;
  // tiempo del onset: centro de la ventana desplazado hacia el ataque
  const ONSET_OFFSET = (N * 0.5 + hop) / sr; // calibrado con pistas de referencia
  let firstBeat = (phaseFrames * hop) / sr + ONSET_OFFSET;
  firstBeat = ((firstBeat % beatPeriod) + beatPeriod) % beatPeriod;
  const beatConfidence = round(clamp((r.score * B - 3) / 10, 0, 1), 2);

  // ---------------- Croma (FFT 4096) para tonalidad y cambios armónicos
  const NC = 4096, hopC = 2048;
  const fftC = makeFFT(NC);
  const winC = hann(NC);
  const reC = new Float32Array(NC), imC = new Float32Array(NC);
  const binHzC = sr / NC;
  const kMin = Math.ceil(90 / binHzC), kMax = Math.min(NC / 2 - 1, Math.floor(2500 / binHzC));
  const pcOf = new Int8Array(NC / 2);
  for (let k = kMin; k <= kMax; k++) {
    const midi = 69 + 12 * Math.log2((k * binHzC) / 440);
    pcOf[k] = ((Math.round(midi) % 12) + 12) % 12;
  }
  const nC = Math.max(1, Math.floor((mono.length - NC) / hopC) + 1);
  const chromaFrames = new Float32Array(nC * 12);
  const chromaTotal = new Float64Array(12);
  for (let f = 0; f < nC; f++) {
    const off = f * hopC;
    for (let i = 0; i < NC; i++) { reC[i] = (mono[off + i] || 0) * winC[i]; imC[i] = 0; }
    fftC(reC, imC);
    const base = f * 12;
    for (let k = kMin; k <= kMax; k++) {
      const m = Math.sqrt(reC[k] * reC[k] + imC[k] * imC[k]);
      chromaFrames[base + pcOf[k]] += m;
    }
    let s = 0;
    for (let c = 0; c < 12; c++) s += chromaFrames[base + c];
    if (s > 0) for (let c = 0; c < 12; c++) {
      chromaFrames[base + c] /= s;
      chromaTotal[c] += chromaFrames[base + c] * s;
    }
  }
  const key = estimateKey(Array.from(chromaTotal));
  const chromaAt = (t0, t1) => {
    const out = new Float32Array(12);
    const f0 = clamp(Math.floor((t0 * sr) / hopC), 0, nC - 1);
    const f1 = clamp(Math.ceil((t1 * sr) / hopC), f0 + 1, nC);
    for (let f = f0; f < f1; f++) for (let c = 0; c < 12; c++) out[c] += chromaFrames[f * 12 + c];
    return out;
  };
  const chromaDist = (a, b) => 1 - correlate(a, b);

  // ---------------- Compás: elegir fase de downbeat (1 de 4)
  const toFrame = (t) => clamp(Math.round((t - ONSET_OFFSET) * fr), 0, nFrames - 1);
  // frames cuyo CENTRO de ventana cae dentro de [t0, t1)
  const frameRange = (t0, t1) => {
    const f0 = clamp(Math.ceil((t0 * sr - N / 2) / hop), 0, nFrames - 1);
    const f1 = clamp(Math.ceil((t1 * sr - N / 2) / hop), f0 + 1, nFrames);
    return [f0, f1];
  };
  const meanRange = (arr, t0, t1) => {
    const [f0, f1] = frameRange(t0, t1);
    let s = 0;
    for (let f = f0; f < f1; f++) s += arr[f] * arr[f];
    return s / (f1 - f0);
  };
  const beats = [];
  for (let t = firstBeat; t < duration; t += beatPeriod) beats.push(t);
  const phaseScore = [0, 0, 0, 0];
  for (let k = 1; k < beats.length - 1; k++) {
    const t = beats[k];
    if (t < startSound || t > endSound) continue;
    const f = toFrame(t);
    let lo = 0;
    for (let d = -2; d <= 2; d++) lo = Math.max(lo, lowFlux[clamp(f + d, 0, nFrames - 1)]);
    const cPrev = chromaAt(t - beatPeriod, t);
    const cNext = chromaAt(t, t + beatPeriod);
    const harm = chromaDist(cPrev, cNext);
    const eBefore = db(meanRange(rms, t - beatPeriod, t));
    const eAfter = db(meanRange(rms, t, t + beatPeriod));
    const rise = Math.max(0, eAfter - eBefore) / 6;
    phaseScore[k % 4] += 0.3 * lo + 1.5 * harm + rise;
  }
  let downPhase = 0;
  for (let m = 1; m < 4; m++) if (phaseScore[m] > phaseScore[downPhase]) downPhase = m;
  const barDur = beatPeriod * 4;
  let gridStart = firstBeat + downPhase * beatPeriod;
  while (gridStart - barDur >= -0.02) gridStart -= barDur;

  // ---------------- Energía por compás
  const nBars = Math.max(1, Math.ceil((duration - gridStart) / barDur));
  const barEnergy = [], barLow = [], barChroma = [];
  for (let j = 0; j < nBars; j++) {
    const t0 = gridStart + j * barDur, t1 = t0 + barDur;
    // bordes recortados (40 ms) para que los golpes del compás vecino no se filtren por el ancho de la ventana
    barEnergy.push(round(db(meanRange(rms, t0 + 0.04, t1 - 0.04)), 1));
    // graves: mediana por frame (robusta ante colas y ataques en los bordes)
    const [f0, f1] = frameRange(t0, t1);
    const lows = [];
    for (let f = f0; f < f1; f++) lows.push(lowE[f]);
    barLow.push(round(db(percentile(lows, 0.5)), 1));
    barChroma.push(chromaAt(t0, t1));
  }
  const soundBars = [];
  for (let j = 0; j < nBars; j++) {
    const t0 = gridStart + j * barDur;
    if (t0 >= startSound - barDur * 0.5 && t0 + barDur <= endSound + barDur * 0.5) soundBars.push(barEnergy[j]);
  }
  const mainLevel = percentile(soundBars.length ? soundBars : barEnergy, 0.75);

  // ---------------- Frases (grupos de 8 compases)
  let mixInBar = 0;
  while (mixInBar < nBars - 1 && gridStart + mixInBar * barDur < startSound - 0.12) mixInBar++;
  let lastSoundBar = nBars - 1;
  while (lastSoundBar > 0 && gridStart + lastSoundBar * barDur > endSound - barDur * 0.25) lastSoundBar--;
  const novelty = new Float32Array(nBars);
  for (let j = mixInBar + 1; j <= lastSoundBar; j++) {
    novelty[j] =
      Math.abs(barEnergy[j] - barEnergy[j - 1]) / 3 +
      Math.abs(barLow[j] - barLow[j - 1]) / 6 +
      0.4 * chromaDist(barChroma[j - 1], barChroma[j]);
  }
  let meanNov = 0;
  for (let j = 0; j < nBars; j++) meanNov += novelty[j];
  meanNov /= nBars;
  const phrScore = new Array(8).fill(0);
  for (let o = 0; o < 8; o++) {
    let s = 0, c = 0;
    for (let j = o; j < nBars; j += 8) { s += novelty[j]; c++; }
    phrScore[o] = s / Math.max(1, c) + (o === mixInBar % 8 ? meanNov * 1.5 : 0);
  }
  let phraseOffset = 0;
  for (let o = 1; o < 8; o++) if (phrScore[o] > phrScore[phraseOffset]) phraseOffset = o;

  let sd = 0;
  for (let j = 0; j < nBars; j++) sd += (novelty[j] - meanNov) ** 2;
  sd = Math.sqrt(sd / nBars);
  const sections = [];
  for (let j = 1; j < nBars; j++) if (novelty[j] > meanNov + sd) sections.push(j);

  const quiet = (j) => barEnergy[j] < mainLevel - 4;
  let introBars = 0;
  while (mixInBar + introBars < nBars && quiet(mixInBar + introBars)) introBars++;
  let outroStartBar = lastSoundBar + 1;
  while (outroStartBar - 1 > mixInBar && quiet(outroStartBar - 1)) outroStartBar--;

  // ---------------- Sonoridad y energía global
  let ls = 0, lc = 0;
  const gate = maxRms * 0.1;
  for (let f = sFrame; f <= eFrame; f++) if (rms[f] > gate) { ls += rms[f] * rms[f]; lc++; }
  const loudnessDb = round(db(ls / Math.max(1, lc)), 1);
  const TARGET_DB = -14;
  const trimGain = round(clamp(10 ** ((TARGET_DB - loudnessDb) / 20), 0.25, 4), 3);

  let peaks = 0;
  for (let f = Math.max(1, sFrame); f < eFrame; f++) {
    if (env[f] > 0.25 && env[f] >= env[f - 1] && env[f] > env[f + 1]) peaks++;
  }
  const onsetRate = peaks / Math.max(1, (eFrame - sFrame) / fr);
  const centroid = centroidW ? centroidSum / centroidW : 1500;
  const energy = round(
    clamp(
      0.45 * clamp((bpm - 85) / 55, 0, 1) +
        0.35 * clamp(onsetRate / 6, 0, 1) +
        0.2 * clamp((centroid - 800) / 2500, 0, 1),
      0,
      1,
    ),
    3,
  );

  return {
    version: ANALYSIS_VERSION,
    duration: round(duration, 3),
    bpm: round(bpm, 3),
    beatPeriod: round(beatPeriod, 6),
    firstBeat: round(firstBeat, 4),
    beatConfidence,
    gridStart: round(gridStart, 4),
    barDur: round(barDur, 6),
    nBars,
    barEnergy,
    barLow,
    phraseOffset,
    sections,
    startSound: round(startSound, 3),
    endSound: round(endSound, 3),
    mixInBar,
    mixIn: round(gridStart + mixInBar * barDur, 4),
    introBars,
    outroStartBar,
    lastSoundBar,
    mainLevel: round(mainLevel, 1),
    key,
    loudnessDb,
    trimGain,
    energy,
    onsetRate: round(onsetRate, 2),
  };
}

// Convierte un AudioBuffer-like (canales Float32Array) a mono
export function downmix(channels) {
  const n = channels[0].length;
  const out = new Float32Array(n);
  const g = 1 / channels.length;
  for (const ch of channels) for (let i = 0; i < n; i++) out[i] += ch[i] * g;
  return out;
}
