// 网页 WebGL2 那份着色器（gl.js 用）和安卓原生那份只差收尾的 main：算法是同一份 wgsl.js 转出来的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeShaders, webShaders } from './glslSrc.js';

const body = (s) => s.slice(s.indexOf('float sel('), s.indexOf('void main()'));
test('三段着色器的函数体两边逐字相同', () => {
  const n = nativeShaders(), w = webShaders();
  for (const [a, b] of [['DOWN_FS', 'down'], ['DROP_FS', 'drop'], ['CARD_FS', 'card']]) { assert.ok(body(w[b]).length > 200); assert.equal(body(n[a]), body(w[b])); }
});
