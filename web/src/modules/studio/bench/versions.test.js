import test from 'node:test';
import assert from 'node:assert/strict';
import { chainSlots, versOf, verOf, editSource, parentOf, opOf, ratioLabel, crumbTitle, upscaledDims, isSvg } from './versions.js';
import { fitArea, fitK, placeArt, zoomTarget, tweenZoom, clampPan, oneToOne, smoothstep } from './view.js';

const img = (id, extra = {}) => ({ id, mime: 'image/png', prompt: id, w: 1080, h: 1350, ...extra });

test('版本格：一轮一版；失败 / 在跑的空样排在版本后面、号接着往下；取消的不出格子', () => {
  const turns = [
    { jobId: 'j1', state: 'done', assets: [img('a')] },
    { jobId: 'j2', state: 'error', assets: [], error: '429' },
    { jobId: 'j3', state: 'done', assets: [img('b', { parents: ['a'] })] },
    { jobId: 'j4', state: 'canceled', assets: [] },
    { jobId: 'j5', state: 'running', assets: [] },
  ];
  const s = chainSlots(turns);
  assert.deepEqual(s.map((x) => x.kind + x.n), ['ver1', 'ver2', 'fail3', 'live4']);
  assert.equal(versOf(s).length, 2);
});

test('SVG 分层的 SVG 和 PNG 预览算一版（同一轮或从墙上重开后分成两轮都一样）', () => {
  const svg = img('s', { mime: 'image/svg+xml', jobId: 'jv' }), png = img('p', { jobId: 'jv' });
  for (const turns of [
    [{ state: 'done', assets: [img('a', { jobId: 'j1' })] }, { jobId: 'jv', state: 'done', assets: [svg, png] }],
    [{ state: 'done', assets: [img('a', { jobId: 'j1' })] }, { state: 'done', assets: [png] }, { state: 'done', assets: [svg] }],
  ]) {
    const s = chainSlots(turns);
    const v = versOf(s);
    assert.equal(v.length, 2);
    assert.equal(v[1].asset.id, 's');
    assert.equal(v[1].png.id, 'p');
    assert.equal(verOf(s, 'p'), v[1], '焦点落在 PNG 预览上也认得是那一版');
    assert.equal(editSource(v[1]).id, 'p', '接着改用 PNG 预览');
    assert.equal(editSource(v[0]).id, 'a');
  }
  assert.equal(isSvg({ url: 'data:image/svg+xml;x' }), false, '只看 mime 与扩展名，不猜 data 地址');
  assert.equal(editSource({ asset: img('x', { mime: 'image/svg+xml' }), png: null }), null);
});

test('上一版：血缘里记的那件在链上就用它，否则链上前一版', () => {
  const s = chainSlots([
    { state: 'done', assets: [img('a')] }, { state: 'done', assets: [img('b')] }, { state: 'done', assets: [img('c', { parents: ['a'] })] },
  ]);
  const v = versOf(s);
  assert.equal(parentOf(s, v[2]).asset.id, 'a');
  assert.equal(parentOf(s, v[1]).asset.id, 'a');
  assert.equal(parentOf(s, v[0]), null);
});

test('这一版怎么来的：本页记的工具优先，否则按参数认', () => {
  const v = (asset, turn = {}, n = 2) => ({ asset, turn, n });
  assert.deepEqual(opOf(v(img('a'), { tool: 'reframe', toolArg: '16:9' })), { k: 'reframe', arg: '16:9' });
  assert.deepEqual(opOf(v(img('a', { params: { task: 'upscale', imageSize: '4K' } }))), { k: 'upscale', arg: '4K' });
  assert.equal(opOf(v(img('a', { mime: 'image/svg+xml' }))).k, 'vector');
  assert.equal(opOf(v(img('a', { params: { background: 'transparent' } }))).k, 'cutout');
  assert.equal(opOf(v(img('a')), { inputs: [{ role: 'edit' }, { role: 'mask' }] }).k, 'select');
  assert.equal(opOf(v(img('a'), {}, 1)).k, 'gen');
  assert.equal(opOf(v(img('a'))).k, 'edit');
});

test('比例：记的比例对得上就用，否则按像素约分，约不成写小数', () => {
  assert.equal(ratioLabel(1080, 1350), '4:5');
  assert.equal(ratioLabel(1620, 1350), '6:5');
  assert.equal(ratioLabel(1376, 768, '16:9'), '16:9');
  assert.equal(ratioLabel(1376, 768), '16:9', '离常用比例 1.5% 以内写常用的');
  assert.equal(ratioLabel(1440, 1808), '4:5');
  assert.equal(ratioLabel(1000, 617), '1.62:1', '哪个常用比例都不靠才写小数');
  assert.equal(ratioLabel(0, 10), '');
});

test('作品名取第一版提示词的第一行；放大后的估算尺寸按长边', () => {
  const s = chainSlots([{ state: 'done', assets: [img('a', { prompt: '\n  山柚汽水   海报\n第二行' })] }]);
  assert.equal(crumbTitle(s), '山柚汽水 海报');
  assert.deepEqual(upscaledDims(1080, 1350, '4K'), { w: 3277, h: 4096 });
  assert.equal(upscaledDims(10, 10, 'x'), null);
});

test('缩放：适应居中；朝指针缩放时指针底下那一点不动；终点夹边界、途中不夹', () => {
  const area = fitArea(1000, 800, { t: 100, b: 100, x: 50 });
  assert.deepEqual(area, { W: 900, H: 600, cx: 500, cy: 400 });
  const nat = { w: 1000, h: 1000 };
  assert.equal(fitK(nat, area), 0.6);
  const a = placeArt(nat, area, 1, { x: 0, y: 0 });
  assert.deepEqual(a, { x: 200, y: 100, w: 600, h: 600, k: 0.6 });
  const at = [400, 350];
  const z = zoomTarget(1, { x: 0, y: 0 }, 2, at, nat, area);
  const b = placeArt(nat, area, z.zoom, z.pan);
  // at 点在画面上的相对位置不变
  assert.ok(Math.abs((at[0] - a.x) / a.w - (at[0] - b.x) / b.w) < 1e-9);
  assert.deepEqual(zoomTarget(3, { x: 50, y: 0 }, 0.5, null, nat, area), { zoom: 1, pan: { x: 0, y: 0 } });
  const mid = tweenZoom(1, { x: 0, y: 0 }, 4, { x: 100, y: 0 }, 0.5);
  assert.equal(mid.zoom, 2);
  assert.ok(Math.abs(mid.pan.x - 100 / 3) < 1e-9, '平移按倍数走了几成插');
  assert.deepEqual(clampPan({ x: 9999, y: -9999 }, nat, area, 2), { x: 190, y: -340 });
  assert.equal(oneToOne(nat, area), 1 / 0.6);
  assert.equal(smoothstep(0.5), 0.5);
});
