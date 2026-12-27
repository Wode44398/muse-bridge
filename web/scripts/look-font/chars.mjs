#!/usr/bin/env node
// 多孔桥的标题字体（Bridge Song＝思源宋体 wght 600 的子集）：从源码里收字、查漏字、重新切。
//
//   node web/scripts/look-font/chars.mjs          查：界面里写着的字都有没有。有漏的退出码 1（check.mjs 会跑）
//   node web/scripts/look-font/chars.mjs cut      重新收字并切字体（要 Python + fonttools + brotli，字体源用系统装的 NotoSerifSC-VF.ttf）
//
// 字分两层：
//   首屏那一份（core.txt 里的字）界面自己的页名、节名、状态，跟着样式一起下，不会先闪一下别的字体；
//   分片（一级常用字 3755 个里余下的，按 unicode-range 切开）成员、设备、实例的名字由用户填，出现了哪一片才下哪一片。
// 两层都没有的字会落到系统宋体上，页名里混进一个就很显眼，所以算漏字。只在分片里的不算漏，只提醒：多下一片，下次重切时会收进首屏。
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '../../src');
const FONTS = path.join(SRC, 'look/fonts');
// 用这套标题字体的界面。平台前端与新设置外壳在别的分支，目录没有就跳过
export const SCOPE = ['look', 'settings', 'fleet'];
const SKIP = /(^|\/)(dev|parity|snapshots|characterization)\/|\.test\.|testkit|\.d\.ts$/;
const WANT = /[㐀-鿿　-〿！-～·—…“”‘’]/g;

const strip = (s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1').replace(/<style[\s\S]*?<\/style>/g, '');
/** 一段源码里会显示出来的字（注释与样式不算） */
export const charsIn = (code) => new Set(strip(code).match(WANT) ?? []);

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p, out); else out.push(p); }
  return out;
}
/** 字 → 第一次出现在哪个文件 */
export function collect(src = SRC) {
  const seen = new Map();
  for (const f of SCOPE.flatMap((d) => walk(path.join(src, d)))) {
    const rel = path.relative(src, f).split(path.sep).join('/');
    if (!/\.(svelte|js|ts)$/.test(rel) || SKIP.test(rel)) continue;
    for (const c of charsIn(readFileSync(f, 'utf8'))) if (!seen.has(c)) seen.set(c, rel);
  }
  return seen;
}
/** song.css 里每一份字体各收了哪些字 */
export function faces(css) {
  return [...css.matchAll(/url\(([^)]+)\)[\s\S]*?unicode-range:\s*([^;}]+)/g)].map(([, file, range]) => {
    const has = new Set();
    for (const r of range.split(',')) { const [a, b] = r.trim().slice(2).split('-').map((x) => parseInt(x, 16)); for (let c = a; c <= (b ?? a); c++) has.add(String.fromCodePoint(c)); }
    return { file: file.replace(/["']/g, '').replace('./', ''), has };
  });
}
/** 回 { missing 哪里都没有的, late 只在分片里的 } */
export function audit(seen, list) {
  const [core, ...more] = list, missing = [], late = [];
  for (const [c, f] of seen) { if (core?.has.has(c)) continue; (more.some((x) => x.has.has(c)) ? late : missing).push([c, f]); }
  return { missing, late };
}

function check() {
  const css = path.join(FONTS, 'song.css');
  const list = faces(readFileSync(css, 'utf8')), lost = list.filter((f) => !existsSync(path.join(FONTS, f.file)));
  const { missing, late } = audit(collect(), list), show = (L) => L.slice(0, 40).map(([c, f]) => `${c}（${f}）`).join('  ');
  if (lost.length) console.error('song.css 里写着、文件却不在：' + lost.map((f) => f.file).join('，'));
  if (missing.length) console.error(`标题字体缺 ${missing.length} 个字，会落到系统宋体上：\n  ${show(missing)}\n重新切：node web/scripts/look-font/chars.mjs cut`);
  if (late.length) console.log(`提醒：${late.length} 个字只在按需下的分片里，用在页名上会晚一拍出来：${show(late)}`);
  if (!lost.length && !missing.length) console.log(`标题字体：界面 ${collect().size} 个字都有（首屏 ${list[0].has.size}，另有 ${list.length - 1} 片共 ${list.slice(1).reduce((n, f) => n + f.has.size, 0)} 个常用字）`);
  return lost.length || missing.length ? 1 : 0;
}
function cut() {
  const file = path.join(FONTS, 'core.txt'), had = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  // 已经在首屏里的字不撤：几条线并行时，别的分支可能正用着
  const all = [...new Set([...had.replace(/\s/g, ''), ...collect().keys(), ...'，。、：；？！·「」（）…—'])].sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
  writeFileSync(file, all.join('').replace(/.{64}/gsu, '$&\n') + '\n');
  const r = spawnSync(process.env.PYTHON || 'python', ['-X', 'utf8', path.join(HERE, 'cut.py'), FONTS], { stdio: 'inherit' });
  return r.status === 0 ? check() : 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(process.argv[2] === 'cut' ? cut() : check());
