// 速度档（12-12）：服务端口径（规整、往下就近、型号名拼后缀、代理路径段）与会话偏好里的 speed（老的 fast: true 兼容）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { normSpeed, effectiveSpeed, speedModelId, speedSeg, speedOfSeg } from './speed-tier.mjs';
import { recordChatPrefs, chatPrefsFor, lastChatPrefs, wirePrefs } from './chat-prefs.mjs';
import { _bodyFor } from './session-family/launch.mjs';

test('normSpeed：三档原样；没给 speed 时老的 fast: true 当作 fast；乱值回 standard', () => {
  assert.equal(normSpeed('ultrafast'), 'ultrafast');
  assert.equal(normSpeed('fast'), 'fast');
  assert.equal(normSpeed('standard', true), 'standard', '显式给了 standard 就不看老的 fast');
  assert.equal(normSpeed(undefined, true), 'fast');
  assert.equal(normSpeed('ludicrous', false), 'standard');
  assert.equal(normSpeed(undefined, 'yes'), 'standard', 'fast 只认 true');
});

test('effectiveSpeed：型号没有想要的档就往下就近；没有速度档一律 standard', () => {
  assert.equal(effectiveSpeed('ultrafast', ['fast', 'ultrafast']), 'ultrafast');
  assert.equal(effectiveSpeed('ultrafast', ['fast']), 'fast');
  assert.equal(effectiveSpeed('fast', ['fast']), 'fast');
  assert.equal(effectiveSpeed('fast', []), 'standard');
  assert.equal(effectiveSpeed('ultrafast', undefined), 'standard');
  assert.equal(effectiveSpeed('standard', ['fast', 'ultrafast']), 'standard');
});

test('speedModelId 与代理路径段', () => {
  assert.equal(speedModelId('gpt-6.2-astra', 'ultrafast'), 'gpt-6.2-astra@ultrafast');
  assert.equal(speedModelId('gpt-6.2-astra', 'fast'), 'gpt-6.2-astra@fast');
  assert.equal(speedModelId('gpt-6.2-astra', 'standard'), 'gpt-6.2-astra');
  assert.deepEqual(['standard', 'fast', 'ultrafast'].map(speedSeg), ['', '.f', '.u']);
  assert.deepEqual(['', '.f', '.u', undefined].map(speedOfSeg), ['standard', 'fast', 'ultrafast', 'standard']);
});

test('会话偏好：显式带了想要的档才记 speed（不是 Standard），fast 跟着它；老请求只带 fast 的形状不变；重放请求体带上 Ultrafast', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'speed-prefs-'));
  try {
    const ctx = { dataDir: dir };
    recordChatPrefs(ctx, 's-u', { model: 'custom:p-0123456789:gpt-6.2-astra', effort: null, fast: true, speed: 'ultrafast' });
    assert.equal(chatPrefsFor(ctx, 's-u').speed, 'ultrafast');
    assert.equal(chatPrefsFor(ctx, 's-u').fast, true);
    assert.equal(lastChatPrefs(ctx).speed, 'ultrafast', '新对话默认也记住想要的档');
    assert.equal(wirePrefs(chatPrefsFor(ctx, 's-u')).speed, 'ultrafast');
    const body = _bodyFor(ctx, 's-u', null);
    assert.equal(body.speed, 'ultrafast');
    assert.equal(body.fast, true);

    // 老请求只带 fast: true：条目形状和以前一样（不加 speed），读的人按 fast 推出 'fast'
    recordChatPrefs(ctx, 's-old', { model: 'claude-opus-5-5', fast: true });
    assert.equal(chatPrefsFor(ctx, 's-old').fast, true);
    assert.equal('speed' in chatPrefsFor(ctx, 's-old'), false);
    assert.deepEqual(wirePrefs({ model: 'm', fast: true, at: 1 }), { model: 'm', effort: null, fast: true, at: 1 });
    assert.deepEqual(wirePrefs({ model: 'm', speed: 'fast', at: 1 }), { model: 'm', effort: null, fast: true, speed: 'fast', at: 1 });

    recordChatPrefs(ctx, 's-std', { model: 'claude-opus-5-5', fast: false });
    assert.equal('speed' in chatPrefsFor(ctx, 's-std'), false, 'Standard 不带 speed，老条目形状不变');
    assert.equal(chatPrefsFor(ctx, 's-std').fast, false);
    assert.deepEqual(wirePrefs({ model: 'm', at: 1 }), { model: 'm', effort: null, fast: false, at: 1 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
