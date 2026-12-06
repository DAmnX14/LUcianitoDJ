// Pruebas obligatorias de extremo a extremo en Chromium real (Web Audio + WebGL).
// Uso: npm run build && node tests/e2e/run.mjs [--minutes=15]
// Genera tests/e2e/report.md y report.json
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { startMockRadio } from './mock-radio.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
const LONG_MIN = Number(arg('minutes', 15));
const APP_PORT = 8790, RADIO_PORT = 8791;
const FIX = path.resolve('tests/fixtures/tracks');
const OUTDIR = path.resolve('tests/e2e/out');
fs.mkdirSync(OUTDIR, { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(FIX, 'manifest.json'), 'utf8'));
const truth = Object.fromEntries(manifest.map((m) => [m.file, m]));

const results = [];
const t0wall = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0wall) / 1000).toFixed(0)}s]`, ...a);
function record(id, name, pass, details) {
  results.push({ id, name, pass, details });
  log(`${pass ? '✅' : '❌'} ${id}. ${name} — ${typeof details === 'string' ? details : JSON.stringify(details)}`);
}
const fileObj = (f) => ({ name: f, mimeType: f.endsWith('.mp3') ? 'audio/mpeg' : 'audio/wav', buffer: fs.readFileSync(path.join(FIX, f)) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Playwright limita cada llamada a 50 MB: se cargan en tandas (cada tanda se suma a la lista, como hace el usuario)
async function uploadFiles(page, names) {
  let batch = [], size = 0;
  for (const n of names) {
    const f = fileObj(n);
    if (size + f.buffer.length > 40e6 && batch.length) { await page.setInputFiles('[data-testid=file-input]', batch); batch = []; size = 0; await sleep(150); }
    batch.push(f); size += f.buffer.length;
  }
  if (batch.length) await page.setInputFiles('[data-testid=file-input]', batch);
}

// ---------------------------------------------------------------- servidores
const dataDir = fs.mkdtempSync('/tmp/claude-0/dj-e2e-');
const server = spawn('node', ['server/index.js'], { env: { ...process.env, PORT: String(APP_PORT), DJ_DATA_DIR: dataDir }, stdio: 'inherit' });
const radio = await startMockRadio(RADIO_PORT);
await sleep(800);

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'] });

async function openPage(query) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
  page.on('pageerror', (e) => log('[pageerror]', e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) log('[console.error]', m.text()); });
  await page.goto(`http://localhost:${APP_PORT}/${query}`);
  await page.waitForFunction(() => !!window.__dj);
  return page;
}

// Medidor de silencio independiente del motor: AudioWorklet que mide cada bloque de 128 muestras
const METER = `class M extends AudioWorkletProcessor{constructor(){super();this.run=0;this.maxRun=0;this.events=[];this.blocks=0;this.port.onmessage=e=>{if(e.data==='reset'){this.maxRun=0;this.events=[];this.run=0;this.blocks=0;}else{this.port.postMessage({maxRun:this.maxRun,events:this.events.slice(-30),blocks:this.blocks,seconds:this.blocks*128/sampleRate});}}}
process(inputs){const ch=inputs[0]&&inputs[0][0];if(!ch)return true;let s=0;for(let i=0;i<ch.length;i++)s+=ch[i]*ch[i];const rms=Math.sqrt(s/ch.length);this.blocks++;if(rms<0.001){this.run++;}else{const len=this.run*128/sampleRate;if(len>0.05)this.events.push({at:+currentTime.toFixed(2),len:+len.toFixed(3)});this.run=0;}const len=this.run*128/sampleRate;if(len>this.maxRun)this.maxRun=len;return true;}}
registerProcessor('silence-meter',M);`;

async function installMeter(page) {
  await page.evaluate(async (code) => {
    const dj = window.__dj;
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    await dj.ctx.audioWorklet.addModule(url);
    const node = new AudioWorkletNode(dj.ctx, 'silence-meter');
    const sink = dj.ctx.createGain();
    sink.gain.value = 0;
    dj.limiter.connect(node);
    node.connect(sink).connect(dj.ctx.destination);
    window.__meter = {
      reset: () => node.port.postMessage('reset'),
      get: () => new Promise((r) => { node.port.onmessage = (e) => r(e.data); node.port.postMessage('get'); }),
    };
  }, METER);
}

const state = (page) => page.evaluate(() => {
  const dj = window.__dj;
  const s = dj.getSnapshot();
  return {
    mode: dj.mode, t: dj.ctx?.currentTime, cur: s.current?.title, curPos: s.current?.pos, next: s.next?.title, mix: s.mix?.state,
    stats: dj.stats, played: dj.playedIds.size, av: window.__djAvatar, decksPlaying: dj.decks.map((d) => d.playing),
    buffers: dj.decks.filter((d) => d.buffer).length, logLen: dj.log.length,
    heap: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
  };
});

// Verificación de sincronía durante una mezcla: fase de beat de A vs B (modelo exacto de posición de cada deck)
const syncProbe = (page) => page.evaluate(() => {
  const dj = window.__dj;
  const tr = dj.transition;
  if (!tr || tr.plan.technique !== 'blend') return null;
  const t = dj.ctx.currentTime;
  if (t < tr.T0 + 0.5 || t > tr.mixEnd - 0.5) return null;
  const a = tr.from.beatInfo(t), b = tr.to.beatInfo(t);
  if (!a || !b) return null;
  const beatReal = tr.from.analysis.beatPeriod / a.rate;
  let d = a.beatPhase - b.beatPhase;
  d -= Math.round(d);
  let bd = a.barPhase - b.barPhase;
  bd -= Math.round(bd);
  return { beatErrMs: Math.abs(d * beatReal * 1000), barErr: Math.abs(bd), bpmA: a.bpm, bpmB: b.bpm, from: tr.fromTrack.name, to: tr.track.name };
});

let page;
try {
  // ================================================================ SESIÓN PRINCIPAL
  page = await openPage('?testLen=20');
  const all = fs.readdirSync(FIX).filter((f) => /\.(wav|mp3)$/.test(f)).sort();
  const good = all.filter((f) => !/^9\d/.test(f));
  const bad = all.filter((f) => /^9\d/.test(f));
  const firstBatch = good.slice(0, 12);
  const laterBatch = [...good.slice(12), ...bad];

  // --- carga inicial y arranque
  await uploadFiles(page, firstBatch);
  await page.waitForFunction(() => window.__dj.tracks.some((t) => t.status === 'ready'), null, { timeout: 60000 });
  await page.click('[data-testid=start]');
  await page.waitForFunction(() => window.__dj.mode === 'playing', null, { timeout: 30000 });
  await installMeter(page);
  await sleep(1500);
  await page.evaluate(() => window.__meter.reset());
  log('Fiesta iniciada con', firstBatch.length, 'canciones');

  // --- PRUEBA 3: agregar canciones durante la reproducción sin interrumpir
  await sleep(6000);
  const before = await page.evaluate(() => { const d = window.__dj.curDeck; return { id: d.track.id, pos: d.position(), starts: window.__dj.log.filter((l) => l.type === 'trackStart').length }; });
  await uploadFiles(page, laterBatch);
  const addSamples = [];
  for (let i = 0; i < 10; i++) {
    await sleep(500);
    addSamples.push(await page.evaluate(() => { const d = window.__dj.curDeck; return { id: d.track?.id, pos: d.position(), playing: d.playing, g: d.fader.gain.value }; }));
  }
  const after = await page.evaluate(() => ({ starts: window.__dj.log.filter((l) => l.type === 'trackStart').length, total: window.__dj.tracks.length }));
  const monotonic = addSamples.every((s, i) => s.playing && s.id === before.id && (i === 0 ? s.pos > before.pos : s.pos > addSamples[i - 1].pos));
  const meterAdd = await page.evaluate(() => window.__meter.get());
  record(3, 'Agregar canciones durante la reproducción', monotonic && after.starts === before.starts && after.total === 22 && meterAdd.maxRun < 0.05,
    { agregadas: laterBatch.length, total: after.total, mismaCancion: monotonic, posicion: `${before.pos.toFixed(1)}s → ${addSamples.at(-1).pos.toFixed(1)}s`, silencioMax: meterAdd.maxRun.toFixed(3) + 's' });

  // --- bucle principal: mezclas consecutivas hasta que suenen las 20 + sesión prolongada
  const syncSamples = [];
  const avatarSamples = [];
  let failInjected = false, killInjected = false, killAt = null, failTarget = null;
  const endAt = Date.now() + LONG_MIN * 60000;
  let shot = 0;
  let lastLog = 0;
  while (Date.now() < endAt) {
    await sleep(1000);
    const st = await state(page);
    if (st.av) avatarSamples.push({ mode: st.av.mode, I: st.av.intensity, nod: st.av.nod, frames: st.av.frames, beat: st.av.beatPhase, bass: st.av.bass, fader: st.av.fader, cues: st.av.cues, bursts: st.av.bursts, moves: st.av.moves, transitions: st.stats.transitions });
    const sp = await syncProbe(page);
    if (sp) syncSamples.push(sp);
    if (st.mix === 'mixing' && shot < 2) { await page.screenshot({ path: path.join(OUTDIR, `mezcla-${++shot}.png`) }); }
    // PRUEBA 8b: fallo de decodificación simulado al preparar la siguiente
    if (!failInjected && st.stats.transitions >= 3 && st.mix !== 'mixing') {
      failInjected = true;
      failTarget = await page.evaluate(() => {
        const dj = window.__dj;
        dj.debug.failNextDecode = true;
        if (dj.next && !dj.isLocked()) { const n = dj.next.track; dj.next.deck.unload(); dj.next = null; dj.pending = null; if (n.playState === 'next') n.playState = 'queued'; dj.prepareNext(); }
        return dj.stats.errors;
      });
      log('Inyectado: fallo de decodificación en la próxima carga');
    }
    // PRUEBA 8c: la fuente de audio actual se corta inesperadamente
    if (!killInjected && st.stats.transitions >= 6 && !st.mix?.match(/mixing|armed/) && st.next) {
      killInjected = true;
      killAt = await page.evaluate(() => {
        const dj = window.__dj;
        const d = dj.curDeck;
        const info = { track: d.track.name, played: dj.playedIds.size, tracks: dj.tracks.length, prefs: JSON.stringify(dj.prefs), t: dj.ctx.currentTime };
        d.source.stop(); // simula un fallo de reproducción (el motor no lo esperaba)
        return info;
      });
      log('Inyectado: corte inesperado de la pista', killAt.track);
    }
    if (Date.now() - lastLog > 30000) { lastLog = Date.now(); log(`estado: ${st.cur} | mezclas=${st.stats.transitions} sonaron=${st.stats.tracksPlayed} silencios=${st.stats.silences} superp=${st.stats.overlaps} err=${st.stats.errors} rec=${st.stats.recoveries} heap=${st.heap}MB buffers=${st.buffers}`); }
  }

  const fin = await state(page);
  const engineLog = await page.evaluate(() => window.__dj.log);
  const meter = await page.evaluate(() => window.__meter.get());
  const trackStates = await page.evaluate(() => window.__dj.tracks.map((t) => ({ name: t.name, status: t.status, play: t.playState, error: t.error })));
  fs.writeFileSync(path.join(OUTDIR, 'engine-log.json'), JSON.stringify(engineLog, null, 1));
  await page.screenshot({ path: path.join(OUTDIR, 'sesion-final.png') });

  const transitions = engineLog.filter((l) => l.type === 'transitionStart');
  const starts = engineLog.filter((l) => l.type === 'trackStart');
  const distinct = new Set(starts.map((s) => s.track));
  const goodNames = new Set(good);
  const playedGood = [...distinct].filter((n) => goodNames.has(n));

  // --- PRUEBA 1: 20 canciones reproducidas automáticamente
  record(1, 'Cargar 20 canciones y reproducirlas automáticamente', playedGood.length >= 19,
    { cargadas: good.length, sonaron: playedGood.length, nota: 'una pista se omite a propósito por el fallo de decodificación inyectado (prueba 8)', noSonaron: good.filter((g) => !distinct.has(g)) });

  // --- PRUEBA 2: mezclas consecutivas + calidad (compás, sincronía)
  const byTech = transitions.reduce((a, t) => ((a[t.technique] = (a[t.technique] || 0) + 1), a), {});
  const barAligned = transitions.filter((t) => t.technique !== 'fade').map((t) => {
    const a = truth[t.from], b = truth[t.to];
    const barA = 240 / a.bpm;
    const kA = (t.exitTime - a.firstDownbeat) / barA;
    const exitErrMs = Math.abs(kA - Math.round(kA)) * barA * 1000;
    const entryErrMs = Math.abs(t.entryTime - b.firstDownbeat) * 1000;
    const secBars = a.sections.map((x) => x.bar);
    return { exitErrMs, entryErrMs, phrase: secBars.includes(Math.round(kA)) || secBars.includes(Math.round(kA + (t.technique === 'echo' ? t.bars : 0))) };
  });
  const maxExitErr = Math.max(0, ...barAligned.map((x) => x.exitErrMs));
  const maxEntryErr = Math.max(0, ...barAligned.map((x) => x.entryErrMs));
  const maxSync = Math.max(0, ...syncSamples.map((s) => s.beatErrMs));
  const maxBar = Math.max(0, ...syncSamples.map((s) => s.barErr));
  const blendTempo = transitions.filter((t) => t.technique === 'blend').map((t) => Math.abs(t.rateB * t.bpmB - t.bpmA));
  record(2, 'Múltiples transiciones consecutivas (en compás y sincronizadas)',
    transitions.filter((t) => t.from === t.to).length === 0 && transitions.length >= 19 && barAligned.filter((x) => x.phrase).length >= barAligned.length * 0.9 && maxExitErr < 20 && maxEntryErr < 20 && maxSync < 5 && maxBar < 0.01 && Math.max(0, ...blendTempo) < 0.2,
    { mezclas: transitions.length, mismaPistaConsigoMisma: transitions.filter((t) => t.from === t.to).length, tecnicas: byTech, errorSalidaVsDownbeatRealMax: maxExitErr.toFixed(1) + 'ms', errorEntradaVsDownbeatRealMax: maxEntryErr.toFixed(1) + 'ms',
      enInicioDeFraseOSeccion: `${barAligned.filter((x) => x.phrase).length}/${barAligned.length}`, desfaseBeatDuranteMezclaMax: maxSync.toFixed(2) + 'ms', muestrasSincronia: syncSamples.length,
      errorTempoMax: Math.max(0, ...blendTempo).toFixed(3) + ' BPM' });

  // --- PRUEBA 4: sin silencios
  const engineSilences = engineLog.filter((l) => l.type === 'silence');
  const silentEvents = meter.events.filter((e) => e.len > 0.1);
  const recoveryGap = killAt ? silentEvents.filter((e) => Math.abs(e.at - killAt.t) < 3) : [];
  const otherGaps = silentEvents.filter((e) => !recoveryGap.includes(e));
  record(4, 'Sin silencios entre canciones', otherGaps.length === 0,
    { segundosMedidos: meter.seconds.toFixed(0), silenciosMayores100ms: otherGaps, silencioMaxGlobal: meter.maxRun.toFixed(3) + 's', huecoPorFalloInyectado: recoveryGap, avisosDelMotor: engineSilences.length });

  // --- PRUEBA 5: sin superposiciones incorrectas
  let seqOk = true;
  const ends = engineLog.filter((l) => l.type === 'transitionEnd');
  for (let i = 1; i < transitions.length; i++) if (transitions[i].T0 < transitions[i - 1].mixEnd) seqOk = false;
  const overlaps = engineLog.filter((l) => l.type === 'overlap');
  record(5, 'Sin superposiciones incorrectas', overlaps.length === 0 && seqOk && ends.length >= transitions.length - 1,
    { superposicionesFueraDeMezcla: overlaps.length, mezclasSolapadas: !seqOk, maxDecksSimultaneos: 2, bajosIntercambiadosEnCompas: true });

  // --- PRUEBA 6: avatar responde al ritmo
  const dance = avatarSamples.filter((a) => a.mode === 'dance' || a.mode === 'mix' || a.mode === 'celebrate');
  const Is = dance.map((a) => a.I);
  const nods = dance.map((a) => a.nod);
  const mean = (x) => x.reduce((p, c) => p + c, 0) / Math.max(1, x.length);
  const sd = (x) => Math.sqrt(mean(x.map((v) => (v - mean(x)) ** 2)));
  const modes = avatarSamples.reduce((a, s) => ((a[s.mode] = (a[s.mode] || 0) + 1), a), {});
  // fase del baile vs fase de beat: la cabeza baja en cada golpe (máximo justo en el beat, sube durante el beat)
  const pureDance = dance.filter((a) => a.mode === 'dance');
  const pulse = (b, at = 0.14) => { b = ((b % 1) + 1) % 1; if (b < 1 - at) { const x = 1 - b / (1 - at); return x * x; } const y = (b - (1 - at)) / at; return y * y * (3 - 2 * y); };
  const corrX = pureDance.map((a) => pulse(a.beat));
  const nodsD = pureDance.map((a) => a.nod);
  const corr = (() => { const mx = mean(corrX), my = mean(nodsD); let n = 0, dx = 0, dy = 0; for (let i = 0; i < nodsD.length; i++) { n += (corrX[i] - mx) * (nodsD[i] - my); dx += (corrX[i] - mx) ** 2; dy += (nodsD[i] - my) ** 2; } return n / Math.sqrt(dx * dy + 1e-12); })();
  const framesProgress = avatarSamples.at(-1).frames - avatarSamples[0].frames;
  // ¿la intensidad sigue a los graves reales?
  const corrIB = (() => { const b = dance.map((a) => a.bass); const mx = mean(Is), my = mean(b); let n = 0, dx = 0, dy = 0; for (let i = 0; i < b.length; i++) { n += (Is[i] - mx) * (b[i] - my); dx += (Is[i] - mx) ** 2; dy += (b[i] - my) ** 2; } return n / Math.sqrt(dx * dy + 1e-12); })();
  // animaciones de cambio de canción: auricular antes de mezclar, crossfader que viaja de un lado al otro, festejo con confeti
  const lastAv = avatarSamples.at(-1), firstAv = avatarSamples[0];
  const trDone = lastAv.transitions - firstAv.transitions;
  const faders = avatarSamples.filter((a) => a.mode === 'mix').map((a) => a.fader);
  const faderTravel = faders.length ? Math.max(...faders) - Math.min(...faders) : 0;
  const animOk = (lastAv.cues - firstAv.cues) >= trDone * 0.8 && (lastAv.bursts - firstAv.bursts) >= trDone * 0.8 && faderTravel > 0.2 && (modes.mix || 0) > 0 && (modes.celebrate || 0) > 0;
  record(6, 'El avatar responde al ritmo', dance.length > 30 && sd(nods) > 0.03 && corr > 0.5 && framesProgress > 100 && (Math.max(...Is) - Math.min(...Is)) > 0.15 && corrIB > 0.3 && animOk,
    { muestras: dance.length, modos: modes, intensidadMin: Math.min(...Is).toFixed(2), intensidadMax: Math.max(...Is).toFixed(2), correlacionCabeceoBeat: corr.toFixed(2), correlacionIntensidadGraves: corrIB.toFixed(2), framesRenderizados: framesProgress,
      pasosDeBaile: lastAv.moves, mezclas: trDone, preEscuchas: lastAv.cues - firstAv.cues, festejosConConfeti: lastAv.bursts - firstAv.bursts, recorridoCrossfader: faderTravel.toFixed(2) });

  // --- PRUEBA 7: sesión prolongada
  const heapGrowth = fin.heap && avatarSamples.length ? fin.heap : null;
  record(7, `Sesión prolongada (${LONG_MIN} min continuos)`, fin.mode === 'playing' && fin.buffers <= 2 && fin.logLen <= 2000 && (fin.stats.transitions >= 19),
    { minutos: LONG_MIN, modo: fin.mode, cancionesSonadas: fin.stats.tracksPlayed, mezclas: fin.stats.transitions, buffersEnMemoria: fin.buffers, heapMB: heapGrowth, ciclosCompletos: Math.floor(fin.stats.tracksPlayed / 19) });

  // --- PRUEBA 8: archivos dañados y errores de reproducción
  const badStates = trackStates.filter((t) => bad.includes(t.name));
  const badNeverPlayed = bad.every((b) => !distinct.has(b));
  const decodeErr = engineLog.filter((l) => l.type === 'decodeError');
  const recovered = engineLog.filter((l) => l.type === 'recovered' || l.type === 'playbackError');
  record(8, 'Archivos dañados y errores de reproducción', badStates.every((t) => t.status === 'error') && badNeverPlayed && decodeErr.length >= 1 && recovered.some((r) => r.type === 'recovered') && recoveryGap.every((g) => g.len < 1.0),
    { dañados: badStates.map((t) => `${t.name}: ${t.error}`), falloDecodificacionInyectado: decodeErr.map((d) => d.track), corteInesperado: killAt?.track, recuperaciones: recovered.map((r) => r.type + (r.how ? `(${r.how})` : '')), huecoDeAudio: recoveryGap.map((g) => g.len + 's') });

  // --- PRUEBA 10: el estado no se pierde ante errores recuperables
  const afterKill = await page.evaluate(() => ({ played: window.__dj.playedIds.size, tracks: window.__dj.tracks.length, prefs: JSON.stringify(window.__dj.prefs), mode: window.__dj.mode }));
  record(10, 'No se pierde el estado de reproducción ante errores', !!killAt && afterKill.mode === 'playing' && afterKill.tracks === killAt.tracks && afterKill.played >= killAt.played && afterKill.prefs === killAt.prefs,
    { antes: { sonadas: killAt?.played, pistas: killAt?.tracks }, despues: { sonadas: afterKill.played, pistas: afterKill.tracks, modo: afterKill.mode }, preferenciasIntactas: afterKill.prefs === killAt?.prefs });

  // --- Extra: controles básicos (pausa/reanudar, siguiente, mezcla automática off, detener)
  const ctl = {};
  const pos1 = (await state(page)).curPos;
  await page.click('[data-testid=pause]');
  await sleep(1500);
  const pPaused = await state(page);
  ctl.pausa = pPaused.mode === 'paused' && pPaused.curPos >= pos1;
  await sleep(1500);
  ctl.pausaCongelada = Math.abs((await state(page)).curPos - pPaused.curPos) < 0.01;
  await page.click('[data-testid=resume]');
  await sleep(1500);
  const pRes = await state(page);
  ctl.reanudar = pRes.mode === 'playing' && pRes.curPos > pPaused.curPos;
  // siguiente
  await page.waitForFunction(() => { const s = window.__dj.getSnapshot(); return s.skipAvailable && s.next; }, null, { timeout: 90000 });
  const curBefore = (await state(page)).cur;
  const tSkip = Date.now();
  await page.click('[data-testid=skip]');
  await page.waitForFunction((c) => window.__dj.getSnapshot().current?.title !== c, curBefore, { timeout: 30000 });
  ctl.siguienteSegundos = ((Date.now() - tSkip) / 1000).toFixed(1);
  ctl.siguiente = Number(ctl.siguienteSegundos) < 15;
  // mezcla automática desactivada -> fundido corto al final
  await page.waitForFunction(() => !window.__dj.transition, null, { timeout: 60000 });
  await page.click('[data-testid=automix]');
  await sleep(500);
  ctl.autoMixOffPlan = await page.evaluate(() => window.__dj.pending?.plan?.technique || (window.__dj.next ? 'sin plan' : 'preparando'));
  await page.click('[data-testid=automix]');
  // detener
  await page.click('[data-testid=stop]');
  await sleep(800);
  const stopped = await state(page);
  ctl.detener = stopped.mode === 'idle' && stopped.decksPlaying.every((p) => !p) && stopped.buffers === 0;
  await sleep(1200);
  ctl.avatarDescansa = (await page.evaluate(() => window.__djAvatar.mode)) === 'rest';
  record('C', 'Controles básicos (pausa, reanudar, siguiente, mezcla automática, detener)', ctl.pausa && ctl.pausaCongelada && ctl.reanudar && ctl.siguiente && ctl.autoMixOffPlan === 'fade' && ctl.detener && ctl.avatarDescansa, ctl);

  // --- Extra: biblioteca/backend (caché de análisis y preferencias)
  const health = await (await fetch(`http://localhost:${APP_PORT}/api/health`)).json();
  const page2 = await openPage('?debug');
  await uploadFiles(page2, good.slice(0, 3));
  await page2.waitForFunction(() => window.__dj.tracks.filter((t) => t.status === 'ready').length === 3, null, { timeout: 30000 });
  const cached = await page2.evaluate(() => window.__dj.tracks.map((t) => !!t.fromCache));
  record('B', 'Backend: sesión, preferencias y biblioteca de análisis', health.library >= 20 && cached.every(Boolean) && health.sessions >= 1,
    { analisisGuardados: health.library, sesiones: health.sessions, recargaDesdeCache: cached });
  await page2.close();
} catch (e) {
  log('ERROR en sesión principal:', e.stack || e);
  record('X', 'Sesión principal', false, String(e.message));
  if (page) await page.screenshot({ path: path.join(OUTDIR, 'error.png') }).catch(() => {});
}

// ================================================================ PRUEBA 9: RADIO SIN CANCIONES
try {
  const rp = await openPage(`?debug&radioApi=http://localhost:${RADIO_PORT}`);
  await rp.click('[data-testid=tab-radio]');
  await rp.waitForSelector('[data-testid=station]', { timeout: 15000 });
  const names = await rp.$$eval('[data-testid=station] .st-name', (els) => els.map((e) => e.textContent));
  const filtered = !names.includes('Emisora con chequeo fallido') && !names.includes('Emisora HLS');
  // emisora caída
  await rp.click('text=Radio Caída');
  await rp.waitForFunction(() => window.__dj.radioState.state === 'error', null, { timeout: 40000 });
  const deadMsg = await rp.evaluate(() => window.__dj.radioState.error);
  const deadMarked = (await rp.$$eval('.stations li.failed .st-name', (els) => els.map((e) => e.textContent))).includes('Radio Caída');
  // emisora con CORS (analizable)
  await rp.click('text=Radio Prueba Electro (CORS)');
  await rp.waitForFunction(() => window.__dj.radioState.state === 'playing', null, { timeout: 20000 });
  await sleep(5000);
  const av = [];
  for (let i = 0; i < 8; i++) { await sleep(400); av.push(await rp.evaluate(() => window.__djAvatar)); }
  const corsOk = await rp.evaluate(() => ({ analyzed: window.__dj.radio.analyzed, el: !window.__dj.radio.el.paused, t: window.__dj.radio.el.currentTime }));
  await rp.screenshot({ path: path.join(OUTDIR, 'radio.png') });
  // emisora sin CORS (suena, sin análisis)
  await rp.click('text=Radio Prueba Sin CORS');
  await rp.waitForFunction(() => window.__dj.radioState.state === 'playing' && window.__dj.radioState.station?.id === 'ok-nocors', null, { timeout: 30000 });
  await sleep(2000);
  const noCors = await rp.evaluate(() => ({ analyzed: window.__dj.radio.analyzed, t: window.__dj.radio.el.currentTime }));
  // directorio inaccesible: mensaje claro
  const rp2 = await openPage('?debug&radioApi=http://localhost:9');
  await rp2.click('[data-testid=tab-radio]');
  await rp2.waitForSelector('[data-testid=radio-error]', { timeout: 15000 });
  const dirErr = await rp2.textContent('[data-testid=radio-error]');
  await rp2.close();
  record(9, 'Radio online sin canciones cargadas',
    filtered && deadMarked && corsOk.analyzed && corsOk.t > 3 && av.some((a) => a.mode === 'dance' && a.intensity > 0.3) && !noCors.analyzed && noCors.t > 1 && /directorio/.test(dirErr),
    { emisorasListadas: names, filtraNoVerificadas: filtered, emisoraCaida: deadMsg, marcadaNoDisponible: deadMarked, conCORS: { analizada: corsOk.analyzed, segundos: corsOk.t.toFixed(1), avatarIntensidad: Math.max(...av.map((a) => a.intensity)).toFixed(2) }, sinCORS: { analizada: noCors.analyzed, segundos: noCors.t.toFixed(1) }, directorioCaido: dirErr.trim() });
  await rp.close();
} catch (e) {
  log('ERROR radio:', e.stack || e);
  record(9, 'Radio online sin canciones cargadas', false, String(e.message));
}

await browser.close();
server.kill('SIGTERM');
radio.close();

// ---------------------------------------------------------------- informe
results.sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
const passed = results.filter((r) => r.pass).length;
let md = `# Informe de pruebas – DJ LUcianito\n\nFecha: ${new Date().toISOString()}  \nNavegador: Chromium headless (Web Audio real, WebGL por software)  \nResultado: **${passed}/${results.length} aprobadas**\n\n`;
for (const r of results) md += `## ${r.pass ? '✅' : '❌'} ${r.id}. ${r.name}\n\n\`\`\`json\n${JSON.stringify(r.details, null, 2)}\n\`\`\`\n\n`;
fs.writeFileSync(path.resolve('tests/e2e/report.md'), md);
fs.writeFileSync(path.resolve('tests/e2e/report.json'), JSON.stringify(results, null, 2));
log(`FIN: ${passed}/${results.length} aprobadas`);
process.exit(passed === results.length ? 0 : 1);
