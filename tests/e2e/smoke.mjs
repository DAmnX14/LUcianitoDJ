import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import path from 'node:path';
import fs from 'node:fs';
const dir = path.resolve('tests/fixtures/tracks');
const files = fs.readdirSync(dir).filter((f) => /^0[1-3]/.test(f)).map((f) => ({ name: f, mimeType: f.endsWith('.mp3') ? 'audio/mpeg' : 'audio/wav', buffer: fs.readFileSync(path.join(dir, f)) }));
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('[console]', m.type(), m.text()); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto('http://localhost:8787/?testLen=20');
await page.waitForTimeout(1500);
await page.screenshot({ path: process.env.OUT + '/empty.png' });
await page.setInputFiles('[data-testid=file-input]', files);
await page.waitForFunction(() => window.__dj.tracks.filter((t) => t.status === 'ready').length >= 3, null, { timeout: 60000 });
await page.click('[data-testid=start]');
for (let i = 0; i < 8; i++) {
  await page.waitForTimeout(4000);
  const st = await page.evaluate(() => ({ mode: window.__dj.mode, ctx: window.__dj.ctx.state, t: window.__dj.ctx.currentTime.toFixed(1), cur: window.__dj.getSnapshot().current?.title, mix: window.__dj.getSnapshot().mix, av: window.__djAvatar }));
  console.log(JSON.stringify(st));
}
await page.screenshot({ path: process.env.OUT + '/playing.png' });
console.log(JSON.stringify(await page.evaluate(() => window.__dj.log.filter((l) => !['analyzed'].includes(l.type))), null, 0));
await browser.close();
