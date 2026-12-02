import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { analyzeTrack } from '../../src/audio/analysis.js';
import { decodeMono } from './decode.mjs';

const dir = path.resolve(process.env.FIX_DIR || 'tests/fixtures/tracks');
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
const results = [];

for (const m of manifest) {
  test(`análisis: ${m.file}`, () => {
    const mono = decodeMono(path.join(dir, m.file));
    const t0 = performance.now();
    const a = analyzeTrack(mono, 22050);
    const ms = performance.now() - t0;
    const bar = 240 / m.bpm;
    // error de fase del downbeat (mod compás)
    let ph = ((a.gridStart - m.firstDownbeat) % bar + bar) % bar;
    if (ph > bar / 2) ph -= bar;
    const r = { file: m.file, bpm: m.bpm, got: a.bpm, downbeatErrMs: Math.round(ph * 1000), key: m.key, gotKey: a.key.name, start: m.lead.toFixed(2), gotStart: a.startSound, mixIn: a.mixIn, phraseOk: (a.mixInBar - a.phraseOffset) % 8 === 0, conf: a.beatConfidence, ms: Math.round(ms) };
    results.push(r);
    assert.ok(Math.abs(a.bpm - m.bpm) < 0.05, `BPM ${a.bpm} vs ${m.bpm}`);
    assert.ok(Math.abs(ph) < 0.015, `downbeat desfasado ${ph * 1000} ms`);
    assert.ok(Math.abs(a.mixIn - m.firstDownbeat) < 0.02, `mixIn ${a.mixIn} vs ${m.firstDownbeat}`);
    const rel = { C: 'Am', 'C#': 'A#m', D: 'Bm', 'D#': 'Cm', E: 'C#m', F: 'Dm', 'F#': 'D#m', G: 'Em', 'G#': 'Fm', A: 'F#m', 'A#': 'Gm', B: 'G#m' };
    const same = a.key.name === m.key || rel[a.key.name] === m.key || rel[m.key] === a.key.name;
    assert.ok(same, `tonalidad ${a.key.name} vs ${m.key} (se acepta la relativa: misma posición Camelot)`);
    assert.ok(r.phraseOk, 'frases alineadas con la estructura');
    assert.ok(a.endSound < a.duration - 1.0, 'detecta silencio final');
    // los cambios de sección detectados deben caer en los compases reales (no un compás antes)
    const offs = a.mixInBar;
    const truthBars = m.sections.map((x) => x.bar + offs);
    const strong = a.sections.filter((j) => j > offs && j < a.lastSoundBar);
    assert.ok(strong.length > 0 && strong.every((j) => truthBars.includes(j)), `secciones ${strong} vs ${truthBars}`);
  });
}
test.after(() => console.table(results));
