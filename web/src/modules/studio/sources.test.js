import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceItems } from './sources.js';

test('素材按来源换成查看器描述符，续改的源视频与参考视频分开', () => {
  const inputs = [{ role: 'first', upload: '1-a.png' }, { role: 'ref', path: '图/b.png' }, { role: 'video', asset: 'v1' }, { role: 'ref' }];
  const r = sourceItems({ inputs, parents: ['v1'], thread: 'v1' });
  assert.deepEqual(r.map((x) => x.raw), [
    { origin: 'upload', file: '1-a.png', kind: 'image' },
    { origin: 'cloud', rel: '图/b.png', kind: 'image' },
    { origin: 'vertex', id: 'v1', kind: 'video' },
  ]);
  assert.deepEqual(r.map((x) => x.origin), [false, false, true]);
  assert.equal(sourceItems({ inputs, parents: ['v1'] })[2].origin, false);
  assert.deepEqual(sourceItems({}), []);
});
