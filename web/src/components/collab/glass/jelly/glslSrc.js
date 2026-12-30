// i18n-ignore-file（着色器源码，没有界面文字）
// 把 wgsl.js 里的着色器逐句转写成 GLSL ES 3.00。两处用：安卓原生（glsl.mjs 写进 JellyShaders.java）、
// 网页的 WebGL2 渲染器（gl.js，在浏览器里现转）。算法只有 wgsl.js 一份，这里只换写法。
import { DOWN_BODY, DROP_BODY, CARD_BODY, SAMPLE, DOWN_FIELDS, DROP_FIELDS, FIELDS } from './wgsl.js';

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

// 帧缓冲的原点在左下，算法按左上算：px 先翻过来。金字塔各级的第 0 行都是顶边
const down = (code) => frag(DOWN_FIELDS, DOWN_BODY, { code });
const drop = (code) => frag(DROP_FIELDS, SAMPLE + DROP_BODY, { code });
const card = (uniforms, code) => frag(FIELDS, SAMPLE + CARD_BODY, { uniforms, code });
/** 安卓原生：各块直接画进整屏图层，所以带着自己的左上角（uOrg）与缩放 */
export const nativeShaders = () => ({
  DOWN_FS: down('fragOut = down(gl_FragCoord.xy);'),
  DROP_FS: drop('fragOut = drop(vec2(gl_FragCoord.x, u[0].y - gl_FragCoord.y));'),
  CARD_FS: card('uniform vec3 uOrg;\n', 'fragOut = card(vec2(gl_FragCoord.x - uOrg.x, uOrg.z - gl_FragCoord.y - uOrg.y) / vec2(u[1].zw));'),
});
/** 网页 WebGL2：每块画在自己那么大的一片上（uH：这一片多高），缩放由元素自己的变换做 */
export const webShaders = () => ({
  down: down('fragOut = down(gl_FragCoord.xy);'),
  drop: drop('fragOut = drop(vec2(gl_FragCoord.x, u[0].y - gl_FragCoord.y));'),
  card: card('uniform float uH;\n', 'fragOut = card(vec2(gl_FragCoord.x, uH - gl_FragCoord.y));'),
});
