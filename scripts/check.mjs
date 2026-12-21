#!/usr/bin/env node
// 统一的检查入口：按改动挑检查，快的默认跑，慢的放进 --full。
//   node scripts/check.mjs                 查工作区相对 HEAD 的改动
//   node scripts/check.mjs <路径…>          只查这些文件
//   node scripts/check.mjs --since <提交>   再加上那个提交以来的提交
//   node scripts/check.mjs --full          连慢的、全量的一起跑
//   node scripts/check.mjs --dry-run       只列计划
// 哪类路径触发哪项检查见 scripts/check/rules.mjs；实现在 scripts/check/。

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from './check/main.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.exitCode = await main(process.argv.slice(2), { root });
