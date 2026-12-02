import { analyzeTrack } from './analysis.js';

self.onmessage = (e) => {
  const { id, samples, sampleRate } = e.data;
  try {
    const result = analyzeTrack(samples, sampleRate);
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
