// 出报告：每个问题一张连帧图（红框圈出位置），一份结论（md），一份能翻看的网页。
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { REPO } from '../cli/paths.mjs';

const require = createRequire(join(REPO, 'package.json'));
let sharpMod = null;
export const sharp = () => (sharpMod ||= require('sharp'));

export const KIND = {
  blip: { title: '闪一下', fail: true, what: '这一帧和前后两帧都差得多，前后两帧彼此却差不多：变过去又变回来，肉眼看就是闪一下。常见根因：换材质 / 换贴图、组件重挂、画布被清空一帧、过渡从错误的起点开始。' },
  blipSmall: { title: '小块闪动', fail: false, what: '面积不到 600 像素的「闪一下」。半透明的几层交错（玻璃折射着动态壁纸、卡片从另一张底下露出来）、文字边移边变时也会这样，多数不是真闪。看一眼问题帧：只有一小块、前后两帧也说得通，就不用管。' },
  tear: { title: '撕裂', fail: true, what: '卡顿仿真那一遍出现了正常那一遍里从没有过的画面：同一块画面一部分跟着合成线程（CSS 过渡 / WAAPI 的 transform、opacity）走，一部分跟着主线程（rAF 逐帧算的尺寸、裁剪、玻璃）走，主线程一掉帧就错开。手机上看就是边缘来回跳、透光发颤。' },
  back: { title: '局部倒退', fail: true, what: '卡顿仿真那一遍里，这块画面的进度比上一帧还早：时间往回跳了一下。根因同撕裂（两只表），或者动画按帧数而不是按时间推进。' },
  tremor: { title: '来回跳', fail: true, what: '元素位置在很短时间里反复反向（8 帧内 3 次以上），不是弹簧过冲那种一来一回。' },
  bounce: { title: '跳了又回', fail: true, what: '元素突然挪开、几帧后又挪回原处。常见根因：{#key} / 换元素时新旧两份同时占位，滚动条冒出来又消失，内容高度先撑开再塌回。' },
  conflict: { title: '两个驱动抢同一个属性', fail: true, what: '脚本逐帧写这个属性，元素上同时挂着这个属性的 CSS 过渡或动画：每次写入都起一段新过渡，画面落后、发软，和别的部分错开。逐帧驱动的元素要去掉这个属性的过渡。' },
  canvas: { title: '画布在动画中改尺寸', fail: false, what: '每次改 width / height 画布都会被清空，下一次画上之前可能闪出一帧空白。尺寸按台阶分配，或停下后再改。' },
  still: { title: '停下后还在动', fail: false, what: '动作结束后画面还在变。本来就一直在动的装饰（壁纸、转圈）给它的元素加 data-kit-live，检测就不算它。' },
};

function svgOverlay(w, h, boxes, label, color = '#ff2d2d') {
  const rects = boxes.map(([x, y, bw, bh]) => `<rect x="${x - 2}" y="${y - 2}" width="${bw + 4}" height="${bh + 4}" fill="none" stroke="${color}" stroke-width="3" rx="3"/>`).join('');
  const lab = label ? `<rect x="0" y="0" width="${w}" height="26" fill="rgba(0,0,0,.62)"/><text x="8" y="18" font-family="Microsoft YaHei UI, PingFang SC, sans-serif" font-size="14" fill="#fff">${label.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>` : '';
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${rects}${lab}</svg>`);
}

// 连帧图：panels = [{ png, boxes(CSS px), label }]，按 CSS 尺寸缩放后横排
export async function strip(file, panels, { cssW, cssH, maxW = 560 }) {
  const s = sharp();
  const k = Math.min(1, maxW / cssW);
  const pw = Math.round(cssW * k), ph = Math.round(cssH * k), gap = 8;
  const tiles = [];
  for (let i = 0; i < panels.length; i++) {
    const p = panels[i];
    const base = await s(p.png).resize(pw, ph, { fit: 'fill' }).png().toBuffer();
    const boxes = (p.boxes || []).map((b) => b.map((v) => v * k));
    const tile = await s(base).composite([{ input: svgOverlay(pw, ph, boxes, p.label, p.color) }]).png().toBuffer();
    tiles.push({ input: tile, left: i * (pw + gap), top: 0 });
  }
  const W = panels.length * pw + (panels.length - 1) * gap;
  await s({ create: { width: W, height: ph, channels: 3, background: '#808080' } }).composite(tiles).jpeg({ quality: 82 }).toFile(file);
}

export function prepareOut(dir) {
  rmSync(join(dir, '问题帧'), { recursive: true, force: true });
  mkdirSync(join(dir, '问题帧'), { recursive: true });
}

export function writeReport(dir, { title, when, matrix, issues, runs, env }) {
  const fails = issues.filter((i) => KIND[i.kind].fail), warns = issues.filter((i) => !KIND[i.kind].fail);
  const where = (i) => [i.device, i.variant, i.theme, i.scenario].filter(Boolean).join(' · ');
  const lines = [
    `# 闪动检测：${title}`,
    '',
    `- 时间：${when}`,
    `- 范围：${matrix}`,
    `- 环境：${env}`,
    `- 结论：${fails.length ? `**不通过**，${fails.length} 处必须改` : '**通过**'}${warns.length ? `；另有 ${warns.length} 处提醒` : ''}`,
    '',
  ];
  const kinds = [...new Set(issues.map((i) => i.kind))];
  for (const k of kinds) {
    const list = issues.filter((i) => i.kind === k);
    lines.push(`## ${KIND[k].fail ? '必须改' : '提醒'} · ${KIND[k].title}（${list.length}）`, '', KIND[k].what, '');
    for (const i of list) {
      lines.push(`- ${where(i)}：${i.detail}${i.image ? `\n  ![](${i.image})` : ''}`);
    }
    lines.push('');
  }
  lines.push('## 逐项', '', '| 设备 · 版本 · 明暗 · 动作 | 帧数 | 闪一下 | 撕裂 / 倒退 | 来回跳 / 跳了又回 | 抢属性 | 静止 |', '|---|---|---|---|---|---|---|');
  for (const r of runs) lines.push(`| ${where(r)} | ${r.frames} | ${r.blip} | ${r.tear} | ${r.jump} | ${r.conflict} | ${r.still ? '有变化' : '静止'} |`);
  lines.push('', '判据与原理见 `web/demokit/README.md`「闪动检测」。卡顿仿真那一遍的掉帧节奏是固定序列，同一份样稿每次检测结果一样。', '');
  writeFileSync(join(dir, '结论.md'), lines.join('\n'));

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const cards = issues.map((i) => `<article class="${KIND[i.kind].fail ? 'f' : 'w'}"><h3>${esc(KIND[i.kind].title)}<span>${esc(where(i))}</span></h3><p>${esc(i.detail)}</p>${i.image ? `<img src="${esc(i.image)}" loading="lazy">` : ''}</article>`).join('\n');
  writeFileSync(join(dir, '报告.html'), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>闪动检测 · ${esc(title)}</title>
<style>body{margin:0;padding:24px;background:#111;color:#e8e8e6;font:14px/1.6 system-ui,'Microsoft YaHei UI',sans-serif}h1{font-size:18px;margin:0 0 4px}p.m{color:#999;margin:0 0 20px}
article{margin:0 0 18px;padding:14px 16px;border-radius:12px;background:#1c1c1e;box-shadow:inset 0 0 0 .5px #333}article.f h3::before{content:'';display:inline-block;width:8px;height:8px;border-radius:50%;background:#ff5a4f;margin-right:8px;vertical-align:1px}
article.w h3::before{content:'';display:inline-block;width:8px;height:8px;border-radius:50%;background:#d9a536;margin-right:8px;vertical-align:1px}h3{margin:0 0 6px;font-size:14px}h3 span{margin-left:10px;font-weight:400;color:#999}img{max-width:100%;border-radius:6px;margin-top:8px}</style>
<h1>闪动检测 · ${esc(title)}</h1><p class="m">${esc(when)} · ${esc(matrix)} · ${fails.length ? `${fails.length} 处必须改` : '通过'}${warns.length ? ` · ${warns.length} 处提醒` : ''}</p>
${cards || '<p>没有发现问题。</p>'}`);
  return { fails: fails.length, warns: warns.length };
}
