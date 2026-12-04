#!/usr/bin/env node
// 发版现状：几条会话同时在改 bridge 时，出包前先跑一下，看清「谁升了哪个号、谁正在出哪个号、哪个号已经出好」，
// 就不用靠猜去等别人的包（2026-12-04 维护者：「你们每个对话都互相等别人先出包，就会越等越久」）。
//
//   node scripts/release-status.mjs              看现状
//   node scripts/release-status.mjs <我的提交>    另外告诉你：这个提交在不在 HEAD 里、有没有哪一包已经带上了它
//
// 只读，不改任何东西。出包状态来自 build-apk.ps1 写的 %TEMP%\bridge-apk-builds\*.json（12-04 起才有）。

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mine = process.argv[2] || '';

const git = (...a) => { try { return execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
const codeOf = (text) => Number((/APP_VERSION_CODE = (\d+)/.exec(text || '') || [])[1] || 0);
const hhmm = (t) => { const d = new Date(t); return isNaN(d) ? '?' : d.toTimeString().slice(0, 5); };
const ago = (t) => { const m = Math.round((Date.now() - new Date(t).getTime()) / 60000); return m < 1 ? '刚刚' : m < 60 ? `${m} 分钟前` : `${Math.round(m / 6) / 10} 小时前`; };
const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const contains = (anc, desc) => { if (!anc || !desc) return null; try { execFileSync('git', ['-C', root, 'merge-base', '--is-ancestor', anc, desc], { stdio: 'ignore' }); return true; } catch { return false; } };

// ---------------------------------------------------------------- 主干
const head = git('rev-parse', '--short=8', 'HEAD');
const headCode = codeOf(git('show', 'HEAD:src/config/versions.mjs'));
const diskCode = codeOf(existsSync(path.join(root, 'src/config/versions.mjs')) ? readFileSync(path.join(root, 'src/config/versions.mjs'), 'utf8') : '');
const bumpLog = git('log', '-1', '--format=%h %cr %s', '--', 'src/config/versions.mjs') || '';
const out = [];
out.push(`发版现状（${new Date().toTimeString().slice(0, 8)}）`);
out.push(`主干 HEAD ${head}，版本号 ${headCode}；最近一次升版：${bumpLog.slice(0, 110)}`);
if (diskCode && diskCode !== headCode) out.push(`  ⚠ 工作区的 versions.mjs 是 ${diskCode}（还没提交）：有会话正在升版，等它提交（一般几秒），别抢同一个号`);

// ---------------------------------------------------------------- 主目录里出好的包
const apks = readdirSync(root).map((f) => /^ClaudeBridge-offline-(\d+)\.apk$/.exec(f)).filter(Boolean)
  .map((m) => ({ code: Number(m[1]), at: statSync(path.join(root, m[0])).mtime })).sort((a, b) => b.code - a.code);
const topApk = apks[0]?.code || 0;
out.push(`主目录里出好的包：${apks.slice(0, 3).map((a) => `${a.code}（${hhmm(a.at)}）`).join('、') || '没有'}`);

// ---------------------------------------------------------------- 各工作树的出包状态
const dir = path.join(os.tmpdir(), 'bridge-apk-builds');
let builds = [];
try {
  builds = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
    try { return JSON.parse(readFileSync(path.join(dir, f), 'utf8').replace(/^﻿/, '')); } catch { return null; }
  }).filter(Boolean);
} catch {}
// 带包名后缀的是调试包（服务端不发），不算发版
const recent = builds.filter((b) => !b.suffix && Date.now() - new Date(b.updatedAt || b.startedAt).getTime() < 6 * 3600e3)
  .sort((a, b) => Number(b.code) - Number(a.code));
if (recent.length) {
  out.push('最近 6 小时各工作树出的包：');
  for (const b of recent) {
    let st = b.state;
    if (st === 'building' && !alive(b.pid)) st = 'failed?（进程已不在）';
    const wt = path.basename(b.root || '?');
    const vsHead = b.commit ? (b.commit === head ? '就是 HEAD' : contains(b.commit, 'HEAD') ? '比 HEAD 旧' : '不在主干上') : '';
    const copied = Number(b.code) <= topApk && st === 'done' ? (apks.some((a) => a.code === Number(b.code)) ? '，已在主目录' : '，没拷进主目录') : '';
    const carry = mine && b.commit ? (contains(mine, b.commit) ? '，带着你的提交' : '，不含你的提交') : '';
    out.push(`  ${wt}  ${b.code}  ${b.commit || '?'}${b.dirty ? '（工作树有改动）' : ''}  ${st}  ${b.state === 'building' ? '开始于 ' + hhmm(b.startedAt) : hhmm(b.updatedAt)}  ${vsHead}${copied}${carry}`);
  }
} else out.push('最近 6 小时没有出包记录（build-apk.ps1 12-04 起才写记录）');

// ---------------------------------------------------------------- 正式服与排着的重启
let live = '';
try {
  const r = await fetch('http://127.0.0.1:8787/api/app/version', { signal: AbortSignal.timeout(2500) });
  live = String((await r.json()).code || '');
} catch {}
out.push(`正式服现在：${live || '读不到（8787 没开？）'}`);
try {
  const log = readFileSync(path.join(os.tmpdir(), 'bridge-idle-restart', 'log.txt'), 'utf8').trim().split(/\r?\n/).slice(-3);
  out.push('重启日志最后几行：');
  for (const l of log) out.push('  ' + l.slice(0, 160));
} catch {}

// ---------------------------------------------------------------- 你的提交
if (mine) {
  const inHead = contains(mine, 'HEAD');
  out.push(`你的提交 ${mine}：${inHead ? '在 HEAD 里' : inHead === false ? '不在 HEAD 里（还没合进主干？）' : '认不出这个提交'}`);
}

// ---------------------------------------------------------------- 该怎么办
const headBuild = recent.find((b) => Number(b.code) === headCode && b.commit === head && (b.state === 'done' || (b.state === 'building' && alive(b.pid))));
out.push('');
if (topApk >= headCode) out.push(`→ HEAD 的 ${headCode} 已经出好在主目录了。还有改动要上线：提交后升 ${headCode + 1} 自己出。`);
else if (headBuild) out.push(`→ HEAD 的 ${headCode} 已经有人在出 / 出好了（${path.basename(headBuild.root)}，${headBuild.state}）。你的提交在 HEAD 里就搭这一包：给出包的会话发一句、写重启日志 note，然后收尾，别等它。`);
else out.push(`→ HEAD 的 ${headCode} 还没人出。准备好了就直接出（升了这个号的会话没在出的话，先给它发一句「我来出 ${headCode}，你别出了」）；别等任何人的包。`);
console.log(out.join('\n'));
