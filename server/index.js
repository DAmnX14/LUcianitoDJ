// Backend de DJ VIRTUAL IA (Node.js, sin dependencias externas)
//  - Gestión de sesiones y preferencias del usuario
//  - Biblioteca musical: caché de análisis por huella de archivo (re-cargar las mismas canciones es instantáneo)
//  - Estadísticas de la fiesta
//  - Sirve la app compilada (dist/)
// El audio NUNCA se sube al servidor: todo el procesamiento es local en el navegador.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.DJ_DATA_DIR || path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const DIST = path.join(ROOT, 'dist');
const PORT = Number(process.env.PORT || 8787);
const MAX_BODY = 512 * 1024;
const MAX_LIBRARY = 20000;

fs.mkdirSync(DATA_DIR, { recursive: true });
let db = { sessions: {}, library: {} };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch { /* base nueva */ }

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_FILE); // escritura atómica
  }, 300);
}

const DEFAULT_PREFS = { volume: 0.85, autoMix: true, smartShuffle: true, trackLength: 'normal', sunglasses: true };
const PREF_KEYS = {
  volume: (v) => typeof v === 'number' && v >= 0 && v <= 1,
  autoMix: (v) => typeof v === 'boolean',
  smartShuffle: (v) => typeof v === 'boolean',
  trackLength: (v) => ['short', 'normal', 'full'].includes(v),
  sunglasses: (v) => typeof v === 'boolean',
  radioGenre: (v) => typeof v === 'string' && v.length < 40,
};

function send(res, code, obj, headers = {}) {
  const body = obj === undefined ? '' : JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('payload demasiado grande'), { code: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve(null);
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(Object.assign(new Error('JSON inválido'), { code: 400 })); }
    });
    req.on('error', reject);
  });
}

function sanitizePrefs(p) {
  const out = {};
  for (const [k, ok] of Object.entries(PREF_KEYS)) if (p && k in p && ok(p[k])) out[k] = p[k];
  return out;
}

const validId = (s) => typeof s === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(s);

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = req.method;

  if (parts[1] === 'health') return send(res, 200, { ok: true, sessions: Object.keys(db.sessions).length, library: Object.keys(db.library).length });

  if (parts[1] === 'session' && parts.length === 2 && method === 'POST') {
    const body = (await readBody(req)) || {};
    let id = validId(body.id) && db.sessions[body.id] ? body.id : null;
    if (!id) {
      id = crypto.randomUUID().replace(/-/g, '');
      db.sessions[id] = { created: Date.now(), prefs: { ...DEFAULT_PREFS }, stats: { parties: 0, tracksPlayed: 0, transitions: 0, recoveries: 0, errors: 0 } };
    }
    db.sessions[id].lastSeen = Date.now();
    save();
    return send(res, 200, { id, prefs: db.sessions[id].prefs, stats: db.sessions[id].stats });
  }

  if (parts[1] === 'session' && validId(parts[2])) {
    const s = db.sessions[parts[2]];
    if (!s) return send(res, 404, { error: 'sesión no encontrada' });
    if (parts[3] === 'prefs' && method === 'GET') return send(res, 200, s.prefs);
    if (parts[3] === 'prefs' && method === 'PUT') {
      s.prefs = { ...s.prefs, ...sanitizePrefs(await readBody(req)) };
      s.lastSeen = Date.now();
      save();
      return send(res, 200, s.prefs);
    }
    if (parts[3] === 'stats' && method === 'POST') {
      const b = (await readBody(req)) || {};
      for (const k of ['tracksPlayed', 'transitions', 'recoveries', 'errors']) {
        if (Number.isFinite(b[k]) && b[k] >= 0) s.stats[k] = Math.max(s.stats[k] || 0, Math.floor(b[k]));
      }
      save();
      return send(res, 200, s.stats);
    }
  }

  if (parts[1] === 'library' && /^[a-f0-9]{8,64}$/.test(parts[2] || '')) {
    const fp = parts[2];
    if (method === 'GET') {
      const e = db.library[fp];
      if (!e) return send(res, 200, null); // sin caché: el cliente analiza
      e.lastUsed = Date.now();
      return send(res, 200, e.analysis);
    }
    if (method === 'PUT') {
      const a = await readBody(req);
      if (!a || typeof a.bpm !== 'number' || typeof a.version !== 'number' || !Array.isArray(a.barEnergy)) return send(res, 400, { error: 'análisis inválido' });
      db.library[fp] = { analysis: a, lastUsed: Date.now() };
      const keys = Object.keys(db.library);
      if (keys.length > MAX_LIBRARY) {
        keys.sort((x, y) => db.library[x].lastUsed - db.library[y].lastUsed).slice(0, keys.length - MAX_LIBRARY).forEach((k) => delete db.library[k]);
      }
      save();
      return send(res, 200, { ok: true });
    }
  }
  return send(res, 404, { error: 'ruta no encontrada' });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };

function serveStatic(req, res, url) {
  let p = path.normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = path.join(DIST, p);
  if (!file.startsWith(DIST)) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Compila la app con "npm run build" o usa "npm run dev".'); }
  const ext = path.extname(file);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': file.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    serveStatic(req, res, url);
  } catch (e) {
    send(res, e.code && Number.isInteger(e.code) ? e.code : 500, { error: e.message || 'error' });
  }
});

server.listen(PORT, () => console.log(`DJ VIRTUAL IA backend en http://localhost:${PORT}`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { clearTimeout(saveTimer); try { fs.writeFileSync(DB_FILE, JSON.stringify(db)); } catch { /* */ } process.exit(0); });
