// Genera pistas sintéticas con verdad de referencia conocida (BPM, downbeats,
// tonalidad, estructura) para probar el análisis y el motor de mezcla.
// Uso: node tests/gen-tracks.mjs [carpetaSalida] [--long]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const outDir = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'tests/fixtures/tracks');
const LONG = process.argv.includes('--long');
fs.mkdirSync(outDir, { recursive: true });

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);

function writeWav(file, channels, sr) {
  const n = channels[0].length, nc = channels.length;
  const buf = Buffer.alloc(44 + n * nc * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * nc * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(nc, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * nc * 2, 28); buf.writeUInt16LE(nc * 2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * nc * 2, 40);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) {
    const v = Math.max(-1, Math.min(1, channels[c][i]));
    buf.writeInt16LE(Math.round(v * 32767), o); o += 2;
  }
  fs.writeFileSync(file, buf);
}

function renderTrack({ bpm, root, minor, seed, sr, lead, level, structure }) {
  const R = rng(seed);
  const beat = 60 / bpm, bar = beat * 4;
  const totalBars = structure.reduce((a, s) => a + s.bars, 0);
  const tail = 1.5;
  const dur = lead + totalBars * bar + tail;
  const n = Math.ceil(dur * sr);
  const L = new Float32Array(n);
  const add = (t0, fn, len) => {
    const i0 = Math.max(0, Math.round(t0 * sr)), i1 = Math.min(n, i0 + Math.round(len * sr));
    for (let i = i0; i < i1; i++) L[i] += fn((i - i0) / sr);
  };
  const kick = (t, g = 1) => add(t, (x) => {
    const f = 50 + 110 * Math.exp(-x * 25);
    return g * 0.9 * Math.sin(2 * Math.PI * (50 * x + (110 / 25) * (1 - Math.exp(-x * 25)))) * Math.exp(-x * 7) * (f > 0 ? 1 : 1);
  }, 0.9); // cola completa del bombo (sin silencio digital artificial entre golpes)
  let ns = 1;
  const noise = () => ((ns = (ns * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const hat = (t, g = 1) => { let p = 0; add(t, (x) => { const w = noise(); const hp = w - p; p = w; return g * 0.18 * hp * Math.exp(-x * 60); }, 0.08); };
  const clap = (t, g = 1) => add(t, (x) => g * 0.3 * noise() * Math.exp(-x * 22), 0.15);
  const crash = (t) => { let p = 0; add(t, (x) => { const w = noise(); const hp = w - p; p = w; return 0.25 * hp * Math.exp(-x * 2.2); }, 1.8); };
  const tone = (t, hz, len, g, harm = [1, 0.5, 0.25]) => add(t, (x) => {
    const env = Math.min(1, x / 0.01) * Math.min(1, (len - x) / 0.05);
    let s = 0;
    for (let h = 0; h < harm.length; h++) s += harm[h] * Math.sin(2 * Math.PI * hz * (h + 1) * x);
    return g * env * s;
  }, len);
  // progresión
  const prog = minor ? [[0, 3, 7], [8, 12, 15], [3, 7, 10], [10, 14, 17]] : [[0, 4, 7], [7, 11, 14], [9, 12, 16], [5, 9, 12]];
  const base = 48 + root; // C3..
  let t = lead, barIdx = 0;
  const truth = { downbeats: [], sections: [] };
  for (const sec of structure) {
    truth.sections.push({ name: sec.name, bar: barIdx, time: t });
    for (let b = 0; b < sec.bars; b++, barIdx++) {
      const t0 = t + b * bar;
      truth.downbeats.push(t0);
      const ch = prog[barIdx % 4];
      if (b === 0 && sec.crash) crash(t0);
      for (let k = 0; k < 4; k++) {
        const tb = t0 + k * beat;
        if (sec.kick) kick(tb, sec.kick);
        if (sec.hat) hat(tb + beat / 2, sec.hat);
        if (sec.clap && (k === 1 || k === 3)) clap(tb, sec.clap);
        if (sec.bass) tone(tb + beat / 2, midiHz(base - 12 + ch[0]), beat * 0.45, 0.35 * sec.bass, [1, 0.6, 0.3, 0.15]);
      }
      if (sec.chords) for (const iv of ch) tone(t0, midiHz(base + 12 + iv), bar, 0.07 * sec.chords, [1, 0.4, 0.2]);
      if (sec.lead) for (let k = 0; k < 8; k++) {
        const iv = ch[Math.floor(R() * 3)] + 12;
        tone(t0 + k * beat / 2, midiHz(base + 12 + iv), beat * 0.4, 0.05 * sec.lead, [1, 0.3]);
      }
    }
    t += sec.bars * bar;
  }
  // nivel y saturación suave
  for (let i = 0; i < n; i++) L[i] = Math.tanh(L[i] * level) * 0.9;
  return { samples: L, dur, truth };
}

const SHORT = [
  { name: 'intro', bars: 8, kick: 1, hat: 1 },
  { name: 'drop1', bars: 8, kick: 1, hat: 1, clap: 1, bass: 1, chords: 1, crash: true },
  { name: 'break', bars: 4, chords: 1.4, lead: 1 },
  { name: 'drop2', bars: 8, kick: 1, hat: 1, clap: 1, bass: 1, chords: 1, lead: 1, crash: true },
  { name: 'outro', bars: 8, kick: 1, hat: 0.7 },
];
const LONGSTRUCT = [
  { name: 'intro', bars: 16, kick: 1, hat: 1 },
  { name: 'drop1', bars: 16, kick: 1, hat: 1, clap: 1, bass: 1, chords: 1, crash: true },
  { name: 'break', bars: 8, chords: 1.4, lead: 1 },
  { name: 'drop2', bars: 16, kick: 1, hat: 1, clap: 1, bass: 1, chords: 1, lead: 1, crash: true },
  { name: 'outro', bars: 16, kick: 1, hat: 0.7 },
];

const SPECS = [
  [124, 9, true, 'Neón Club', 'Luz de Medianoche'], [126, 2, true, 'Neón Club', 'Pulso Urbano'],
  [128, 7, false, 'Sintonía Sur', 'Fiesta en la Terraza'], [122, 4, true, 'Los Bajos', 'Ola de Calor'],
  [96, 5, true, 'Dembow Lab', 'Perreo Sintético'], [94, 10, true, 'Dembow Lab', 'Noche Caliente'],
  [100, 0, false, 'Cumbia Bot', 'Güira Digital'], [104, 7, false, 'Cumbia Bot', 'Acordeón Eléctrico'],
  [118, 9, false, 'Pop Machine', 'Corazón de Cristal'], [120, 2, false, 'Pop Machine', 'Bailar Contigo'],
  [130, 11, true, 'Rock Circuit', 'Guitarra Binaria'], [132, 4, true, 'Rock Circuit', 'Ruido Feliz'],
  [125, 0, true, 'Deep House MX', 'Atardecer'], [127, 5, false, 'Deep House MX', 'Brisa'],
  [140, 1, true, 'Techno Andino', 'Cóndor'], [110, 8, false, 'Funk Unit', 'Groove 3000'],
  [123, 3, false, 'Neón Club', 'Espejo'], [129, 6, true, 'Sintonía Sur', 'Pista Infinita'],
  [98, 11, false, 'Dembow Lab', 'Calle Luna'], [126, 9, false, 'Neón Club', 'Último Tema'],
];

const manifest = [];
SPECS.forEach(([bpm, root, minor, artist, title], i) => {
  const sr = i % 7 === 0 ? 44100 : 22050;
  const R = rng(1000 + i);
  R(); const lead = 0.3 + ((i * 0.377) % 1.4);
  const level = 0.8 + R() * 1.6; // sonoridades distintas para probar normalización
  const { samples, dur, truth } = renderTrack({ bpm, root, minor, seed: 77 + i, sr, lead, level, structure: LONG ? LONGSTRUCT : SHORT });
  const base = `${String(i + 1).padStart(2, '0')} ${artist} - ${title}`;
  let file;
  if (i % 5 === 3) {
    // MP3 con etiquetas ID3 (artista/título) vía ffmpeg
    const tmp = path.join(outDir, '.tmp.wav');
    writeWav(tmp, [samples], sr);
    file = `${String(i + 1).padStart(2, '0')}_pista.mp3`;
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmp, '-b:a', '160k', '-id3v2_version', '3',
      '-metadata', `artist=${artist}`, '-metadata', `title=${title}`, path.join(outDir, file)]);
    fs.unlinkSync(tmp);
  } else if (i % 5 === 1) {
    const st = [samples, Float32Array.from(samples, (v) => v * 0.95)];
    file = base + '.wav';
    writeWav(path.join(outDir, file), st, sr);
  } else {
    file = base + '.wav';
    writeWav(path.join(outDir, file), [samples], sr);
  }
  manifest.push({ file, artist, title, bpm, key: NOTE[root] + (minor ? 'm' : ''), lead, dur, firstDownbeat: truth.downbeats[0], sections: truth.sections, level });
});

// Archivos dañados para pruebas de errores
fs.writeFileSync(path.join(outDir, '90 Archivo Dañado.mp3'), Buffer.from(Array.from({ length: 50000 }, (_, i) => (i * 7919) % 256)));
const bad = Buffer.alloc(2000);
bad.write('RIFF', 0); bad.writeUInt32LE(10_000_000, 4); bad.write('WAVE', 8); bad.write('junk', 12);
fs.writeFileSync(path.join(outDir, '91 Pista Corrupta.wav'), bad);
fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`Generadas ${manifest.length} pistas + 2 dañadas en ${outDir}`);
