// Prueba del modo YouTube con el simulador de la IFrame API (YouTube no es accesible en el entorno de pruebas).
// Uso: npm run build && node tests/e2e/youtube.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { startMockRadio } from './mock-radio.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const APP = 8792, MOCK = 8793;
const OUT = path.resolve('tests/e2e/out');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, pass, details) => { results.push({ name, pass, details }); console.log(`${pass ? '✅' : '❌'} ${name} — ${JSON.stringify(details)}`); };

const dataDir = fs.mkdtempSync('/tmp/claude-0/dj-yt-');
const server = spawn('node', ['server/index.js'], { env: { ...process.env, PORT: String(APP), DJ_DATA_DIR: dataDir }, stdio: 'ignore' });
const mock = await startMockRadio(MOCK);
await sleep(800);
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
const yt = () => page.evaluate(() => { const s = window.__dj.getSnapshot(); return { src: s.sourceMode, y: s.youtube, av: window.__djAvatar?.mode, log: window.__dj.log.filter((l) => l.type.startsWith('yt_')).map((l) => l.type) }; });

try {
  await page.goto(`http://localhost:${APP}/?debug&ytApi=http://localhost:${MOCK}/yt/iframe_api.js`);
  await page.waitForFunction(() => !!window.__dj);
  await page.click('[data-testid=tab-youtube]');

  // 1. link inválido
  await page.fill('[data-testid=yt-url]', 'https://vimeo.com/123');
  await page.click('[data-testid=yt-add]');
  const invalid = await page.textContent('[data-testid=yt-error]');
  check('Link inválido muestra un aviso claro', /no parece de YouTube/.test(invalid), invalid);

  // 2. playlist
  await page.fill('[data-testid=yt-url]', 'https://www.youtube.com/playlist?list=PLtest1234567');
  await page.click('[data-testid=yt-add]');
  await page.waitForFunction(() => window.__dj.yt.queue.length === 5, null, { timeout: 20000 });
  // 3. video suelto (formato youtu.be)
  await page.fill('[data-testid=yt-url]', 'https://youtu.be/vidSingle01?si=xyz');
  await page.click('[data-testid=yt-add]');
  await page.waitForFunction(() => window.__dj.yt.queue.length === 6, null, { timeout: 10000 });
  check('Agregar playlist (5) y video suelto', true, (await yt()).y.queue.map((q) => q.id));

  // 4. reproducir (orden de lista para que sea determinista)
  await page.evaluate(() => window.__dj.setPref('smartShuffle', false));
  await page.click('[data-testid=yt-play]');
  await page.waitForFunction(() => window.__dj.yt.state === 'playing', null, { timeout: 15000 });
  const t0 = await page.evaluate(() => performance.now());
  await sleep(2000);
  await page.screenshot({ path: path.join(OUT, 'youtube.png') });

  // 5. cambiar de pestaña no corta la música
  await page.click('[data-testid=tab-local]');
  await sleep(1500);
  const stageVisible = await page.isVisible('[data-testid=yt-stage]');
  const stillPlaying = (await yt()).y.state === 'playing';
  check('Cambiar de pestaña no interrumpe y el reproductor sigue visible', stageVisible && stillPlaying, { stageVisible, stillPlaying });

  // 6. reproducción continua con fundidos
  await page.waitForFunction(() => window.__dj.yt.stats.transitions >= 3, null, { timeout: 120000 });
  const st = await yt();
  const bad = st.y.queue.find((q) => q.id === 'BADVIDEO150');
  check('Encadena canciones con fundido automático', st.y.stats.transitions >= 3, { transiciones: st.y.stats.transitions, eventos: [...new Set(st.log)] });
  check('Video que no permite inserción se omite solo', bad.status === 'error' && /fuera de YouTube/.test(bad.error), bad);

  // 7. sin silencios y sin más de 2 reproductores a la vez
  const samples = await page.evaluate((t) => window.__ytMock.samples.filter((s) => s.t > t + 1500), t0);
  let run = 0, maxGap = 0;
  for (const s of samples) { if (s.audible < 0.3) { run += 50; maxGap = Math.max(maxGap, run); } else run = 0; }
  const maxPlaying = Math.max(...samples.map((s) => s.playing));
  const minAudible = Math.min(...samples.map((s) => s.audible));
  check('Sin silencios ni superposiciones (volumen total y reproductores activos)', maxGap <= 100 && maxPlaying <= 2, { huecoMaxMs: maxGap, volumenMinimo: minAudible.toFixed(2), maxReproductoresSimultaneos: maxPlaying, muestras: samples.length });

  // 8. avatar
  const modes = new Set();
  for (let i = 0; i < 20; i++) { modes.add(await page.evaluate(() => window.__djAvatar?.mode)); await sleep(300); }
  check('El avatar baila con YouTube', modes.has('dance') || modes.has('mix') || modes.has('celebrate'), [...modes]);

  // 9. siguiente
  await page.waitForFunction(() => window.__dj.getSnapshot().skipAvailable, null, { timeout: 30000 });
  const before = (await yt()).y.current.id;
  const ts = Date.now();
  await page.click('[data-testid=skip]');
  await page.waitForFunction((b) => window.__dj.yt.curItem?.id !== b, before, { timeout: 15000 });
  check('Siguiente canción con fundido corto', Date.now() - ts < 6000, { segundos: ((Date.now() - ts) / 1000).toFixed(1) });

  // 10. pausa / reanudar / detener
  await page.waitForFunction(() => !window.__dj.yt.fade, null, { timeout: 15000 });
  await page.click('[data-testid=pause]');
  await sleep(800);
  const paused = await page.evaluate(() => ({ s: window.__dj.yt.state, playing: window.__ytMock.players.filter((p) => p.getPlayerState() === 1).length }));
  await page.click('[data-testid=resume]');
  await sleep(1200);
  const resumed = await page.evaluate(() => ({ s: window.__dj.yt.state, playing: window.__ytMock.players.filter((p) => p.getPlayerState() === 1).length }));
  await page.click('[data-testid=stop]');
  await sleep(500);
  const stopped = await page.evaluate(() => ({ src: window.__dj.sourceMode, playing: window.__ytMock.players.filter((p) => p.getPlayerState() === 1).length }));
  check('Pausa, reanudar y detener', paused.s === 'paused' && paused.playing === 0 && resumed.s === 'playing' && resumed.playing === 1 && stopped.playing === 0 && stopped.src === 'local', { paused, resumed, stopped });
} catch (e) {
  console.log('ERROR', e.stack || e);
  check('Ejecución', false, String(e.message));
  await page.screenshot({ path: path.join(OUT, 'youtube-error.png') }).catch(() => {});
}
await browser.close();
server.kill();
mock.close();
const ok = results.filter((r) => r.pass).length;
console.log(`FIN YouTube: ${ok}/${results.length}`);
process.exit(ok === results.length ? 0 : 1);
