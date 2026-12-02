import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { engine } from './engine.js';
import { useEngine } from './useEngine.js';
import NowPlaying from './components/NowPlaying.jsx';
import Controls from './components/Controls.jsx';
import TrackList, { UploadButton } from './components/TrackList.jsx';
import RadioPanel from './components/RadioPanel.jsx';
import YouTubePanel, { YouTubeStage, YouTubeNow } from './components/YouTubePanel.jsx';
import { getSession, savePrefs, logStats } from './api.js';

const DJScene = lazy(() => import('./components/DJScene.jsx'));

function useSession(s) {
  const session = useRef(null);
  const loaded = useRef(false);
  useEffect(() => {
    getSession().then((ses) => {
      session.current = ses;
      if (ses.prefs) {
        for (const [k, v] of Object.entries(ses.prefs)) if (k in engine.prefs) engine.prefs[k] = v;
        engine.emit();
      }
      loaded.current = true;
    });
    engine.onStats = (stats) => session.current && logStats(session.current.id, stats);
  }, []);
  const prefsKey = JSON.stringify(s.prefs);
  useEffect(() => {
    if (!loaded.current || !session.current) return;
    const h = setTimeout(() => savePrefs(session.current.id, s.prefs), 600);
    return () => clearTimeout(h);
  }, [prefsKey]); // eslint-disable-line
}

function Settings({ s, onClose }) {
  return (
    <div className="settings" onClick={(e) => e.stopPropagation()}>
      <div className="set-title">Ajustes</div>
      <div className="set-row">
        <span>Tiempo por canción</span>
        <div className="seg">
          {[['short', 'Corto'], ['normal', 'Normal'], ['full', 'Completa']].map(([v, l]) => (
            <button key={v} className={s.prefs.trackLength === v ? 'on' : ''} onClick={() => engine.setPref('trackLength', v)}>{l}</button>
          ))}
        </div>
      </div>
      <label className="set-row">
        <span>Anteojos del DJ</span>
        <input type="checkbox" checked={s.prefs.sunglasses} onChange={(e) => engine.setPref('sunglasses', e.target.checked)} />
      </label>
      <div className="set-stats">
        Sesión: {s.stats.tracksPlayed} canciones · {s.stats.transitions} mezclas · {s.stats.recoveries} recuperaciones
      </div>
      <button className="btn" onClick={onClose}>Cerrar</button>
    </div>
  );
}

export default function App() {
  const s = useEngine();
  const [tab, setTab] = useState('local');
  const [drag, setDrag] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  useSession(s);

  useEffect(() => {
    let depth = 0;
    const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
    const enter = (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; setDrag(true); };
    const over = (e) => { if (hasFiles(e)) e.preventDefault(); };
    const leave = () => { depth = Math.max(0, depth - 1); if (!depth) setDrag(false); };
    const drop = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDrag(false);
      const n = engine.addFiles(e.dataTransfer.files);
      if (n) setTab('local');
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

  const recentNotices = s.notices.filter((n) => Date.now() - n.at < 7000);

  return (
    <div className="app" onClick={() => showSettings && setShowSettings(false)}>
      <header>
        <div className="logo">🦖 DJ <b>LUcianito</b></div>
        <nav className="tabs">
          <button className={tab === 'local' ? 'on' : ''} onClick={() => setTab('local')} data-testid="tab-local">🎵 Mis canciones</button>
          <button className={tab === 'youtube' ? 'on' : ''} onClick={() => setTab('youtube')} data-testid="tab-youtube">▶ YouTube</button>
          <button className={tab === 'radio' ? 'on' : ''} onClick={() => setTab('radio')} data-testid="tab-radio">📻 Radio online</button>
        </nav>
        <button className="gear" aria-label="Ajustes" onClick={(e) => { e.stopPropagation(); setShowSettings((v) => !v); }}>⚙</button>
        {showSettings && <Settings s={s} onClose={() => setShowSettings(false)} />}
      </header>
      <main>
        <section className="stage">
          <div className="scene">
            <Suspense fallback={<div className="scene-loading">Cargando al DJ…</div>}>
              <DJScene />
            </Suspense>
            <div className={'state-badge ' + s.mode}>
              {s.sourceMode === 'youtube' ? (s.youtube.fade && !s.youtube.fade.waiting ? '🎚 FUNDIENDO' : '▶ YOUTUBE') :
                s.sourceMode === 'radio' ? (s.radio.state === 'playing' ? '📻 EN VIVO' : 'RADIO') :
                s.mode === 'playing' ? (s.mix && (s.mix.state === 'mixing' || s.mix.state === 'armed') ? '🎚 MEZCLANDO' : '🔥 MODO FIESTA') :
                s.mode === 'paused' ? '⏸ PAUSA' : s.mode === 'waiting' ? '🔍 ANALIZANDO' : s.stats.tracksPlayed ? '😴 DESCANSANDO' : '🎧 ESPERANDO MÚSICA'}
            </div>
          </div>
          {s.sourceMode === 'youtube' ? <YouTubeNow s={s} /> : <NowPlaying s={s} />}
          <Controls s={s} onRadio={() => setTab('radio')} />
        </section>
        <aside className="side">
          <YouTubeStage s={s} visible={tab === 'youtube' || s.sourceMode === 'youtube'} />
          {tab === 'youtube' ? (
            <YouTubePanel s={s} />
          ) : tab === 'local' ? (
            <>
              <UploadButton big={!s.tracks.length} />
              {!s.tracks.length && (
                <div className="empty">
                  <p>Agrega tu música y el DJ la analizará (BPM, compases, tonalidad, energía) para mezclarla sola.</p>
                  <button className="btn-radio-alt" onClick={() => setTab('radio')}>📻 ESCUCHAR RADIO ONLINE</button>
                </div>
              )}
              <TrackList s={s} />
            </>
          ) : (
            <RadioPanel s={s} />
          )}
        </aside>
      </main>
      {drag && <div className="drop-overlay">Suelta tus canciones 🎶<small>la música actual no se interrumpe</small></div>}
      <div className="toasts">
        {recentNotices.map((n) => <div key={n.id} className={'toast ' + n.kind}>{n.msg}</div>)}
      </div>
    </div>
  );
}
