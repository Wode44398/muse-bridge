#!/usr/bin/env node
// 老扩展配新核心的兼容检查：把某个 git 版本（默认 main）上 modules/** 从 `@bridge/core/...` 引的每个名字，
// 逐个对当前工作树 src/ 的实际导出。扩展装在数据目录、跟程序目录分开升级，老扩展遇上新核心时
// 少一个导出就整个加载失败（ESM 静态 import 缺名字是链接期错误）。
//
//   node scripts/check-core-compat.mjs [ref=main] [--json]
//
// 认的写法：import { a, b as c } / import D / import * as NS（统计文件里 NS.x 的用法）/ export { … } from /
// const { a, b } = await import('…')。缺文件、缺名字都列出来；有缺的退出码 1。
// 只读：src 模块按需 import 一次（BRIDGE_DATA_ROOT 指到临时目录），不起服务。

import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const ref = args.find((a) => !a.startsWith('--')) || 'main';
const asJson = args.includes('--json');
process.env.BRIDGE_DATA_ROOT ||= mkdtempSync(path.join(tmpdir(), 'core-compat-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';

const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 << 20 });

/** 一个文件的源码 → [{ spec, names: Set, star: bool }] */
export function importsOf(src) {
  const out = [];
  // 数命名空间的 NS.x 用法时先去掉注释（注释里写的「src/vertex-media.mjs」不算用了 media.mjs）
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\w\\])\/\/.*$/gm, '$1');
  const add = (spec, names, star = false) => out.push({ spec, names: new Set(names), star });
  const named = (inner) => inner.split(',').map((s) => s.trim()).filter(Boolean)
    .map((s) => s.replace(/^type\s+/, '').split(/\s+as\s+|\s*:\s*/)[0].trim()).filter((s) => /^[\w$]+$/.test(s));
  const P = `['"]@bridge/core/([^'"]+)['"]`;
  for (const m of src.matchAll(new RegExp(`import\\s+([^;'"]*?)\\s+from\\s+${P}`, 'g'))) {
    const clause = m[1].trim(), spec = m[2];
    const names = [];
    const brace = /\{([^}]*)\}/.exec(clause);
    if (brace) names.push(...named(brace[1]));
    const head = clause.replace(/\{[^}]*\}/, '').replace(/,\s*$/, '').trim();
    const ns = /\*\s+as\s+([\w$]+)/.exec(head);
    if (ns) {
      // 前面不能是标识符字符、点、连字符、斜杠（'@bridge/core/vertex-media.mjs' 里的 media.mjs 不算）
      for (const u of code.matchAll(new RegExp(`(?<![\\w$.\\-/])${ns[1].replace(/\$/g, '\\$')}\\.([\\w$]+)`, 'g'))) names.push(u[1]);
    } else if (head && /^[\w$]+$/.test(head.split(',')[0].trim())) names.push('default');
    add(spec, names);
  }
  for (const m of src.matchAll(new RegExp(`import\\s+${P}`, 'g'))) add(m[1], []);   // 只为副作用
  for (const m of src.matchAll(new RegExp(`export\\s+\\{([^}]*)\\}\\s+from\\s+${P}`, 'g'))) add(m[2], named(m[1]));
  for (const m of src.matchAll(new RegExp(`export\\s+\\*\\s+from\\s+${P}`, 'g'))) add(m[1], [], true);
  for (const m of src.matchAll(new RegExp(`\\{([^}]*)\\}\\s*=\\s*await\\s+import\\(\\s*${P}\\s*\\)`, 'g'))) add(m[2], named(m[1]));
  for (const m of src.matchAll(new RegExp(`import\\(\\s*${P}\\s*\\)`, 'g'))) add(m[1], []);
  return out;
}

export async function check(refName = ref) {
  const files = git('ls-tree', '-r', '--name-only', refName, '--', 'modules')
    .split('\n').filter((f) => /\.(mjs|js|cjs)$/.test(f) && !/\.test\.mjs$/.test(f) && !/(^|\/)node_modules\//.test(f));
  const need = new Map();   // spec → Map(name → [files])
  for (const f of files) {
    const src = git('show', `${refName}:${f}`);
    if (!src.includes('@bridge/core/')) continue;
    for (const { spec, names } of importsOf(src)) {
      if (!need.has(spec)) need.set(spec, new Map());
      const m = need.get(spec);
      for (const n of names) { if (!m.has(n)) m.set(n, []); m.get(n).push(f); }
    }
  }
  const missingFiles = [], missingNames = [];
  let checked = 0;
  for (const [spec, names] of [...need].sort((a, b) => a[0].localeCompare(b[0]))) {
    const file = path.join(ROOT, 'src', spec);
    let mod;
    try { mod = await import(pathToFileURL(file).href); }
    catch (e) { missingFiles.push({ spec, error: String(e && e.message || e).split('\n')[0], users: [...new Set([...names.values()].flat())] }); continue; }
    for (const [n, users] of names) {
      checked++;
      if (!(n in mod)) missingNames.push({ spec, name: n, users: [...new Set(users)] });
    }
  }
  // 入口导出：老扩展（第 3 期以前）只导出顶层 agentOps、没有 collab.<agent>.ops——新核心的 registry 得还认它（复核第 4 条）
  const legacyOps = [];
  const manifests = git('ls-tree', '-r', '--name-only', refName, '--', 'modules').split('\n')
    .filter((f) => /^modules\/[^/]+\/bridge-module\.json$/.test(f));
  for (const mf of manifests) {
    let entry = '';
    try { entry = JSON.parse(git('show', `${refName}:${mf}`)).entry || ''; } catch { continue; }
    if (!entry) continue;
    let src = '';
    try { src = git('show', `${refName}:${path.posix.join(path.posix.dirname(mf), entry)}`); } catch { continue; }
    const m = /export\s+const\s+agentOps\s*=\s*\{([^]*?)\};?\s*(?:\n|$)/.exec(src);
    if (!m || /export\s+const\s+collab\b/.test(src)) continue;
    for (const k of m[1].matchAll(/(?:^|[{,\n])\s*([a-z][a-z0-9-]*)\s*:/g)) legacyOps.push({ module: mf.split('/')[1], agent: k[1] });
  }
  const { legacyAgentOpsOf } = await import(pathToFileURL(path.join(ROOT, 'src', 'modules', 'registry.mjs')).href);
  const legacyOpsOk = typeof legacyAgentOpsOf === 'function' && legacyOps.every((x) => !!legacyAgentOpsOf({ agentOps: { [x.agent]: { list() {} } } }, x.agent));
  return { ref: refName, files: files.length, specs: need.size, names: checked, missingFiles, missingNames, legacyOps, legacyOpsOk };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = await check();
  if (asJson) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`对照 ${r.ref}：modules 下 ${r.files} 个文件、${r.specs} 个核心模块、${r.names} 个名字`);
    for (const x of r.missingFiles) console.log(`  缺模块  ${x.spec}（${x.error}）  ← ${x.users.join(', ')}`);
    for (const x of r.missingNames) console.log(`  缺导出  ${x.spec} :: ${x.name}  ← ${x.users.join(', ')}`);
    if (r.legacyOps.length) console.log(`  老扩展只导出顶层 agentOps：${r.legacyOps.map((x) => x.module + '→' + x.agent).join('、')}——registry 回落${r.legacyOpsOk ? '认得' : '不认（缺 legacyAgentOpsOf）'}`);
    if (!r.missingFiles.length && !r.missingNames.length && r.legacyOpsOk) console.log('  全部对得上');
  }
  process.exit(r.missingFiles.length || r.missingNames.length || !r.legacyOpsOk ? 1 : 0);
}
