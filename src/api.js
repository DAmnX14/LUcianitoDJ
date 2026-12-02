// Cliente del backend (preferencias, sesión, biblioteca de análisis).
// Si el servidor no está disponible, usa localStorage para no bloquear la fiesta.
const BASE = '/api';
let online = true;

async function req(method, path, body) {
  if (!online) throw new Error('offline');
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 4000);
  try {
    const r = await fetch(BASE + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } catch (e) {
    if (e.name === 'AbortError' || e instanceof TypeError) online = false; // servidor caído: modo local
    throw e;
  } finally {
    clearTimeout(to);
  }
}

const LS = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* lleno */ } },
};

export async function getSession() {
  let id = LS.get('dj.session', null);
  try {
    const s = await req('POST', '/session', { id });
    if (s?.id) { LS.set('dj.session', s.id); return s; }
  } catch { /* local */ }
  if (!id) { id = 'local-' + Math.random().toString(36).slice(2); LS.set('dj.session', id); }
  return { id, prefs: LS.get('dj.prefs', null), local: true };
}

export async function savePrefs(sessionId, prefs) {
  LS.set('dj.prefs', prefs);
  try { await req('PUT', `/session/${encodeURIComponent(sessionId)}/prefs`, prefs); } catch { /* local */ }
}

export async function logStats(sessionId, stats) {
  try { await req('POST', `/session/${encodeURIComponent(sessionId)}/stats`, stats); } catch { /* opcional */ }
}

export async function getCachedAnalysis(fp) {
  try {
    const r = await req('GET', `/library/${fp}`);
    if (r) return r;
  } catch { /* local */ }
  return LS.get('dj.lib.' + fp, null);
}

export async function putCachedAnalysis(fp, data) {
  LS.set('dj.lib.' + fp, data);
  try { await req('PUT', `/library/${fp}`, data); } catch { /* local */ }
}
