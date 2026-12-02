import { engine } from '../engine.js';

function Toggle({ label, checked, onChange, testid }) {
  return (
    <label className="toggle" data-testid={testid}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="track"><span className="thumb" /></span>
      {label}
    </label>
  );
}

export default function Controls({ s, onRadio }) {
  const radio = s.sourceMode === 'radio';
  const idle = !radio && s.mode === 'idle';
  const noTracks = s.tracks.length === 0;
  return (
    <div className="controls">
      {idle ? (
        <div className="start-wrap">
          <button className="btn-start" data-testid="start" disabled={noTracks} onClick={() => engine.start()}>
            <span>▶ INICIAR DJ</span>
            <small>MODO FIESTA · mezcla automática sin parar</small>
          </button>
          {noTracks && (
            <button className="btn-radio-alt" onClick={onRadio}>📻 ¿Sin canciones? ESCUCHAR RADIO ONLINE</button>
          )}
        </div>
      ) : (
        <div className="transport">
          {(radio ? s.radio.state === 'paused' : s.mode === 'paused') ? (
            <button className="btn" data-testid="resume" onClick={() => engine.resume()}>▶ Reproducir</button>
          ) : (
            <button className="btn" data-testid="pause" onClick={() => engine.pause()} disabled={!radio && s.mode === 'waiting'}>⏸ Pausar</button>
          )}
          {!radio && <button className="btn" data-testid="skip" onClick={() => engine.skip()} disabled={!s.skipAvailable || !s.next}>⏭ Siguiente</button>}
          <button className="btn danger" data-testid="stop" onClick={() => engine.stop()}>⏹ Detener</button>
        </div>
      )}
      <div className="sliders">
        <label className="volume">
          🔊
          <input type="range" min="0" max="1" step="0.01" value={s.prefs.volume} data-testid="volume" onChange={(e) => engine.setVolume(Number(e.target.value))} />
        </label>
        {!radio && (
          <>
            <Toggle label="Mezcla automática" testid="automix" checked={s.prefs.autoMix} onChange={(v) => engine.setPref('autoMix', v)} />
            <Toggle label="Aleatorio inteligente" testid="shuffle" checked={s.prefs.smartShuffle} onChange={(v) => engine.setPref('smartShuffle', v)} />
          </>
        )}
      </div>
    </div>
  );
}
