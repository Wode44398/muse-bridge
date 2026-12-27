// 原生那份着色器有没有落后于 wgsl.js（落后了就跑 node web/src/components/collab/glass/jelly/glsl.mjs）；
// 发给原生的数据布局也由同一份字段表定，两边对得上。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { java, toGlsl, JAVA } from './glsl.mjs';

test('JellyShaders.java 和 wgsl.js 是同一份', { skip: !existsSync(JAVA) && '没有安卓工程（公开树）' }, () => {
  assert.equal(readFileSync(JAVA, 'utf8').replace(/\r\n/g, '\n'), java());
});
test('转写：类型、取样、字段下标；不认识的写法要报错', () => {
  assert.equal(toGlsl('fn a(p: vec2f, k: f32) -> vec3f {\n  let q: vec2f = p * u.size.xy;\n  return textureSampleLevel(bg, samp, q, k).rgb;\n}', ['map', 'size']),
    'vec3 a(vec2 p, float k) {\n  vec2 q = p * u[1].xy;\n  return textureLod(bg, q, k).rgb;\n}');
  assert.throws(() => toGlsl('fn a(p: vec2f) -> f32 { let q = p.x; return q; }', []), /转写不了/);
  assert.throws(() => toGlsl('fn a(p: vec2f) -> f32 { return u.nope.x; }', []), /没有这一项/);
});
