// "Cerebro" del DJ: decisiones musicales deterministas a partir del análisis.
// - Compatibilidad de tempo y tonalidad entre pistas
// - Selección de la siguiente canción (aleatorio inteligente / orden de lista)
// - Elección de técnica y punto de transición respetando compases y frases
// El motor de audio ejecuta estos planes con automatizaciones exactas de Web Audio.

export const MAX_RATE_DEV = 0.06; // ±6 %: más allá el cambio de pitch se nota demasiado

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function tempoRelation(bpmA, bpmB) {
  let best = null;
  for (const m of [1, 2, 0.5]) {
    const eff = bpmB * m;
    const rate = bpmA / eff;
    const dev = Math.abs(rate - 1);
    if (!best || dev < best.dev) best = { mult: m, rate, dev };
  }
  best.compatible = best.dev <= MAX_RATE_DEV;
  // puntuación 1 (igual) .. 0 (muy distinto)
  best.score = clamp(1 - best.dev / 0.12, 0, 1);
  return best;
}

// Distancia en la rueda Camelot considerando el desplazamiento de pitch por cambio de velocidad
export function keyCompatibility(keyA, keyB, rateB = 1) {
  if (!keyA || !keyB) return { score: 0.6, label: 'desconocida' };
  if ((keyA.confidence ?? 1) < 0.08 || (keyB.confidence ?? 1) < 0.08) return { score: 0.6, label: 'incierta' };
  const semis = Math.round(12 * Math.log2(rateB));
  const numB = ((((keyB.camelotNum - 1 + 7 * semis) % 12) + 12) % 12) + 1;
  const d = Math.min(Math.abs(keyA.camelotNum - numB), 12 - Math.abs(keyA.camelotNum - numB));
  const sameLetter = keyA.camelotLetter === keyB.camelotLetter;
  if (d === 0 && sameLetter) return { score: 1, label: 'perfecta' };
  if ((d === 1 && sameLetter) || (d === 0 && !sameLetter)) return { score: 0.85, label: 'armónica' };
  if (d === 2 && sameLetter) return { score: 0.6, label: 'aceptable' };
  if (d === 1 && !sameLetter) return { score: 0.5, label: 'aceptable' };
  return { score: 0.2, label: 'choque' };
}

// Arco de energía de la fiesta: calentamiento, subida, picos y pequeños respiros
export function targetEnergy(sessionMinutes) {
  const warm = clamp(sessionMinutes / 25, 0, 1);
  const wave = Math.sin((2 * Math.PI * sessionMinutes) / 35);
  return clamp(0.35 + 0.35 * warm + 0.15 * wave * warm, 0.2, 0.95);
}

/**
 * Elige la siguiente pista.
 * @param current pista actual (con .analysis) o null
 * @param tracks todas las pistas
 * @param ctx { playedIds:Set, recentIds:Array, smartShuffle, sessionMinutes, random }
 */
export function chooseNext(current, tracks, ctx) {
  const usable = tracks.filter((t) => t.status === 'ready' && t.analysis && (!current || t.id !== current.id) && !ctx.excludeIds?.has(t.id));
  if (!usable.length) return null;
  let pool = usable.filter((t) => !ctx.playedIds.has(t.id));
  if (!pool.length) {
    // Todas sonaron: nuevo ciclo evitando las más recientes
    const recent = new Set(ctx.recentIds.slice(-Math.min(ctx.recentIds.length, Math.floor(usable.length / 2))));
    pool = usable.filter((t) => !recent.has(t.id));
    if (!pool.length) pool = usable;
  }
  if (!ctx.smartShuffle) {
    // Orden de la lista a partir de la pista actual
    const order = tracks.filter((t) => pool.includes(t));
    const idx = current ? tracks.findIndex((t) => t.id === current.id) : -1;
    return order.find((t) => tracks.indexOf(t) > idx) || order[0];
  }
  const rand = (t) => (ctx.jitter ? ctx.jitter(t) : Math.random());
  if (!current) {
    // Arranque: una pista de energía media-baja para calentar la pista
    const target = targetEnergy(0);
    return pool
      .map((t) => ({ t, s: 1 - Math.abs(t.analysis.energy - target) + rand(t) * 0.3 }))
      .sort((a, b) => b.s - a.s)[0].t;
  }
  const A = current.analysis;
  const target = targetEnergy(ctx.sessionMinutes || 0);
  const scored = pool.map((t) => {
    const B = t.analysis;
    const tr = tempoRelation(A.bpm, B.bpm);
    const kc = keyCompatibility(A.key, B.key, tr.compatible ? tr.rate : 1);
    const energyFlow = 1 - Math.abs(B.energy - target);
    const smoothStep = 1 - clamp(Math.abs(B.energy - A.energy) / 0.5, 0, 1);
    const s = 0.38 * tr.score + 0.22 * kc.score + 0.2 * energyFlow + 0.08 * smoothStep + 0.12 * rand(t);
    return { t, s };
  });
  scored.sort((a, b) => b.s - a.s);
  return scored[0].t;
}

const barTime = (a, j) => a.gridStart + j * a.barDur;

/** Candidatos de salida: inicios de frase (cada 8 compases) donde cabe una mezcla */
export function exitCandidates(a, blendBars) {
  const out = [];
  for (let j = a.mixInBar + 8; j <= a.lastSoundBar; j++) {
    if ((j - a.phraseOffset) % 8 !== 0 && !a.sections.includes(j)) continue;
    const t = barTime(a, j);
    const room = (a.endSound - t) / a.barDur; // compases restantes con sonido
    if (room < Math.min(blendBars, 4) - 0.01) continue;
    let after = 0, c = 0;
    for (let k = j; k <= a.lastSoundBar; k++) { after += a.barEnergy[k]; c++; }
    after /= Math.max(1, c);
    out.push({ bar: j, time: t, room, outroness: clamp((a.mainLevel - after) / 6, 0, 1), phrase: (j - a.phraseOffset) % 8 === 0, isOutro: j >= a.outroStartBar });
  }
  return out;
}

/**
 * Planifica la transición A -> B.
 * @param A análisis de la pista actual, B análisis de la siguiente
 * @param opts { posA (s pista), rateA, mode:'auto'|'skip'|'emergency', autoMix, trackLength:'short'|'normal'|'full'|number(seg), minLead }
 * @returns plan en tiempo de PISTA A (exitTime) y parámetros de B
 */
export function planTransition(A, B, opts) {
  const rateA = opts.rateA || 1;
  const posA = opts.posA || 0;
  const minLead = opts.minLead ?? 3; // segundos reales mínimos para preparar
  const earliest = posA + minLead * rateA;
  const tr = tempoRelation(A.bpm * rateA, B.bpm);
  const syncable = tr.compatible && A.beatConfidence >= 0.35 && B.beatConfidence >= 0.35;
  const kc = keyCompatibility(A.key, B.key, syncable ? tr.rate : 1);
  const reasons = [];

  // Técnica
  let technique, bars;
  if (!opts.autoMix) {
    technique = 'fade';
    bars = 0;
    reasons.push('mezcla automática desactivada: fundido corto al final');
  } else if (opts.mode === 'emergency') {
    technique = 'fade';
    bars = 0;
    reasons.push('recuperación: fundido rápido');
  } else if (syncable) {
    technique = 'blend';
    if (opts.mode === 'skip') bars = 4;
    else if (kc.score >= 0.6) bars = 16;
    else { bars = 8; reasons.push(`tonalidades en ${kc.label}: mezcla corta con cambio de graves`); }
    // material disponible en B para la mezcla
    const roomB = (B.endSound - B.mixIn) / (B.barDur * tr.rate);
    while (bars > 4 && bars > roomB * 0.5) bars /= 2;
    reasons.push(`BPM compatibles (${(B.bpm * tr.mult).toFixed(1)}→${(A.bpm * rateA).toFixed(1)}, ajuste ${((tr.rate - 1) * 100).toFixed(1)}%)`);
  } else {
    technique = 'echo';
    bars = 2;
    reasons.push(tr.compatible ? 'beat poco fiable: salida con eco sin sincronizar' : `BPM incompatibles (${B.bpm.toFixed(0)} vs ${(A.bpm * rateA).toFixed(0)}): salida con eco y filtro`);
  }

  // Punto de salida en A
  let exitTime, exitBar = null;
  const barA = A.barDur;
  if (technique === 'fade' && opts.mode !== 'emergency') {
    // sin mezcla automática: fundido de 3 s justo antes del silencio final
    exitTime = Math.max(earliest, A.endSound - 3 * rateA);
  } else if (opts.mode === 'emergency') {
    exitTime = earliest;
  } else {
    // blend: B entra al inicio de la frase y se mezcla durante `bars` compases.
    // echo: el eco se construye `bars` compases ANTES y B entra seco en el inicio de frase.
    const isEcho = technique === 'echo';
    const needBars = isEcho ? 0.5 : bars;
    const pre = isEcho ? bars * barA : 0;
    let cands = exitCandidates(A, needBars).filter((c) => c.time - pre >= earliest && c.room >= needBars - 0.01);
    if (opts.mode === 'skip') {
      // primer compás disponible; preferir inicio de frase si está a ≤4 compases
      const nextBar = Math.ceil((earliest + pre - A.gridStart) / barA);
      const phr = cands.find((c) => c.bar - nextBar <= 4);
      if (phr) { exitTime = phr.time - pre; exitBar = phr.bar; }
      else { exitBar = nextBar; exitTime = barTime(A, nextBar) - pre; }
      // sin espacio suficiente al final: acortar
      const room = (A.endSound - exitTime - pre) / barA;
      if (!isEcho && room < needBars) bars = Math.max(1, Math.floor(room));
    } else {
      const dur = A.endSound;
      const len = opts.trackLength ?? 'normal';
      let target;
      if (typeof len === 'number') target = A.mixIn + len;
      else if (len === 'short') target = Math.min(dur * 0.6, 120);
      else if (len === 'full') target = dur;
      else target = Math.min(dur * 0.8, 210);
      if (!cands.length) {
        // no hay frase disponible: último compás donde cabe la mezcla
        const lastBar = Math.floor((A.endSound - needBars * barA - A.gridStart) / barA);
        const nextBar = Math.ceil((earliest + pre - A.gridStart) / barA);
        exitBar = Math.max(nextBar, lastBar);
        exitTime = barTime(A, exitBar) - pre;
        const room = (A.endSound - exitTime - pre) / barA;
        if (room < needBars) {
          if (technique === 'blend' && room >= 2) bars = Math.floor(room);
          else { technique = 'fade'; bars = 0; exitTime = Math.max(earliest, A.endSound - 2.5 * rateA); exitBar = null; }
        }
        reasons.push('sin frase disponible: último compás posible');
      } else {
        let best = null;
        for (const c of cands) {
          const s = -Math.abs(c.time - target) / 30 + 0.6 * c.outroness + (c.isOutro ? 0.4 : 0) + (c.phrase ? 0.2 : 0) - (c.time < A.mixIn + 30 ? 1 : 0);
          if (!best || s > best.s) best = { ...c, s };
        }
        exitTime = best.time - pre;
        exitBar = best.bar;
        reasons.push(best.isOutro ? 'entra en el outro de la canción' : `inicio de frase (compás ${best.bar + 1})`);
      }
    }
  }

  const rateB = technique === 'blend' ? tr.rate : 1;
  // duración real de la mezcla
  let durationReal;
  if (technique === 'blend') durationReal = (bars * barA) / rateA;
  else if (technique === 'echo') durationReal = (bars * barA) / rateA;
  else durationReal = opts.mode === 'emergency' ? 1.5 : 3;

  const entryDelayReal = technique === 'echo' ? (bars * barA) / rateA : 0;
  return {
    technique,
    entryDelayReal, // segundos reales desde el inicio de la transición hasta que arranca B
    bars,
    exitTime, // tiempo de pista A en el que empieza la transición (blend/fade) o termina (echo)
    exitBar,
    rateA,
    rateB,
    tempoMult: tr.mult,
    entryTime: B.mixIn, // posición de B donde arranca (downbeat)
    durationReal,
    keyLabel: kc.label,
    keyScore: kc.score,
    tempoDev: tr.dev,
    reasons,
  };
}
