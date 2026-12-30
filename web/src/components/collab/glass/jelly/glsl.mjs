// 把 wgsl.js 里的着色器转写成 GLSL ES 3.00（glslSrc.js），写进安卓工程的 JellyShaders.java（原生壁纸下玻璃由原生画，用的是同一份算法）。
//   node web/src/components/collab/glass/jelly/glsl.mjs        重新生成
// 改了 wgsl.js 就跑一次；glsl.test.js 会查有没有落后。这个文件不进网页的包（没有页面引用它）。
// i18n-ignore-file（开发脚本）
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIELDS, ITEM, MATERIAL } from './wgsl.js';
import { nativeShaders } from './glslSrc.js';

export { toGlsl } from './glslSrc.js';
export const JAVA = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../../android/app/src/main/java/com/claudebridge/app/nh/JellyShaders.java');
export const SHADERS = nativeShaders();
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
