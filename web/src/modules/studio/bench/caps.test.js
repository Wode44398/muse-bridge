import test from 'node:test';
import assert from 'node:assert/strict';
import { benchCaps, whoCan, benchTools, upscaleTiers, aspectSpec, TOOLS } from './caps.js';

// 照 modules/studio/server/cards/google.mjs 的 NB3 卡（目录下发的形状）
const NB3 = {
  key: 'vertex/gemini-nano-banana-3', id: 'gemini-nano-banana-3',
  inputs: { text: true, images: { max: 14, roles: ['edit', 'ref'] }, multiTurn: true, mask: true },
  params: [
    { key: 'task', type: 'enum', options: [{ value: '', label: '出图' }, { value: 'upscale', label: '放大', only: { $edit: true } }, { value: 'svg', label: 'SVG 分层' }] },
    { key: 'aspectRatio', type: 'enum', default: 'auto', when: { task: ['', 'svg'] }, options: [{ value: 'auto' }, { value: '1:1' }, { value: '16:9' }, { value: '4:5' }] },
    { key: 'imageSize', type: 'enum', default: '', options: [
      { value: '', label: '默认' },
      { value: '1K', only: { task: ['', 'svg'] } },
      { value: '2K' },
      { value: '4K', only: { task: ['', 'upscale'] } },
      { value: '8K', only: { task: ['', 'upscale'] } },
    ] },
    { key: 'background', type: 'enum', when: { task: '' }, options: [{ value: '' }, { value: 'transparent', only: { outputMimeType: ['', 'image/png'] } }, { value: 'opaque' }] },
  ],
};
const FLASH = { key: 'vertex/flash', id: 'flash', inputs: { images: { max: 3, roles: ['edit', 'ref'] } }, params: [{ key: 'aspectRatio', type: 'enum', options: [{ value: 'auto' }, { value: '1:1' }] }] };
const IMAGEN = { key: 'vertex/imagen', id: 'imagen', inputs: { text: true }, params: [{ key: 'aspectRatio', type: 'enum', options: [{ value: '1:1' }] }] };
const GPT = { key: 'or/gpt', id: 'gpt', inputs: { images: { roles: ['edit'] } }, params: [{ key: 'background', type: 'enum', options: [{ value: 'auto' }, { value: 'transparent' }] }] };
const FREE = { key: 'or/free', id: 'free', inputs: { images: { roles: ['edit'] } }, params: [{ key: 'size', type: 'size', custom: { width: { min: 256, max: 2048, multipleOf: 16 }, height: { min: 256, max: 2048, multipleOf: 16 } }, options: [{ value: 'auto' }] }] };

test('NB3 五样全亮；放大档位只要放大时成立的', () => {
  const c = benchCaps(NB3);
  assert.equal(c.select, true);
  assert.equal(c.cutout, true);
  assert.equal(c.vector, true);
  assert.deepEqual(c.reframe.ratios, ['1:1', '16:9', '4:5']);
  assert.equal(c.reframe.key, 'aspectRatio');
  assert.deepEqual(c.upscale.tiers, ['2K', '4K', '8K']);
  assert.deepEqual(upscaleTiers(NB3), ['2K', '4K', '8K']);
});

test('不收 edit 的模型什么工具都没有；只收 edit + 比例的只有画幅', () => {
  assert.deepEqual(benchCaps(IMAGEN), { select: false, cutout: false, vector: false, reframe: null, upscale: null });
  const f = benchCaps(FLASH);
  assert.equal(f.select, false); assert.equal(f.cutout, false); assert.equal(f.upscale, null);
  assert.deepEqual(f.reframe.ratios, ['1:1']);
  assert.equal(benchCaps(null).select, false);
});

test('抠图看 background 有没有 transparent；比例也认 type:size 的比例格', () => {
  assert.equal(benchCaps(GPT).cutout, true);
  assert.equal(benchCaps(GPT).reframe, null);
  const a = aspectSpec(FREE);
  assert.equal(a.type, 'size');
  assert.ok(a.ratios.includes('16:9'));
});

test('whoCan 保持目录顺序；benchTools 只列至少一个模型做得了的', () => {
  const all = [IMAGEN, GPT, FLASH, NB3];
  assert.deepEqual(whoCan(all, 'cutout').map((m) => m.id), ['gpt', 'gemini-nano-banana-3']);
  assert.deepEqual(whoCan(all, 'select').map((m) => m.id), ['gemini-nano-banana-3']);
  assert.deepEqual(benchTools(all), TOOLS);
  assert.deepEqual(benchTools([IMAGEN, FLASH]), ['reframe']);
  assert.deepEqual(benchTools([IMAGEN]), []);
});
