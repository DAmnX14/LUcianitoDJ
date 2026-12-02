import { fmtTime } from './format.js';

function MixIndicator({ mix, autoMix }) {
  if (!mix) return null;
  if (mix.state === 'preparing') return <div className="mix-ind prep"><span className="dot" /> Preparando la siguiente canción en el otro deck…</div>;
  if (mix.state === 'planned') {
    return (
      <div className="mix-ind planned" title={mix.reasons?.join(' · ')}>
        <span className="dot" />
        {autoMix ? 'Mezcla automática' : 'Siguiente'} en <b>{fmtTime(mix.startsIn)}</b> · {mix.label}
        {mix.bars ? ` · ${mix.bars} compases` : ''}
        {mix.reasons?.length ? <small> — {mix.reasons[0]}</small> : null}
      </div>
    );
  }
  return (
    <div className={'mix-ind live ' + mix.state} title={mix.reasons?.join(' · ')}>
      <span className="dot pulse" />
      {mix.state === 'armed' ? <>Mezcla programada en {mix.startsIn.toFixed(1)} s · {mix.label}</> : <>MEZCLANDO · {mix.label}{mix.bars ? ` · ${mix.bars} compases` : ''}</>}
      <div className="mix-bar"><div style={{ width: `${Math.round(mix.progress * 100)}%` }} /></div>
    </div>
  );
}

export default function NowPlaying({ s }) {
  if (s.sourceMode === 'radio') {
    const r = s.radio;
    return (
      <div className="now">
        <div className="now-row">
          <div className="label">RADIO</div>
          <div className="title">{r.station ? r.station.name : 'Sin emisora'}</div>
        </div>
        <div className="sub">
          {r.state === 'connecting' && 'Conectando y verificando la emisora…'}
          {r.state === 'reconnecting' && `Reconectando (intento ${r.attempt})…`}
          {r.state === 'playing' && (r.analyzed ? 'En vivo · el DJ baila con el audio de la emisora' : 'En vivo · esta emisora no permite analizar su audio: el DJ baila con un ritmo genérico')}
          {r.state === 'paused' && 'En pausa'}
          {r.state === 'error' && <span className="err">{r.error}</span>}
          {r.state === 'stopped' && 'Elige una emisora en el panel de Radio'}
        </div>
      </div>
    );
  }
  const c = s.current;
  const pct = c && c.duration ? Math.min(100, (c.pos / c.duration) * 100) : 0;
  let idleMsg = 'Carga tus canciones y presiona INICIAR DJ';
  if (s.mode === 'waiting') idleMsg = s.analyzingCount ? 'El DJ está analizando tus canciones… empieza enseguida' : 'Esperando canciones compatibles';
  if (s.mode === 'paused') idleMsg = 'En pausa';
  return (
    <div className="now">
      <div className="now-row">
        <div className="label">AHORA</div>
        <div className="title" data-testid="current-title">{c ? c.title : idleMsg}</div>
        {c && <div className="meta">{c.artist && <span>{c.artist}</span>}<span>{c.bpm?.toFixed(1)} BPM</span>{c.key && <span>{c.key}</span>}</div>}
      </div>
      {c && (
        <div className="progress"><div style={{ width: pct + '%' }} /><span>{fmtTime(c.pos)} / {fmtTime(c.duration)}</span></div>
      )}
      <MixIndicator mix={s.mix} autoMix={s.prefs.autoMix} />
      <div className="now-row next">
        <div className="label">SIGUE</div>
        <div className="title small" data-testid="next-title">{s.next ? s.next.title : s.mix?.to ? s.mix.to : s.mode === 'playing' ? (s.readyCount > 1 ? 'El DJ está eligiendo…' : 'Agrega más canciones para mezclar') : '—'}</div>
        {s.next && <div className="meta"><span>{s.next.bpm?.toFixed(1)} BPM</span>{s.next.key && <span>{s.next.key}</span>}</div>}
      </div>
    </div>
  );
}
