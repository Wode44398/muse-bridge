// 材质（glass/jelly/materials.js）：账户胶囊长成菜单时，玻璃在清档与托字档之间连续过渡。
import test from 'node:test';
import assert from 'node:assert/strict';
import { materialVec } from './materials.js';
import { nearAt } from './path.js';

const base = { shadow: true, strength: 1, q: 0.5, thin: 0.5 };
for (const light of [true, false]) test(`${light ? '明亮' : '暗色'}：0 就是 Dock 那一档，1 就是菜单那一档，中间每个数都在两头之间`, () => {
  const at = (tone, kind = 'menu') => materialVec({ ...base, light, tone, kind });
  const dock = at('clear', 'block'), menu = at('');
  assert.deepEqual(at(0), dock);
  assert.deepEqual(at(1), menu);
  const mid = at(0.4);
  assert.deepEqual(Object.keys(mid), Object.keys(dock));
  for (const k of Object.keys(mid)) mid[k].forEach((v, i) => {
    const [lo, hi] = [dock[k][i], menu[k][i]].sort((a, b) => a - b);
    assert.ok(Number.isFinite(v) && v >= lo - 1e-9 && v <= hi + 1e-9, `${k}[${i}]`);
  });
});

test('暗色菜单的墨往下化得比协作卡少：字排在下半截', () => {
  const ink = (kind) => materialVec({ ...base, light: false, tone: '', kind }).ink;
  assert.ok(ink('menu')[3] > ink('block')[3] && ink('menu')[2] > ink('block')[2]);
});

for (const light of [true, false]) test(`${light ? '明亮' : '暗色'}：详情卡收到底就是原块那份材质，交还那一帧底色与影子都不跳`, () => {
  const at = (kind, grow, near) => materialVec({ ...base, light, tone: '', kind, grow, near });
  assert.deepEqual(at('detail', 0, nearAt(0)), at('block'));
  assert.deepEqual(at('detail', 1), at('detail'));
  // 收回最后几帧进度每帧只差千分之几：材质也只许差一点点
  const a = at('detail', 0.002, nearAt(0.002)), b = at('block');
  for (const k of Object.keys(a)) a[k].forEach((v, i) => assert.ok(Math.abs(v - b[k][i]) < 0.01, `${k}[${i}]`));
});

test('影子只在贴着原块的那一小段补满', () => {
  assert.equal(nearAt(0), 1);
  assert.equal(nearAt(0.04), 0);
  assert.equal(nearAt(1), 0);
});
