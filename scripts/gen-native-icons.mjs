#!/usr/bin/env node
// 原生视频播放器（android/.../vp/）的图标从网页查看器那套 web/src/lib/viewerIcons.js 抄过去：同一套字形只维护一份。
// 改了 viewerIcons.js 里下面列出的图标，重跑：node scripts/gen-native-icons.mjs（生成 vp/VpIcons.java，提交生成结果）。
// 原生侧（vp/Icon.java）只认这几种元素：<path d>、<circle>、<rect>（rx / ry）、<g class="vi-spin">（跳转胶囊里绕圆心转的那一组）。
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VI, VI_FILL } from '../web/src/lib/viewerIcons.js';

const NAMES = [
  'back', 'more', 'close', 'prev', 'chev', 'check', 'info', 'download', 'share', 'openWith', 'folder', 'lock', 'unlock', 'retry',
  'play', 'pause', 'replay', 'fastForward', 'skipBack', 'skipFwd', 'skipBack10', 'skipFwd10', 'nextTrack',
  'settings', 'speed', 'quality', 'loop', 'subtitles', 'pip', 'fullscreen', 'exitFullscreen',
  'brightness', 'volumeHigh', 'volumeLow', 'mute', 'error',
];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'android/app/src/main/java/com/claudebridge/app/vp/VpIcons.java');
const BS = String.fromCharCode(92);
const lit = (s) => '"' + s.split(BS).join(BS + BS).split('"').join(BS + '"') + '"';
const cases = NAMES.map((n) => {
  if (!VI[n]) throw new Error('viewerIcons.js 里没有 ' + n);
  return `            case ${lit(n)}: return ${lit(VI[n])};`;
});
const solid = NAMES.filter((n) => VI_FILL.has(n));
const java = `package com.claudebridge.app.vp;

// 生成文件，别手改：node scripts/gen-native-icons.mjs（来源 web/src/lib/viewerIcons.js）。
final class VpIcons {
    private VpIcons() {}

    /** 24 网格里的 SVG 片段；没有这枚图标返回 null。 */
    static String svg(String name) {
        switch (name) {
${cases.join('\n')}
            default: return null;
        }
    }

    /** 整枚按实心画（fill、不描边）的那几枚。 */
    static boolean solid(String name) {
        switch (name) {
${solid.map((n) => `            case ${lit(n)}:`).join('\n')}
                return true;
            default: return false;
        }
    }
}
`;
writeFileSync(out, java.split('\n').join('\r\n'));
console.log('写好 ' + path.relative(root, out) + '（' + NAMES.length + ' 枚）');

// —— 通知栏 / 锁屏媒体卡、画中画按钮要资源图标：几枚转成 VectorDrawable（res/drawable/vp_<名>.xml）——
// circle / rect 换成 path（弧线），vi-spin 那组照常画（不转）；描边 1.8、白色，系统自己会按主题着色。
const RES = { play: 'vp_play', pause: 'vp_pause', skipBack10: 'vp_rew10', skipFwd10: 'vp_ff10', nextTrack: 'vp_next', prevTrack: 'vp_prev' };
const num = (s) => parseFloat(s);
function attrs(s) { const o = {}; for (const m of s.matchAll(/([a-zA-Z-]+)="([^"]*)"/g)) o[m[1]] = m[2]; return o; }
function toPath(tag, a) {
  if (tag === 'path') return a.d;
  if (tag === 'circle') { const cx = num(a.cx), cy = num(a.cy), r = num(a.r); return `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0z`; }
  const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
  let rx = a.rx != null ? num(a.rx) : a.ry != null ? num(a.ry) : 0, ry = a.ry != null ? num(a.ry) : rx;
  rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
  if (!rx) return `M${x},${y}h${w}v${h}h${-w}z`;
  return `M${x + rx},${y}h${w - 2 * rx}a${rx},${ry} 0 0 1 ${rx},${ry}v${h - 2 * ry}a${rx},${ry} 0 0 1 ${-rx},${ry}h${-(w - 2 * rx)}a${rx},${ry} 0 0 1 ${-rx},${-ry}v${-(h - 2 * ry)}a${rx},${ry} 0 0 1 ${rx},${-ry}z`;
}
for (const [name, file] of Object.entries(RES)) {
  if (!VI[name]) throw new Error('viewerIcons.js 里没有 ' + name);
  const solidIcon = VI_FILL.has(name);
  const els = [];
  for (const m of VI[name].matchAll(/<(path|circle|rect)\b([^>]*?)\/?>/g)) {
    const a = attrs(m[2]);
    const fill = solidIcon ? a.fill !== 'none' : (a.fill != null && a.fill !== 'none');
    const stroke = solidIcon ? (a.stroke != null && a.stroke !== 'none') : a.stroke !== 'none';
    const sw = a['stroke-width'] != null ? num(a['stroke-width']) : 1.8;
    let x = `    <path android:pathData="${toPath(m[1], a)}"`;
    if (fill) x += ` android:fillColor="#FFFFFFFF"`;
    if (a['fill-rule'] === 'evenodd') x += ` android:fillType="evenOdd"`;
    if (stroke) x += ` android:strokeColor="#FFFFFFFF" android:strokeWidth="${sw}" android:strokeLineCap="round" android:strokeLineJoin="round"`;
    els.push(x + ' />');
  }
  const xml = `<?xml version="1.0" encoding="utf-8"?>\n<!-- 生成文件，别手改：node scripts/gen-native-icons.mjs（来源 web/src/lib/viewerIcons.js 的 ${name}） -->\n<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">\n${els.join('\n')}\n</vector>\n`;
  writeFileSync(path.join(root, 'android/app/src/main/res/drawable', file + '.xml'), xml.split('\n').join('\r\n'));
}
console.log('写好 res/drawable/vp_*.xml（' + Object.keys(RES).length + ' 枚）');
