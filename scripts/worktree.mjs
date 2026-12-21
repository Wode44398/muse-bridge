#!/usr/bin/env node
// worktree 的建、收、盘点。建树要挂 node_modules 联接、收树要先拆联接再删（否则会顺着联接删到主目录的依赖），
// 这两步手工做出过事，所以落成脚本。用法：node scripts/worktree.mjs --help；实现在 scripts/worktree/。
import { main } from './worktree/cli.mjs';

process.exitCode = await main(process.argv.slice(2));
