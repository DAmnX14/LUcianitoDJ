// Lectura de metadatos: etiquetas ID3v2 (MP3) y respaldo a partir del nombre de archivo.

function decodeText(bytes) {
  if (!bytes.length) return '';
  const enc = bytes[0];
  const body = bytes.subarray(1);
  let txt;
  try {
    if (enc === 0) txt = new TextDecoder('latin1').decode(body);
    else if (enc === 1) txt = new TextDecoder('utf-16').decode(body);
    else if (enc === 2) txt = new TextDecoder('utf-16be').decode(body);
    else txt = new TextDecoder('utf-8').decode(body);
  } catch {
    txt = '';
  }
  return txt.replace(/\u0000+$/g, '').split('\u0000')[0].trim();
}

const syncsafe = (b, o) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);

export function readID3(arrayBuffer) {
  const b = new Uint8Array(arrayBuffer, 0, Math.min(arrayBuffer.byteLength, 512 * 1024));
  if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return {};
  const ver = b[3];
  const flags = b[5];
  const size = syncsafe(b, 6);
  let p = 10;
  if (flags & 0x40 && ver >= 3) p += ver === 4 ? syncsafe(b, p) : ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) + 4;
  const end = Math.min(b.length, 10 + size);
  const out = {};
  const map = { TIT2: 'title', TPE1: 'artist', TT2: 'title', TP1: 'artist', TALB: 'album', TAL: 'album' };
  while (p < end - 10) {
    let id, fsize, hdr;
    if (ver === 2) {
      id = String.fromCharCode(b[p], b[p + 1], b[p + 2]);
      fsize = (b[p + 3] << 16) | (b[p + 4] << 8) | b[p + 5];
      hdr = 6;
    } else {
      id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
      fsize = ver === 4 ? syncsafe(b, p + 4) : ((b[p + 4] << 24) | (b[p + 5] << 16) | (b[p + 6] << 8) | b[p + 7]) >>> 0;
      hdr = 10;
    }
    if (!/^[A-Z0-9]{3,4}$/.test(id) || fsize <= 0 || p + hdr + fsize > end) break;
    if (map[id]) out[map[id]] = decodeText(b.subarray(p + hdr, p + hdr + fsize));
    p += hdr + fsize;
  }
  return out;
}

export function parseFileName(name) {
  const base = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  const noNum = base.replace(/^\d{1,3}[\s.\-]+/, '');
  const parts = noNum.split(/\s+-\s+/);
  if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  return { artist: '', title: noNum || base };
}

const AUDIO_EXT = /\.(mp3|wav|wave|ogg|oga|opus|m4a|aac|flac|webm|mp4|weba)$/i;
export function isAudioFile(file) {
  return (file.type && file.type.startsWith('audio/')) || AUDIO_EXT.test(file.name);
}
