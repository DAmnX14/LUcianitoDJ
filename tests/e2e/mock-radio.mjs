// Servidor de pruebas que imita la API de Radio Browser y emite streams MP3 reales.
// Se usa porque la red del entorno de pruebas no permite acceder al directorio real.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

export function startMockRadio(port) {
  const mp3 = fs.readFileSync(path.resolve('tests/fixtures/radio-stream.mp3'));
  const base = `http://localhost:${port}`;
  const stations = [
    { stationuuid: 'ok-cors', name: 'Radio Prueba Electro (CORS)', url_resolved: `${base}/stream/cors`, codec: 'MP3', bitrate: 128, lastcheckok: 1, countrycode: 'AR', tags: 'electronic,house', votes: 50 },
    { stationuuid: 'ok-nocors', name: 'Radio Prueba Sin CORS', url_resolved: `${base}/stream/nocors`, codec: 'MP3', bitrate: 128, lastcheckok: 1, countrycode: 'MX', tags: 'electronic', votes: 40 },
    { stationuuid: 'dead', name: 'Radio Caída', url_resolved: `${base}/stream/dead`, codec: 'MP3', bitrate: 128, lastcheckok: 1, countrycode: 'CO', tags: 'electronic', votes: 30 },
    { stationuuid: 'broken-check', name: 'Emisora con chequeo fallido', url_resolved: `${base}/stream/cors`, codec: 'MP3', lastcheckok: 0, tags: 'electronic', votes: 99 },
    { stationuuid: 'hls', name: 'Emisora HLS', url_resolved: `${base}/x.m3u8`, codec: 'AAC', lastcheckok: 1, hls: 1, tags: 'electronic', votes: 10 },
  ];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, base);
    if (u.pathname === '/json/stations/search') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      const name = u.searchParams.get('name');
      return res.end(JSON.stringify(name ? stations.filter((s) => s.name.toLowerCase().includes(name.toLowerCase())) : stations));
    }
    if (u.pathname === '/yt/iframe_api.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*' });
      return res.end(fs.readFileSync(path.resolve('tests/e2e/mock-youtube.js')));
    }
    if (u.pathname.startsWith('/json/url/')) { res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }); return res.end('{}'); }
    if (u.pathname === '/stream/cors' || u.pathname === '/stream/nocors') {
      const h = { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-cache' };
      if (u.pathname.endsWith('/cors')) h['Access-Control-Allow-Origin'] = '*';
      res.writeHead(200, h);
      // stream "infinito": repite el MP3 a ~velocidad real
      let off = 0, closed = false;
      req.on('close', () => { closed = true; });
      const bytesPerSec = 128000 / 8;
      res.write(mp3.subarray(0, bytesPerSec * 3)); off = bytesPerSec * 3;
      const iv = setInterval(() => {
        if (closed) return clearInterval(iv);
        const end = off + bytesPerSec / 4;
        if (end > mp3.length) { res.write(mp3.subarray(off)); off = 0; } else { res.write(mp3.subarray(off, end)); off = end; }
      }, 250);
      return;
    }
    res.writeHead(404); res.end();
  });
  return new Promise((r) => server.listen(port, () => r(server)));
}
