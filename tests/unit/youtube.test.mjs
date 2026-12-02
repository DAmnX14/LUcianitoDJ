import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYouTubeUrl } from '../../src/youtube/YouTubeDJ.js';

const V = 'dQw4w9WgXcQ', L = 'PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG';
test('links de YouTube: videos, playlists y variantes', () => {
  assert.deepEqual(parseYouTubeUrl(`https://www.youtube.com/watch?v=${V}`), { videoId: V });
  assert.deepEqual(parseYouTubeUrl(`https://youtu.be/${V}?si=abc`), { videoId: V });
  assert.deepEqual(parseYouTubeUrl(`youtube.com/watch?v=${V}&t=42s`), { videoId: V });
  assert.deepEqual(parseYouTubeUrl(`https://m.youtube.com/watch?v=${V}`), { videoId: V });
  assert.deepEqual(parseYouTubeUrl(`https://www.youtube.com/shorts/${V}`), { videoId: V });
  assert.deepEqual(parseYouTubeUrl(`https://music.youtube.com/watch?v=${V}&list=${L}`), { videoId: V, listId: L });
  assert.deepEqual(parseYouTubeUrl(`https://www.youtube.com/playlist?list=${L}`), { listId: L });
  assert.deepEqual(parseYouTubeUrl(V), { videoId: V });
  // mix automático (RD...): se reproduce solo el video
  assert.deepEqual(parseYouTubeUrl(`https://www.youtube.com/watch?v=${V}&list=RD${V}`), { videoId: V });
  assert.equal(parseYouTubeUrl('https://vimeo.com/12345'), null);
  assert.equal(parseYouTubeUrl('hola'), null);
  assert.equal(parseYouTubeUrl(''), null);
});
