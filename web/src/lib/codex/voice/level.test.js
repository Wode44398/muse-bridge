import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barCount, peaksOf, fmtTime, voiceFileName, voiceMsOfName, fallbackPeaks, levelOf } from './level.js';

test('柱子数跟着时长走，两头封住', () => {
  assert.equal(barCount(0), 16);
  assert.equal(barCount(3000), 23);
  assert.equal(barCount(20000), 56);
  assert.equal(barCount(300000), 56);
});

test('音量收成柱子：每段取平均，把最轻到最响拉开；整段很轻时不放大', () => {
  const said = new Array(60).fill(0).map((_, i) => (i >= 20 && i < 30 ? 0.55 : 0.9));
  const p = peaksOf(said, 3000);
  assert.equal(p.length, 23);
  assert.equal(Math.max(...p), 1);
  assert.equal(Math.min(...p), 0.14);          // 停顿的那一段落到底
  assert.ok(p.every((v) => v >= 0.14 && v <= 1));
  assert.deepEqual(peaksOf([], 1000), new Array(barCount(1000)).fill(0));
  assert.ok(Math.max(...peaksOf(new Array(40).fill(0.05), 2000)) <= 0.2);
  // 几乎一样响的一段：不会因为一点点差别就画成大起大落
  const flat = peaksOf(new Array(60).fill(0).map((_, i) => 0.8 + (i % 2) * 0.01), 3000);
  assert.ok(Math.min(...flat) > 0.8);
});

test('时长写法', () => {
  assert.equal(fmtTime(0), '0:00');
  assert.equal(fmtTime(7400), '0:07');
  assert.equal(fmtTime(83000), '1:23');
});

test('文件名带时长，路径里也认得出', () => {
  assert.equal(voiceFileName(3204.4), 'codex-voice-3204ms.wav');
  assert.equal(voiceMsOfName('codex-voice-3204ms.wav'), 3204);
  assert.equal(voiceMsOfName('C:/u/uploads/1795684487422-codex-voice-900ms.wav'), 900);
  assert.equal(voiceMsOfName('/u/codex-voice-900ms.wav'), 900);
  assert.equal(voiceMsOfName('codex-voice-900ms.wav.txt'), null);
  assert.equal(voiceMsOfName('agy-voice-900ms.wav'), null);
});

test('兜底柱子：同一条每次一样，值在 0..1', () => {
  const a = fallbackPeaks('p/codex-voice-4000ms.wav', 4000), b = fallbackPeaks('p/codex-voice-4000ms.wav', 4000);
  assert.deepEqual(a, b);
  assert.equal(a.length, barCount(4000));
  assert.ok(a.every((v) => v >= 0 && v <= 1));
  assert.notDeepEqual(a, fallbackPeaks('q/codex-voice-4000ms.wav', 4000));
});

test('音量映射按分贝走：轻声看得见、正常说话不顶满', () => {
  assert.equal(levelOf(0), 0);
  assert.equal(levelOf(0.001), 0);
  assert.ok(levelOf(0.01) > 0.1 && levelOf(0.01) < 0.2);
  assert.ok(levelOf(0.1) > 0.55 && levelOf(0.1) < 0.7);
  assert.equal(levelOf(1), 1);
  assert.ok(levelOf(0.2) > levelOf(0.1));
});
