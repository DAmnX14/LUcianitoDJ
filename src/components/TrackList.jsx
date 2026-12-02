import { useRef } from 'react';
import { engine } from '../engine.js';
import { fmtTime } from './format.js';

const STATUS = { pending: 'En cola', analyzing: 'Analizando…', ready: 'Analizada', error: 'Error' };
const PLAY = { playing: '▶ Sonando', next: '⏭ Siguiente', played: '✓ Sonó', error: '⚠ Omitida', queued: '' };

export function UploadButton({ big }) {
  const ref = useRef();
  return (
    <>
      <button className={big ? 'btn-upload big' : 'btn-upload'} onClick={() => ref.current.click()} data-testid="upload">
        ⬆ CARGAR MIS CANCIONES
        {big && <small>o arrastra tus archivos aquí · MP3, WAV, OGG, M4A, FLAC…</small>}
      </button>
      <input ref={ref} type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac,.opus,.webm" multiple hidden data-testid="file-input"
        onChange={(e) => { engine.addFiles(e.target.files); e.target.value = ''; }} />
    </>
  );
}

export default function TrackList({ s }) {
  if (!s.tracks.length) return null;
  return (
    <div className="tracklist">
      <div className="tl-head">
        <span>{s.tracks.length} canciones</span>
        <span>{s.analyzingCount ? `analizando ${s.analyzingCount}…` : `${s.readyCount} listas`}</span>
      </div>
      <ul data-testid="tracklist">
        {s.tracks.map((t) => (
          <li key={t.id} className={`tl-item ${t.playState} ${t.status}`} title={t.error || t.name} data-status={t.status} data-play={t.playState}>
            <div className="tl-main">
              <div className="tl-title">{t.title}</div>
              <div className="tl-artist">{t.artist || '—'}</div>
            </div>
            <div className="tl-side">
              <div className="tl-dur">{fmtTime(t.duration)}</div>
              <div className={'tl-badge ' + t.status}>
                {t.status === 'ready' ? `${t.bpm?.toFixed(0)} BPM · ${t.key}` : STATUS[t.status]}
              </div>
              {PLAY[t.playState] && <div className={'tl-play ' + t.playState}>{PLAY[t.playState]}</div>}
            </div>
            {t.playState !== 'playing' && t.playState !== 'next' && (
              <button className="tl-del" aria-label="Quitar" onClick={() => engine.removeTrack(t.id)}>×</button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
