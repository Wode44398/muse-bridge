import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PET, PET_FACES, petRuns, petCycle, seq, ring, framePos, closedFrame } from './frames.js';

test('官方帧表与整段', () => {
  const w = seq('waving', 3);
  assert.equal(w.length, PET.waving.n * 3);
  assert.equal(w.at(-1).d, PET.waving.b);
  assert.equal(seq('running', 1, 2)[0].d, PET.running.a * 2);
  assert.deepEqual(ring(0), { r: 9, c: 0 });       // 朝上
  assert.deepEqual(ring(8), { r: 10, c: 0 });      // 朝下
  assert.deepEqual(ring(12), { r: 10, c: 4 });     // 朝左
  assert.equal(framePos({ r: 10, c: 7 }), '100% 100%');
  assert.deepEqual(closedFrame('codex'), { r: 0, c: 1 });
  assert.deepEqual(closedFrame('bsod'), { r: 0, c: 2 });
});

test('按脸编排：哪几格是眨眼、表情、身体动作', () => {
  assert.deepEqual(petRuns('nbeenb'), { b: [[1], [5]], e: [[2, 3]], m: [] });
  assert.deepEqual(petRuns('meembm'), { b: [[4]], e: [[1, 2]], m: [3, 5] });
});

test('常驻三段不再一格一换：中性停够，表情每格至少 0.4 秒，眨眼一闪就回', () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (const pet of [...Object.keys(PET_FACES), 'unknown']) {
    for (const row of ['idle', 'running', 'waiting']) {
      const code = (PET_FACES[pet] || { idle: 'neeeee', running: 'neeeee', waiting: 'neeeee' })[row];
      for (let k = 0; k < 60; k++) {
        const frames = petCycle(pet, row, rand);
        let hold = 0, i = 0;
        while (i < frames.length && (frames[i].c === 0 || code[frames[i].c] === 'm')) hold += frames[i++].d;
        assert.ok(hold >= 1400, `${pet}/${row} 中性只停了 ${hold}ms`);
        for (; i < frames.length; i++) {
          const f = frames[i];
          assert.equal(f.r, PET[row].row);
          const kind = f.c === 0 ? 'n' : code[f.c];
          if (kind === 'b') assert.ok(f.d <= 130, `${pet}/${row} 眨眼 ${f.d}ms`);
          else if (kind === 'e') assert.ok(f.d >= 420, `${pet}/${row} 表情只停 ${f.d}ms`);
          else assert.ok(kind === 'n' && f.d >= 150, `${pet}/${row} 第 ${f.c} 格不该出现在这一拍`);
        }
      }
    }
  }
});
