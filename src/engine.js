import { MixEngine } from './audio/MixEngine.js';

export const engine = new MixEngine();

// Parámetros de prueba (solo para pruebas automáticas): ?testLen=20 limita los segundos por pista
const qs = new URLSearchParams(location.search);
if (qs.get('testLen')) engine.testTrackSeconds = Number(qs.get('testLen'));
if (qs.has('debug') || qs.get('testLen')) window.__dj = engine;
