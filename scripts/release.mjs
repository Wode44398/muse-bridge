#!/usr/bin/env node
// 发版队列：会话把改动提交进 main 后登记「请发版」就可以收尾；升号、出包、拷包、构建网页端、排空闲重启
// 由唯一的后台执行者串行做，几条请求赶在一起就合成一版。实现在 scripts/release/。
//
//   node scripts/release.mjs request --title "一句话标题" --notes-file 说明.txt [--title-en "…" --notes-en-file 说明-en.txt] [--commit <sha>] [--no-restart] [--force]
//       写进队列后返回：票据、排在第几、预计由哪一号带上，并确认执行者已经拿到锁。提交不给就用当前目录的 HEAD，必须已在 main 里。
//       标题也可以用 --title-file 从文件读；已经出过的提交会被拒绝，确要再出一版加 --force；--no-restart：这一条不要排空闲重启。
//       没有活着的执行者就拉起一个（脱离当前进程树，bridge 重启、会话收尾都带不走它）。
//   node scripts/release.mjs status [票据|提交]
//       只读：每条请求排队 / 等待（写明在等哪个文件）/ 在出第几号 / 已出包 / 已上线 / 失败（附日志尾部）。不带参数时附上 release-status.mjs 的现状。
//   node scripts/release.mjs run [--no-restart]
//       执行者本体，平时由 request 拉起。手动跑 = 接着做上次失败或中断的那一版、再处理队列。
//
// --repo <主目录> --worktree <出包工作树> --state-dir <状态目录> --live-url <地址|none>：彩排与测试用。
// --repo 不是正式服的程序目录（本脚本所在仓库签出 main 的那棵工作树）时，不排重启、不写正式的重启日志，
// 出包记录也改写到状态目录里。状态与日志默认在 %TEMP%\bridge-release\（不进仓库、不进数据根）。
//
// 本文件只用 Node 自带模块、实现按需加载：执行者跑的是主目录磁盘上的脚本，可能正被别的会话改到一半，
// 加载失败时也要把错误写进状态目录的日志，不能只打在没人看的无头控制台上。
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const FLAGS = new Set(['force', 'no-restart']);

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const k = a.slice(2);
    if (FLAGS.has(k)) { out[k] = true; continue; }
    if (i + 1 >= argv.length) throw new Error(`--${k} 后面缺值`);
    out[k] = argv[++i];
  }
  return out;
}

function logCrash(opts, e) {
  try {
    const dir = path.join(opts['state-dir'] || path.join(os.tmpdir(), 'bridge-release'), 'logs');
    mkdirSync(dir, { recursive: true });
    appendFileSync(path.join(dir, 'executor.log'), `${new Date().toISOString()} [${process.pid}] 执行者异常退出：${e?.stack || e}\n`);
  } catch {}
}

let opts = { _: [] };
try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
const cmd = opts._[0];
if (cmd === 'run') {
  process.on('uncaughtException', (e) => { logCrash(opts, e); process.exit(1); });
  process.on('unhandledRejection', (e) => { logCrash(opts, e); process.exit(1); });
}
try {
  const { main } = await import('./release/cli.mjs');
  await main(cmd, opts, { self: SELF });
} catch (e) {
  if (cmd === 'run') logCrash(opts, e);
  console.error(e?.message || e);
  process.exitCode = 1;
}
