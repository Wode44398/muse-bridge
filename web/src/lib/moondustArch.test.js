// 桥拱在屏幕上的位置：取景必须和壁纸页是同一套数，手指落点换成的天色两头到头、中间单调。
// 跑法（web 目录）：node --test src/lib/moondustArch.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { camFor, archOn, nearArch } from './moondustArch.js';

const SCREENS = [[390, 844], [360, 800], [744, 900], [900, 744], [1280, 800], [1920, 1080], [2560, 1080]];

test('取景和壁纸页 moondust.js 的 camFor 逐档一致', () => {
  const src = readFileSync(new URL('../../public/wallpaper/moondust.js', import.meta.url), 'utf8');
  const body = src.match(/\n {2}function camFor\(aspect\) \{[\s\S]*?\n {2}\}/)?.[0];
  assert.ok(body, '壁纸页里找不到 camFor');
  assert.match(src, /const float RM = 9\.3;/); assert.match(src, /const float HW = 1\.15;/);
  const page = new Function(`
    const lerp = (a, b, t) => a + (b - a) * t, clamp = (x, a, b) => Math.min(b, Math.max(a, x));
    const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
    const sub = (a, b) => a.map((v, i) => v - b[i]), norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
    ${body}
    return camFor;`)();
  for (const [w, h] of SCREENS) {
    const a = page(w / h), b = camFor(w / h);
    for (const k of ['tanX', 'tanY', 'D']) assert.ok(Math.abs(a[k] - b[k]) < 1e-9, `${w}×${h} ${k}`);
    for (const k of ['pos', 'aim']) a[k].forEach((v, i) => assert.ok(Math.abs(v - b[k][i]) < 1e-9, `${w}×${h} ${k}[${i}]`));
  }
});

test('沿拱从左脚走到右脚：天色从 0 到 1 单调，落点都在拱上', () => {
  for (const [w, h] of SCREENS) {
    const arch = archOn(w, h);
    let last = -1;
    for (const [x, y] of arch.pts) {
      const n = nearArch(arch, x, y);
      assert.ok(n.dist < 0.01 && n.sky >= last, `${w}×${h}`);
      last = n.sky;
    }
    assert.equal(nearArch(arch, ...arch.pts[0]).sky, 0);
    assert.equal(last, 1);
    const top = arch.pts[arch.pts.length >> 1];
    assert.ok(Math.abs(nearArch(arch, ...top).sky - 0.5) < 0.02, '拱顶是正中');
    // 整座拱都在屏幕里，手指够得着两头
    for (const [x, y] of arch.pts) assert.ok(x > 0 && x < w && y > 0 && y < h, `${w}×${h} 露在屏幕外`);
  }
});

test('滑到拱脚以下停在那一头', () => {
  const arch = archOn(390, 844), a = arch.pts[0], b = arch.pts.at(-1);
  assert.equal(nearArch(arch, a[0], a[1] + 120).sky, 0);
  assert.equal(nearArch(arch, b[0], b[1] + 120).sky, 1);
});
