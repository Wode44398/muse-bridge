#!/usr/bin/env node
// 样稿闪动检测的只读包装：把样稿目录拷到临时目录再检测。
//   node scripts/check/demo-check.mjs <样稿目录> <临时目录>
// demokit check 会先把样稿重新打成 <样稿目录>/index.html、再把报告写进 检测/，直接对原目录跑会改掉交付物；
// 拷一份就不碰原目录。样稿引正式版组件走 @web 别名（指向本仓库），拷到哪里都解析得到。

import { spawn } from 'node:child_process';
import { cpSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [src, tmp] = process.argv.slice(2);
if (!src || !tmp || !existsSync(path.join(src, 'src', 'demo.config.js'))) {
  console.error('用法：node scripts/check/demo-check.mjs <样稿目录（含 src/demo.config.js）> <临时目录>');
  process.exit(2);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = path.resolve(src);
const copy = path.join(tmp, path.basename(SRC));
const skip = new Set(['检测', 'node_modules', 'index.html']);
// 只跳过样稿根下的旧产物，src/ 里同名的不算
cpSync(SRC, copy, { recursive: true, filter: (p) => !(skip.has(path.basename(p)) && path.dirname(path.resolve(p)) === SRC) });
console.log(`已拷到 ${copy}，检测报告写在 ${path.join(tmp, '检测')}`);

const child = spawn(process.execPath, [path.join(root, 'web', 'demokit', 'cli.mjs'), 'check', copy, '--quick', '--out', path.join(tmp, '检测')],
  { cwd: root, stdio: 'inherit', windowsHide: true });
child.on('close', (code) => { process.exitCode = code ?? 1; });
