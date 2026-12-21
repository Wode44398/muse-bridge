#!/usr/bin/env node
// 语法检查：对每个文件跑 node --check（只解析不执行）。check.mjs 的「语法检查」一项调它。
//   node scripts/check/syntax.mjs <文件…>
// .ts 不在这里查：node --check 不剥类型，harness 的 .ts 由「dimensio 类型检查」一项覆盖。

import { spawnSync } from 'node:child_process';

const files = process.argv.slice(2).filter((f) => !f.endsWith('.ts'));
let bad = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) {
    bad++;
    // 第一段就是「文件:行 / 出错的那行 / 指示符 / SyntaxError」，后面的调用栈没用
    const msg = (r.stderr || '').split(/\r?\n\s*at /)[0].trim();
    console.log(`✗ ${f}\n${msg}\n`);
  }
}
console.log(`查了 ${files.length} 个文件，${bad} 个有语法错误`);
process.exitCode = bad ? 1 : 0;
