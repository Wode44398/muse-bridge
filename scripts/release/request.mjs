// 登记一条发版请求：校验、写进队列、没有活着的执行者就拉起一个，立即返回。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runSync } from './run.mjs';
import { estimateCode, maxCode } from './decide.mjs';
import { tail } from './store.mjs';

const short = (sha) => String(sha || '').slice(0, 8);

// 规矩同 bump-version.mjs：说明写成一段，分点用 ①②③
export function readText(value, file, label) {
  let v = file != null ? readFileSync(path.resolve(file), 'utf8') : value;
  if (v == null) return null;
  v = String(v).replace(/^﻿/, '').trim();
  if (/[\r\n]/.test(v)) throw new Error(`${label}里有换行：更新说明写成一段，分点用 ①②③`);
  return v || null;
}

// 没给 --commit 就用当前目录的 HEAD：在功能分支的工作树里登记、提交还没合进 main 时能当场拦下
export function resolveCommit(repo, ref, cwd) {
  if (!ref) {
    const h = runSync('git', ['-C', cwd, 'rev-parse', 'HEAD']);
    ref = h.code === 0 ? h.out : 'refs/heads/main';
  }
  const r = runSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (r.code !== 0) throw new Error(`认不出提交 ${ref}`);
  return r.out;
}

// 主目录里最高号的包对应的升号提交；请求的提交已在它里面就是已经出过了
export function shippedIn(env, commit) {
  const top = maxCode(env.mainApks().map((a) => a.code));
  if (!top) return null;
  const c = env.bumpCommitOf(top);
  return c && env.isAncestor(commit, c) ? { code: top, commit: c } : null;
}

/**
 * 设置页搬迁期间：已经搬到新外壳的旧文件又被改了，新页没有跟着改。提交钩子拦得下的多半已经拦下，这里补的是合并、拣选进来的。
 * 只写进回执，不拦：别人漏的不该挡住这一条发版。核对本身出错也一样
 */
export async function settingsDrift(repo, commit) {
  try {
    const { driftAt } = await import('../../web/scripts/settings-parity.mjs');
    const byFile = new Map();
    for (const x of driftAt(repo, commit)) byFile.set(x.file, { by: x.by, pages: [...(byFile.get(x.file)?.pages || []), x.page] });
    return [...byFile].map(([file, { by, pages }]) => `旧设置文件 ${file} 在 ${by} 里改过，新设置页 ${pages.join('、')} 还没有跟着改（记录见 web/src/settings/parity/）`);
  } catch (e) { return [`没能核对旧设置文件：${String(e?.message || e).split('\n')[0]}`]; }
}

export async function request({ cfg, env, store, lock, spawnExecutor, opts }) {
  const title = readText(opts.title, opts['title-file'], '标题');
  const notes = readText(opts.notes, opts['notes-file'], '说明');
  const titleEn = readText(opts['title-en'], opts['title-en-file'], '英文标题');
  const notesEn = readText(opts['notes-en'], opts['notes-en-file'], '英文说明');
  if (!title) throw new Error('要带 --title：这一版的一句话标题（二三十个字，写用户看得到的变化）');
  if (!notes) throw new Error('要带 --notes-file：这一版的说明（中文经 bash 传给 PowerShell 会转码，用文件传）');
  const warn = [];
  if (title.length > 40) warn.push(`标题有 ${title.length} 个字，偏长：更新日志里一行放不下会折行`);

  const commit = resolveCommit(cfg.repo, opts.commit, opts.cwd || process.cwd());
  if (!env.isAncestor(commit, 'refs/heads/main')) {
    throw new Error(`提交 ${short(commit)} 不在 main 里：先把它合进 main（主目录里 git merge --ff-only <分支>，或 cherry-pick），再登记`);
  }
  if (!opts.force) {
    const s = shippedIn(env, commit);
    if (s) throw new Error(`提交 ${short(commit)} 已经在 ${s.code} 号里（主目录已有这一包），不用再登记；确实要再出一版就加 --force`);
  }
  warn.push(...await settingsDrift(cfg.repo, commit));

  const t = {
    id: store.newId('r'), createdAt: new Date().toISOString(), state: 'queued', commit,
    title, notes, titleEn, notesEn, noRestart: !!opts['no-restart'], requester: { cwd: opts.cwd || process.cwd(), pid: process.pid },
  };
  store.saveTicket(t);
  store.log(`登记请求 ${t.id}：提交 ${short(commit)}，「${title}」`);
  // 写进去之后再数：几条会话同时登记时，各自先数再写会都以为自己排第一
  const position = store.queued().findIndex((x) => x.id === t.id) + 1;

  const current = store.listBatches().filter((b) => b.status === 'running').pop() || null;
  const { head, disk } = env.mainCodes();
  const expect = estimateCode({ current, mainCode: Math.max(head, disk) });

  let holder = lock.holder();
  let started = null, spawnedAt = null;
  if (!holder) {
    spawnedAt = new Date().toISOString();
    started = spawnExecutor();
    if (!started.ok) store.log(`拉起执行者失败：${started.out}`);
  }
  return { ticket: t, position, expect, holder, started, spawnedAt, current, warn };
}

// WMI 返回 0 只说明进程建出来了：执行者可能一起来就因脚本被改坏而退出。等它真拿到锁（或票据已被取走）才算拉起
export async function confirmExecutor({ store, lock, ticketId, since, timeoutMs = 20000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const h = lock.holder();
    if (h) return { ok: true, pid: h.pid };
    if (store.getTicket(ticketId)?.state !== 'queued') return { ok: true, pid: null };
    const crash = crashSince(store, since);
    if (crash) return { ok: false, why: crash };
    await sleep(500);
  }
  return { ok: false, why: crashSince(store, since) || `${Math.round(timeoutMs / 1000)} 秒内没看到执行者拿锁` };
}

function crashSince(store, since) {
  const lines = tail(store.executorLog, 40).split('\n').filter((l) => /执行者异常退出|执行者出错/.test(l));
  // 日志行开头有两种时间：执行者记的本地时间「2026-12-20 19:04:05」，崩溃兜底记的 ISO 时间
  const at = (l) => { const m = /^(\d{4}-\d{2}-\d{2})[ T]([\d:.]+Z?)/.exec(l); return m ? Date.parse(`${m[1]}T${m[2]}`) : NaN; };
  const hit = lines.find((l) => at(l) >= Date.parse(since) - 1000);
  return hit ? hit.slice(0, 300) : '';
}

export function formatRequest(r, script, cfg = {}) {
  const lines = [`已登记发版请求 ${r.ticket.id}`];
  lines.push(`  提交 ${short(r.ticket.commit)}（已在 main 里）`);
  lines.push(`  排在第 ${r.position} 条；预计由 ${r.expect} 号带上（期间有会话手工发版会往后顺延）`);
  if (r.holder) {
    const doing = r.current?.code ? `，正在出 ${r.current.code} 号` : r.current ? '，正在升号' : '';
    lines.push(`  执行者已在跑（PID ${r.holder.pid}${doing}），这条排在它后面，会合进下一版`);
  } else if (r.started?.ok && r.confirm?.ok) lines.push(`  已拉起执行者${r.confirm.pid ? `（PID ${r.confirm.pid}，已拿到锁）` : '（已取走这条请求）'}，它会合并队列里的请求、出包、拷包、排空闲重启`);
  else if (r.started?.ok) lines.push(`  ⚠ 执行者进程建出来了，但没确认它在干活：${r.confirm?.why || '原因不明'}。请求已在队列里；看 ${cfg.stateDir ? cfg.stateDir + '\\logs\\executor.log' : '执行者日志'}，修好后手动跑 node ${script} run`);
  else lines.push(`  ⚠ 执行者没拉起来：${r.started?.out || '原因不明'}。请求已在队列里，手动跑 node ${script} run 可以接着做`);
  if (r.ticket.noRestart) lines.push('  这一条要求不排空闲重启（同一版里所有请求都这样要求时才不排）');
  if (cfg.production === false) lines.push('  彩排：主目录不是正式服的程序目录，不排重启、不写正式重启日志，出包记录写在状态目录里');
  for (const w of r.warn) lines.push(`  提醒：${w}`);
  lines.push(`看进度：node ${script} status ${r.ticket.id}`);
  const running = r.holder || (r.started?.ok && r.confirm?.ok);
  lines.push(running ? '这条会话可以收尾了，不用等出包。' : '执行者没在干活：请求不会自己出去，先按上面的提示处理，再收尾。');
  return lines.join('\n');
}
