// 只读：发版队列里每条请求现在是什么状态。不带参数时另外附上 release-status.mjs 的全局现状（主干、各工作树出包、正式服、重启日志）。
import path from 'node:path';
import { existsSync } from 'node:fs';
import { runSync } from './run.mjs';
import { ticketView, PHASE_TEXT } from './decide.mjs';
import { tail, localTime } from './store.mjs';

const short = (sha) => String(sha || '').slice(0, 8);
const when = (iso) => (iso ? localTime(new Date(iso)).slice(5, 16) : '?');

function describeTicket(t, batch, ctx, { detail = false } = {}) {
  const queued = ctx.tickets.filter((x) => x.state === 'queued');
  const v = ticketView(t, batch, { liveCode: ctx.live, queuePos: queued.findIndex((x) => x.id === t.id) + 1 });
  const lines = [`${t.id}  ${when(t.createdAt)}  ${short(t.commit)}  ${v.text}`, `    「${t.title}」`];
  if (!detail) return lines;
  if (batch) {
    lines.push(`    所在一版：${batch.id}${batch.code ? `，${batch.code} 号` : ''}，合并了 ${batch.tickets.length} 条；标题「${batch.title}」`);
    if (batch.bumpCommit) lines.push(`    升号提交 ${short(batch.bumpCommit)}`);
    lines.push(`    日志：${ctx.store.batchLog(batch.id)}`);
    if (batch.status === 'failed') {
      const tl = batch.error?.tail || tail(batch.error?.log || ctx.store.batchLog(batch.id), 20);
      if (batch.error?.log) lines.push(`    失败步骤的日志：${batch.error.log}`);
      if (tl) lines.push('    日志尾部：', ...tl.split('\n').map((l) => '      ' + l.slice(0, 200)));
    }
    for (const h of (batch.history || []).slice(-6)) lines.push(`    · ${when(h.at)} ${h.msg.slice(0, 200)}`);
  }
  return lines;
}

function releaseStatus(repo, commit) {
  if (!existsSync(path.join(repo, 'scripts', 'release-status.mjs'))) return '（主目录里没有 scripts/release-status.mjs）';
  const r = runSync(process.execPath, [path.join(repo, 'scripts', 'release-status.mjs'), ...(commit ? [commit] : [])], { cwd: repo, timeoutMs: 60000 });
  return r.out;
}

export async function status({ cfg, env, store, lock, arg }) {
  const tickets = store.listTickets();
  const batches = new Map(store.listBatches().map((b) => [b.id, b]));
  const ctx = { tickets, store, live: await env.liveCode() };
  const holder = lock.holder();
  const current = [...batches.values()].filter((b) => b.status === 'running').pop();
  const out = [];
  out.push(`发版队列（状态目录 ${store.dir}）`);
  const doing = !current ? '' : current.waiting ? `；等待升号：${current.waiting.reason}${current.waiting.files?.length ? `（在等 ${current.waiting.files.join('、')} 被提交）` : ''}`
    : `；${current.code ? current.code + ' 号' : '未升号'}，当前步骤：${PHASE_TEXT[current.phase] || current.phase}`;
  if (!cfg.production) out.push('彩排：主目录不是正式服的程序目录，不排重启、不写正式重启日志');
  if (holder) out.push(`执行者在跑：PID ${holder.pid}，${when(holder.since)} 起${doing}`);
  else out.push('执行者没在跑（有请求登记时会自动拉起）');
  if (ctx.live) out.push(`正式服现在：${ctx.live}`);

  if (arg) {
    let hits = tickets.filter((t) => t.id === arg || t.id.startsWith(arg));
    let commit = null;
    if (!hits.length) {
      const r = runSync('git', ['-C', cfg.repo, 'rev-parse', '--verify', '--quiet', `${arg}^{commit}`]);
      if (r.code === 0) commit = r.out;
      if (commit) hits = tickets.filter((t) => t.commit === commit);
    }
    if (!hits.length && !commit) { out.push(`没找到票据或提交 ${arg}`); return out.join('\n'); }
    for (const t of hits) out.push('', ...describeTicket(t, batches.get(t.batchId), ctx, { detail: true }));
    if (commit) {
      // 没以这个提交登记过：看哪一版已经带上了它（升号提交包含它的、最早做完的那一版）
      if (!hits.length) {
        const carrier = [...batches.values()].filter((b) => b.bumpCommit && ['done', 'superseded'].includes(b.status) && !b.supersededBy?.folded)
          .find((b) => { try { return env.isAncestor(commit, b.bumpCommit); } catch { return false; } });
        out.push('', carrier ? `提交 ${short(commit)} 没单独登记过，${carrier.code} 号（${carrier.id}）已经带上了它${ctx.live >= carrier.code ? '，已上线' : ''}` : `提交 ${short(commit)} 没在发版队列里登记过`);
      }
      out.push('', '—— release-status.mjs ——', releaseStatus(cfg.repo, commit));
    }
    return out.join('\n');
  }

  const recent = tickets.filter((t) => t.state === 'queued' || Date.now() - new Date(t.createdAt).getTime() < 24 * 3600e3).slice(-20);
  out.push('', recent.length ? '最近 24 小时的请求：' : '最近 24 小时没有请求');
  for (const t of recent) out.push(...describeTicket(t, batches.get(t.batchId), ctx));
  const failed = [...batches.values()].filter((b) => b.status === 'failed' && !b.gaveUp && b.code && b.phase !== 'merging').pop();
  if (failed) out.push('', `${failed.code} 号失败在「${failed.error?.phase}」，下次执行者启动时会接着出（有新请求时并进下一版）；不想等新请求就跑 node scripts/release.mjs run`);
  out.push('', '—— release-status.mjs ——', releaseStatus(cfg.repo));
  return out.join('\n');
}
