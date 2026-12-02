import { useEffect, useRef, useState } from 'react';
import { engine } from '../engine.js';
import { fmtTime } from './format.js';

const STATUS = { playing: '▶ Sonando', next: '⏭ Siguiente', played: '✓ Sonó', error: '⚠ Omitido', queued: '' };

/** Los dos reproductores oficiales (decks de YouTube). Siempre montados para no cortar la música al cambiar de pestaña. */
export function YouTubeStage({ s, visible }) {
  const a = useRef(), b = useRef();
  useEffect(() => { engine.yt.attach(a.current, b.current); }, []);
  const y = s.youtube;
  const fv = y.fadeVisual;
  const op = (i) => (fv ? (i === fv.to ? fv.p : 1 - fv.p) : i === y.activePlayer ? 1 : 0);
  return (
    <div className="yt-stage" style={{ display: visible ? 'block' : 'none' }} data-testid="yt-stage">
      {[a, b].map((r, i) => (
        <div key={i} ref={r} className="yt-player" style={{ opacity: op(i), zIndex: op(i) >= 0.5 ? 2 : 1 }} />
      ))}
      {y.fade && <div className="yt-fade">{y.fade.waiting ? 'Cargando la siguiente…' : `Fundido ${Math.round(y.fade.progress * 100)}%`}</div>}
    </div>
  );
}

export default function YouTubePanel({ s }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const y = s.youtube;
  const ytActive = s.sourceMode === 'youtube';

  async function add(e) {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy(true);
    setError('');
    try {
      const n = await engine.yt.addUrl(url);
      engine.notify(n > 1 ? `Se agregaron ${n} videos de la playlist` : 'Video agregado', 'info');
      setUrl('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function play() {
    setError('');
    try { await engine.startYouTube(); } catch (err) { setError(err.message); }
  }

  return (
    <div className="ytp">
      <form className="radio-search" onSubmit={add}>
        <input placeholder="Pega un link de video o playlist de YouTube" value={url} onChange={(e) => setUrl(e.target.value)} data-testid="yt-url" />
        <button className="btn" disabled={busy} data-testid="yt-add">{busy ? '…' : 'Agregar'}</button>
      </form>
      {error && <div className="radio-msg err" data-testid="yt-error">{error}</div>}
      {y.queue.length > 0 && !ytActive && (
        <button className="btn-start yt" onClick={play} data-testid="yt-play">
          <span>▶ PONER YOUTUBE</span>
          <small>{y.queue.length} videos · fundido automático entre canciones</small>
        </button>
      )}
      {y.queue.length > 0 && (
        <div className="tracklist">
          <div className="tl-head">
            <span>{y.queue.length} videos</span>
            <button className="link" onClick={() => engine.yt.clearQueue() || engine.stopYouTube()}>Vaciar lista</button>
          </div>
          <ul data-testid="yt-queue">
            {y.queue.map((it, i) => (
              <li key={it.key} className={`tl-item ${it.status}`} title={it.error || ''} data-status={it.status}>
                <img className="yt-thumb" src={`https://i.ytimg.com/vi/${it.id}/default.jpg`} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
                <div className="tl-main">
                  <div className="tl-title">{it.title || `Video ${i + 1}`}</div>
                  <div className="tl-artist">{it.error ? <span className="err">{it.error}</span> : it.author || it.id}</div>
                </div>
                <div className="tl-side">
                  {STATUS[it.status] && <div className={'tl-play ' + it.status}>{STATUS[it.status]}</div>}
                </div>
                {it.status !== 'playing' && it.status !== 'next' && (
                  <button className="tl-del" aria-label="Quitar" onClick={() => engine.yt.removeItem(it.key)}>×</button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!y.queue.length && (
        <div className="empty">
          <p>Pega links de videos o de playlists de YouTube y el DJ los pondrá uno tras otro, con fundido entre canciones.</p>
        </div>
      )}
      <p className="radio-note">
        Se usa el reproductor oficial de YouTube, que debe verse mientras suena; YouTube puede mostrar anuncios. Con YouTube el DJ no puede analizar el audio
        (el navegador no lo permite), así que no hay sincronización de BPM: las canciones se encadenan con fundidos. Para mezclas sincronizadas, usa tus archivos.
        Algunos videos no permiten reproducirse fuera de YouTube: se omiten solos.
      </p>
    </div>
  );
}

export function YouTubeNow({ s }) {
  const y = s.youtube;
  const c = y.current;
  const pct = c && c.duration ? Math.min(100, (c.pos / c.duration) * 100) : 0;
  const label = (it) => it.title || `Video ${y.queue.findIndex((q) => q.key === it.key) + 1}`;
  return (
    <div className="now">
      <div className="now-row">
        <div className="label">YOUTUBE</div>
        <div className="title" data-testid="current-title">{c ? (c.title || (c.pos > 0 ? label(c) : 'Cargando video…')) : y.state === 'error' ? y.error : 'Cargando…'}</div>
        {c?.author && <div className="meta"><span>{c.author}</span></div>}
      </div>
      {c && <div className="progress"><div style={{ width: pct + '%' }} /><span>{fmtTime(c.pos)} / {fmtTime(c.duration)}</span></div>}
      {y.fade ? (
        <div className="mix-ind live mixing"><span className="dot pulse" />{y.fade.waiting ? 'Cargando la siguiente canción…' : `FUNDIDO CRUZADO · ${Math.round(y.fade.dur)} s`}
          <div className="mix-bar"><div style={{ width: `${Math.round(y.fade.progress * 100)}%` }} /></div></div>
      ) : (
        <div className="mix-ind"><span className="dot" />Fundido automático al final de cada canción · sin análisis de BPM en YouTube</div>
      )}
      <div className="now-row next">
        <div className="label">SIGUE</div>
        <div className="title small" data-testid="next-title">{y.next ? label(y.next) : '—'}</div>
      </div>
    </div>
  );
}
