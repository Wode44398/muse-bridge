import test from 'node:test';
import assert from 'node:assert/strict';
import { normSpeed, cleanSpeeds, effectiveSpeed, speedSlug, splitSpeedSlug } from './speed.mjs';

test('速度档规整：新写法、老写法（priority / default）都认，别的一律当 Standard', () => {
  assert.equal(normSpeed('fast'), 'fast');
  assert.equal(normSpeed('priority'), 'fast');
  assert.equal(normSpeed('ultrafast'), 'ultrafast');
  for (const v of ['standard', 'default', null, undefined, '', 'flex', 'bogus']) assert.equal(normSpeed(v), null);
});

test('型号的 speeds 只认 fast / ultrafast、按固定顺序', () => {
  assert.deepEqual(cleanSpeeds(['ultrafast', 'fast', 'turbo']), ['fast', 'ultrafast']);
  assert.deepEqual(cleanSpeeds(null), []);
});

test('生效的档：有就用，没有往下就近，型号没有速度档 = Standard（null）', () => {
  assert.equal(effectiveSpeed('ultrafast', ['fast', 'ultrafast']), 'ultrafast');
  assert.equal(effectiveSpeed('ultrafast', ['fast']), 'fast');
  assert.equal(effectiveSpeed('priority', ['fast']), 'fast');
  assert.equal(effectiveSpeed('fast', []), null);
  assert.equal(effectiveSpeed('standard', ['fast', 'ultrafast']), null);
  assert.equal(effectiveSpeed('fast', ['ultrafast']), null, '只有 Ultrafast 的型号上想要 Fast：往下没有就是 Standard');
});

test('型号名后缀：拼与拆互逆，Standard 不拼', () => {
  assert.equal(speedSlug('h1/gpt-6.2-astra', 'ultrafast'), 'h1/gpt-6.2-astra@ultrafast');
  assert.equal(speedSlug('h1/gpt-6.2-astra', null), 'h1/gpt-6.2-astra');
  assert.equal(speedSlug('h1/gpt-6.2-astra', 'priority'), 'h1/gpt-6.2-astra@fast');
  assert.deepEqual(splitSpeedSlug('h1/vendor/gpt-x@fast'), { model: 'h1/vendor/gpt-x', tier: 'fast' });
  assert.deepEqual(splitSpeedSlug('h1/gpt-x'), { model: 'h1/gpt-x', tier: null });
  assert.deepEqual(splitSpeedSlug('h1/gpt-x@slow'), { model: 'h1/gpt-x@slow', tier: null });
});
