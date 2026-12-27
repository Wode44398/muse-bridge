// 把 wgsl.js 里的着色器逐句转写成 GLSL ES 3.00，写进安卓工程的 JellyShaders.java（原生壁纸下玻璃由原生画，用的是同一份算法）。
//   node web/src/components/collab/glass/jelly/glsl.mjs        重新生成
// 改了 wgsl.js 就跑一次；glsl.test.js 会查有没有落后。这个文件不进网页的包（没有页面引用它）。
// i18n-ignore-file（开发脚本）
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOWN_BODY, DROP_BODY, CARD_BODY, SAMPLE, DOWN_FIELDS, DROP_FIELDS, FIELDS, ITEM, MATERIAL } from './wgsl.js';

export const JAVA = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../../android/app/src/main/java/com/claudebridge/app/nh/JellyShaders.java');
const T = { f32: 'float', vec2f: 'vec2', vec3f: 'vec3', vec4f: 'vec4' };

/** 一段 WGSL 函数体 → GLSL。只认 wgsl.js 开头写明的那个子集，碰到别的写法当场报错，不悄悄漏过去 */
export function toGlsl(src, fields) {
  let s = src.replace(/\/\/[^\n]*/g, '');
  s = s.replace(/\bfn (\w+)\(([^)]*)\) -> (\w+) \{/g, (_, name, args, ret) => `${T[ret]} ${name}(${args.split(',').map((a) => { const [n, t] = a.split(':').map((x) => x.trim()); return `${T[t]} ${n}`; }).join(', ')}) {`);
  s = s.replace(/\b(?:let|var) (\w+): (\w+) = /g, (_, n, t) => `${T[t]} ${n} = `);
  s = s.replace(/\btextureSampleLevel\(bg, samp, /g, 'textureLod(bg, ').replace(/\btextureDimensions\(bg, 0\)/g, 'textureSize(bg, 0)');
  s = s.replace(/\bvec([234])f\(/g, 'vec$1(').replace(/\bselect\(/g, 'sel(');
  s = s.replace(/\bu\.(\w+)/g, (m, k) => { const i = fields.indexOf(k); if (i < 0) throw new Error('没有这一项：' + k); return `u[${i}]`; });
  const bad = /\b(let|var|fn|f32|i32|u32|vec\df|samp|textureSample\w*|@\w+)\b/.exec(s);
  if (bad) throw new Error('转写不了：' + bad[0] + ' …' + s.slice(Math.max(0, bad.index - 40), bad.index + 60));
  return s.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).join('\n');
}
const frag = (fields, body, main) => `#version 300 es
precision highp float;
uniform highp sampler2D bg;
uniform vec4 u[${fields.length}];
${main.uniforms || ''}layout(location = 0) out vec4 fragOut;
float sel(float a, float b, bool c) { return c ? b : a; }
${toGlsl(body, fields)}
void main() { ${main.code} }`;
// 帧缓冲的原点在左下，算法按左上算：px 先翻过来。第 0 级金字塔的来源（屏幕图）也是左下原点，其余各级第 0 行都是顶边
export const SHADERS = {
  DOWN_FS: frag(DOWN_FIELDS, DOWN_BODY, { code: 'fragOut = down(gl_FragCoord.xy);' }),
  DROP_FS: frag(DROP_FIELDS, SAMPLE + DROP_BODY, { code: 'fragOut = drop(vec2(gl_FragCoord.x, u[0].y - gl_FragCoord.y));' }),
  CARD_FS: frag(FIELDS, SAMPLE + CARD_BODY, { uniforms: 'uniform vec3 uOrg;\n', code: 'fragOut = card(vec2(gl_FragCoord.x - uOrg.x, uOrg.z - gl_FragCoord.y - uOrg.y) / vec2(u[1].zw));' }),
};
export function java() {
  const text = (s) => s.split('\n').map((l) => '            ' + l.replace(/\\/g, '\\\\')).join('\n');
  const idx = (a) => a.map((k) => `${k.toUpperCase()} = ${FIELDS.indexOf(k)}`).join(', ');
  return `package com.claudebridge.app.nh;

/** 果冻玻璃的着色器。由 web/src/components/collab/glass/jelly/glsl.mjs 从网页那份（wgsl.js）转写，别手改：改 wgsl.js 再重新生成 */
final class JellyShaders {
    private JellyShaders() {}
    static final int FIELDS = ${FIELDS.length}, ITEM = ${ITEM.length}, MATERIAL = ${MATERIAL.length};
    static final int ${idx(ITEM)};
${Object.entries(SHADERS).map(([k, v]) => `    static final String ${k} = """\n${text(v)}\n            """;`).join('\n')}
}
`;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = java();
  let old = ''; try { old = readFileSync(JAVA, 'utf8').replace(/\r\n/g, '\n'); } catch {}
  if (old !== out) writeFileSync(JAVA, out);
  console.log(old === out ? '没有变化' : '已写入 ' + JAVA);
}
