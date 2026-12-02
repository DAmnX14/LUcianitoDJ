import { execFileSync } from 'node:child_process';
// Decodifica cualquier archivo de audio a mono float32 22050 Hz usando ffmpeg (solo pruebas)
export function decodeMono(file, sr = 22050) {
  const buf = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', file, '-ac', '1', '-ar', String(sr), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}
