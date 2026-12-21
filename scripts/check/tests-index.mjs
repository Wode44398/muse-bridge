// 单测索引：仓库里有哪些测试文件、每个测试直接引了哪些仓库文件；以及「改了这个文件该跑哪些单测」。
// 只看直接引用，不追传递依赖：被几百个文件引的底层模块一改就会拖出整套测试，默认档跑不完。
// 追不到的（测试拿 readFileSync 读组件源码再编译那种）靠同名、同目录兜底。

import { posix } from 'node:path';
import { matchAny } from './glob.mjs';
import { TEST_RUNNERS } from './rules.mjs';

const TEST_RE = /\.test\.(mjs|js|ts)$/;
// 同目录兜底时，目录里的测试超过这个数就不整目录跑了（src/runtime 有一百多个）
export const DIR_FALLBACK_MAX = 20;

export function isTest(path) {
  return TEST_RE.test(path) && TEST_RUNNERS.some((r) => matchAny(path, r.include));
}

export function runnerOf(testPath) {
  return TEST_RUNNERS.find((r) => matchAny(testPath, r.include))?.id || null;
}

// 去掉代码扩展名，x.svelte.js / x.svelte / x.mjs → x
export function stemOf(path) {
  return posix.basename(path).replace(/\.svelte\.(js|ts)$|\.(svelte|mjs|cjs|js|ts|json)$/, '');
}

// 源码里的模块说明符与相对路径字面量
const SPEC_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"])([^'"\n]+)\1/g;
const REL_LIT_RE = /(['"`])(\.{1,2}\/[^'"`\n$]+\.(?:svelte|mjs|cjs|js|ts|json))\1/g;

export function extractSpecifiers(src) {
  const out = new Set();
  for (const m of src.matchAll(SPEC_RE)) out.add(m[2]);
  for (const m of src.matchAll(REL_LIT_RE)) out.add(m[2]);
  return [...out];
}

// 说明符 → 仓库相对路径（找不到返回 null）。exists(path) 判断仓库文件在不在。
export function resolveSpecifier(fromFile, spec, exists) {
  let base;
  if (spec.startsWith('./') || spec.startsWith('../')) base = posix.normalize(posix.join(posix.dirname(fromFile), spec));
  else if (spec.startsWith('@bridge/core/')) base = 'src/' + spec.slice('@bridge/core/'.length);
  else return null;
  if (base.startsWith('../')) return null;
  for (const cand of [base, base + '.mjs', base + '.js', base + '.ts', base + '/index.mjs', base + '/index.js']) {
    if (exists(cand)) return cand;
  }
  return null;
}

// files：仓库相对路径列表（含所有测试文件）；readFile(path) 读内容；exists(path) 判断存在
export function buildTestIndex({ files, readFile, exists }) {
  const tests = files.filter(isTest).sort();
  const importers = new Map(); // 被引文件 → Set(测试文件)
  const byDir = new Map(); // 目录 → [测试文件]
  for (const t of tests) {
    const dir = posix.dirname(t);
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(t);
    let src = '';
    try { src = readFile(t); } catch { continue; }
    for (const spec of extractSpecifiers(src)) {
      const hit = resolveSpecifier(t, spec, exists);
      if (!hit || hit === t) continue;
      if (!importers.has(hit)) importers.set(hit, new Set());
      importers.get(hit).add(t);
    }
  }
  return { tests, importers, byDir };
}

// 改了 file，找相关单测。返回 [{ test, why }]。
export function relatedTests(file, index, exists) {
  const found = new Map();
  const add = (t, why) => { if (!found.has(t) && exists(t)) found.set(t, why); };
  if (isTest(file)) add(file, '改的就是这个测试');
  for (const t of index.importers.get(file) || []) add(t, '直接引用');
  const dir = posix.dirname(file);
  const stem = stemOf(file);
  const dirTests = index.byDir.get(dir) || [];
  for (const t of dirTests) {
    if (posix.basename(t).startsWith(stem + '.')) add(t, '同名单测');
  }
  // 入口与同名目录：src/x.mjs ↔ src/x/ 下的测试；src/x/y.mjs ↔ src/x.test.mjs、src/x.*.test.mjs
  const sub = dir === '.' ? stem : `${dir}/${stem}`;
  for (const t of index.tests) if (t.startsWith(sub + '/')) add(t, '入口的同名目录');
  if (dir !== '.') {
    const parent = posix.dirname(dir);
    const owner = posix.basename(dir);
    for (const t of index.byDir.get(parent) || []) {
      if (posix.basename(t).startsWith(owner + '.')) add(t, '所在目录的入口单测');
    }
  }
  if (!found.size && dirTests.length && dirTests.length <= DIR_FALLBACK_MAX) {
    for (const t of dirTests) add(t, '同目录');
  }
  return [...found].map(([test, why]) => ({ test, why }));
}

// 失败用例的定义位置 → 测试文件。位置本身是测试文件就是它；是帮手模块就取这一项里引了它的测试文件
// （几个测试共用一个帮手时会多带上没失败的，重现命令宁可大一点也不漏）。认不出的返回 null，由调用方整组重现。
export function testsForLocations(locs, index, candidates) {
  const pool = new Set(candidates);
  const out = new Set();
  for (const loc of locs) {
    if (pool.has(loc)) { out.add(loc); continue; }
    const users = [...(index.importers.get(loc) || [])].filter((t) => pool.has(t));
    if (!users.length) return null;
    users.forEach((t) => out.add(t));
  }
  return [...out].sort();
}
