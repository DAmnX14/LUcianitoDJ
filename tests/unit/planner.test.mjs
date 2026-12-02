import test from 'node:test';
import assert from 'node:assert/strict';
import { tempoRelation, keyCompatibility, planTransition, chooseNext, exitCandidates } from '../../src/audio/planner.js';

const key = (n, l, c = 0.5) => ({ camelotNum: n, camelotLetter: l, confidence: c });
function fake(bpm, { bars = 64, k = key(8, 'A'), energy = 0.6, lead = 0.5 } = {}) {
  const beat = 60 / bpm, bar = beat * 4;
  const barEnergy = Array.from({ length: bars + 1 }, (_, j) => (j < 8 || j >= bars - 8 ? -16 : -11));
  barEnergy[bars] = -120;
  return { bpm, beatPeriod: beat, barDur: bar, firstBeat: lead, gridStart: lead, mixIn: lead, mixInBar: 0, phraseOffset: 0, sections: [8, bars - 8], nBars: bars + 1, barEnergy,
    startSound: lead, endSound: lead + bars * bar, lastSoundBar: bars - 1, outroStartBar: bars - 8, mainLevel: -11, beatConfidence: 1, key: k, energy, duration: lead + bars * bar + 1 };
}
const isBar = (a, t) => { const k = (t - a.gridStart) / a.barDur; return Math.abs(k - Math.round(k)) < 1e-6; };

test('relación de tempo con dobles/mitades', () => {
  assert.ok(tempoRelation(128, 126).compatible);
  assert.equal(tempoRelation(140, 70).mult, 2);
  assert.ok(!tempoRelation(128, 96).compatible);
});

test('compatibilidad armónica Camelot', () => {
  assert.equal(keyCompatibility(key(8, 'A'), key(8, 'A')).score, 1);
  assert.equal(keyCompatibility(key(8, 'A'), key(9, 'A')).label, 'armónica');
  assert.equal(keyCompatibility(key(8, 'A'), key(8, 'B')).label, 'armónica');
  assert.equal(keyCompatibility(key(8, 'A'), key(3, 'A')).label, 'choque');
  // +1 semitono por velocidad (rate ~1.06) desplaza 7 posiciones Camelot
  assert.equal(keyCompatibility(key(3, 'A'), key(8, 'A'), 1.0595).score, 1);
});

test('mezcla sincronizada en inicio de frase, larga y con velocidad igualada', () => {
  const A = fake(126), B = fake(124);
  const p = planTransition(A, B, { posA: 10, rateA: 1, mode: 'auto', autoMix: true, trackLength: 'normal' });
  assert.equal(p.technique, 'blend');
  assert.equal(p.bars, 16);
  assert.ok(isBar(A, p.exitTime));
  assert.equal(Math.round((p.exitTime - A.gridStart) / A.barDur) % 8, 0, 'en frase');
  assert.ok(A.endSound - p.exitTime >= 16 * A.barDur - 1e-6, 'cabe la mezcla antes del final');
  assert.ok(Math.abs(p.rateB * 124 - 126) < 1e-9);
  assert.equal(p.entryTime, B.mixIn);
});

test('BPM incompatibles: salida con eco, B entra en el inicio de frase', () => {
  const A = fake(128), B = fake(96);
  const p = planTransition(A, B, { posA: 10, rateA: 1, mode: 'auto', autoMix: true });
  assert.equal(p.technique, 'echo');
  assert.equal(p.rateB, 1);
  const entry = p.exitTime + p.bars * A.barDur;
  assert.equal(Math.round((entry - A.gridStart) / A.barDur) % 8, 0);
});

test('tonalidades en choque: mezcla más corta', () => {
  const p = planTransition(fake(126, { k: key(8, 'A') }), fake(126, { k: key(2, 'B') }), { posA: 10, mode: 'auto', autoMix: true });
  assert.equal(p.technique, 'blend');
  assert.equal(p.bars, 8);
});

test('Siguiente: transición en los próximos compases', () => {
  const A = fake(126);
  const p = planTransition(A, fake(125), { posA: 40, rateA: 1, mode: 'skip', autoMix: true, minLead: 0.6 });
  assert.equal(p.bars, 4);
  assert.ok(p.exitTime >= 40.6 && p.exitTime <= 40.6 + 4 * A.barDur + 1e-6);
  assert.ok(isBar(A, p.exitTime));
});

test('sin mezcla automática: fundido justo antes del final', () => {
  const A = fake(126);
  const p = planTransition(A, fake(100), { posA: 10, mode: 'auto', autoMix: false });
  assert.equal(p.technique, 'fade');
  assert.ok(Math.abs(p.exitTime - (A.endSound - 3)) < 1e-9);
});

test('al final de la pista sin frases disponibles: el último punto posible', () => {
  const A = fake(126);
  const p = planTransition(A, fake(126), { posA: A.endSound - 10, mode: 'auto', autoMix: true });
  assert.ok(p.exitTime + p.bars * A.barDur <= A.endSound + 1e-6 || p.technique === 'fade');
});

test('aleatorio inteligente prefiere BPM y tonalidad compatibles y no repite', () => {
  const mk = (id, bpm, k) => ({ id, status: 'ready', analysis: fake(bpm, { k }) });
  const cur = mk('a', 126, key(8, 'A'));
  const tracks = [cur, mk('b', 96, key(2, 'B')), mk('c', 125, key(9, 'A')), mk('d', 140, key(1, 'A'))];
  const n = chooseNext(cur, tracks, { playedIds: new Set(['a']), recentIds: ['a'], smartShuffle: true, sessionMinutes: 10, jitter: () => 0.5 });
  assert.equal(n.id, 'c');
  const n2 = chooseNext(cur, tracks, { playedIds: new Set(['a', 'c']), recentIds: ['a', 'c'], smartShuffle: true, sessionMinutes: 10, jitter: () => 0.5 });
  assert.notEqual(n2.id, 'c');
});

test('candidatos de salida solo en frases con espacio', () => {
  const A = fake(126);
  const c = exitCandidates(A, 16);
  assert.ok(c.length > 0 && c.every((x) => (x.bar - A.phraseOffset) % 8 === 0 || A.sections.includes(x.bar)));
  assert.ok(c.every((x) => x.room >= 4));
});
