import { useEffect, useState } from 'react';
import { GENRES, searchStations } from '../audio/radio.js';
import { engine } from '../engine.js';

export default function RadioPanel({ s }) {
  const [genre, setGenre] = useState(() => localStorage.getItem('dj.radioGenre') || 'electronica');
  const [query, setQuery] = useState('');
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [failed, setFailed] = useState({});
  const [verified, setVerified] = useState({});

  async function load(g = genre, q = '') {
    setLoading(true);
    setError('');
    try {
      const res = await searchStations({ genreId: g, query: q });
      setList(res);
      if (!res.length) setError('No se encontraron emisoras disponibles para esta búsqueda.');
    } catch (e) {
      setList([]);
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(genre); localStorage.setItem('dj.radioGenre', genre); }, [genre]); // eslint-disable-line

  async function play(st) {
    try {
      await engine.playRadio(st);
      setVerified((v) => ({ ...v, [st.id]: true }));
    } catch {
      setFailed((f) => ({ ...f, [st.id]: true }));
    }
  }

  const playingId = s.sourceMode === 'radio' ? s.radio.station?.id : null;
  return (
    <div className="radio">
      <div className="genres">
        {GENRES.map((g) => (
          <button key={g.id} className={'chip' + (g.id === genre && !query ? ' on' : '')} onClick={() => { setQuery(''); setGenre(g.id); }}>{g.label}</button>
        ))}
      </div>
      <form className="radio-search" onSubmit={(e) => { e.preventDefault(); load(genre, query); }}>
        <input placeholder="Buscar emisora por nombre…" value={query} onChange={(e) => setQuery(e.target.value)} data-testid="radio-search" />
        <button className="btn">Buscar</button>
      </form>
      {loading && <div className="radio-msg">Buscando emisoras verificadas…</div>}
      {error && !loading && <div className="radio-msg err" data-testid="radio-error">{error} <button className="link" onClick={() => load(genre, query)}>Reintentar</button></div>}
      <ul className="stations" data-testid="stations">
        {list.map((st) => (
          <li key={st.id} className={(playingId === st.id ? 'on ' : '') + (failed[st.id] ? 'failed' : '')}>
            <button onClick={() => play(st)} disabled={failed[st.id]} data-testid="station">
              <div className="st-logo">{st.favicon ? <img src={st.favicon} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : '📻'}</div>
              <div className="st-main">
                <div className="st-name">{st.name}</div>
                <div className="st-meta">{[st.country, st.codec, st.bitrate ? st.bitrate + ' kbps' : '', st.tags].filter(Boolean).join(' · ')}</div>
              </div>
              <div className="st-state">
                {playingId === st.id ? (s.radio.state === 'playing' ? '▶ En vivo' : s.radio.state === 'error' ? '⚠' : '…') : failed[st.id] ? 'No disponible' : verified[st.id] ? '✓' : ''}
              </div>
            </button>
          </li>
        ))}
      </ul>
      <p className="radio-note">Emisoras del directorio público y abierto Radio Browser. Solo se listan las que pasaron su último chequeo, y cada una se verifica al reproducirla. La mezcla automática se aplica a tus canciones; la radio suena en vivo tal cual la transmite la emisora.</p>
    </div>
  );
}
