import { test } from 'node:test';
import assert from 'node:assert/strict';
import { voiceFieldsOf, voicePaths, hearsAudio, voiceRefused } from './voice.mjs';
import { _setCatalogForTest, _resetCatalogForTest } from '../../models/catalog.mjs';

test('语音字段：只认 kind:voice 的 wav；时长与波形夹好', () => {
  assert.deepEqual(voiceFieldsOf({ kind: 'voice', path: 'C:/u/codex-voice-1200ms.wav', ms: 1234.6, peaks: [0.5, 2, -1, 'x', 0.33349] }),
    { voice: true, ms: 1235, peaks: [0.5, 1, 0, 0, 0.333] });
  assert.deepEqual(voiceFieldsOf({ kind: 'audio', path: 'a.wav', ms: 9 }), {});
  assert.deepEqual(voiceFieldsOf({ kind: 'voice', path: 'a.exe', ms: 9 }), {});
  assert.equal(voiceFieldsOf({ kind: 'voice', path: 'a.wav', peaks: new Array(200).fill(0.1) }).peaks.length, 64);
  assert.equal(voiceFieldsOf({ kind: 'voice', path: 'a.wav', ms: 1e12 }).ms, 3_600_000);
});

test('语音路径：只挑 kind:voice 的附件', () => {
  assert.deepEqual(voicePaths([{ kind: 'image', path: 'a.png' }, { kind: 'voice', path: 'v.wav' }, null]), ['v.wav']);
  assert.deepEqual(voicePaths(null), []);
});

test('收不收音频：账号与模型中心各自按目录判断，未知时不收', () => {
  assert.equal(hearsAudio('hub', 'h1/astra', { viaHub: true, spec: { inputModalities: ['text', 'audio'] } }), true);
  assert.equal(hearsAudio('hub', 'h1/sol', { viaHub: true, spec: { inputModalities: ['text', 'image'] } }), false);
  _resetCatalogForTest();
  _setCatalogForTest('acc', [
    { id: 'gpt-6.3-astra', model: 'gpt-6.3-astra', inputModalities: ['text', 'image', 'audio'] },
    { id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', inputModalities: ['text', 'image'] },
  ]);
  assert.equal(hearsAudio('acc', 'gpt-6.3-astra'), true);
  assert.equal(hearsAudio('acc', 'gpt-6.2-sol'), false);
  assert.equal(hearsAudio('acc', 'no-such'), false);
  assert.equal(hearsAudio('other', 'gpt-6.3-astra'), false);
  assert.equal(hearsAudio('acc', 'gpt-6.3-astra', { viaHub: true }), false);
  _resetCatalogForTest();
});

test('拒掉时的结果同失败的一轮', () => {
  const r = voiceRefused('t1');
  assert.equal(r.status, 'failed');
  assert.equal(r.isError, true);
  assert.equal(r.threadId, 't1');
  assert.match(r.errorMsg, /语音/);
});
