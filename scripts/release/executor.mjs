// 发版执行者：持锁、一次取走队列里全部请求合成一版，升号 → 出包 → 构建网页端 → 拷包 → 排空闲重启，串行做完；
// 队列空了就退出。对外界的动作全经 env（real-env.mjs），这里只管顺序、判断和记账。
// 所有重试都有退避和总时限：执行者占着锁空转，之后的登记就全都出不去。
import { mergeTickets } from './merge.mjs';
import { planResume, copyGuard, STEP_TEXT } from './decide.mjs';
import { tail } from './store.mjs';

export class StepError extends Error {
  // final：自动重做也不会好（例如核实不了带上本版的那一包），落成失败后不再自动续做，等人看
  constructor(phase, message, { log, final = false } = {}) { super(message); this.phase = phase; this.log = log; this.final = final; }
}

export const DEFAULT_LIMITS = {
  waitBaseMs: 20000,          // 等别人提交（主目录手工升号没提交、挡路的文件、main 没签出）：第一次等多久
  waitMaxMs: 5 * 60000,       // 退避到最长一次等多久
  waitTotalMs: 3 * 3600e3,    // 这类等待的总时限，到了才判失败
  notFfTries: 6,              // main 一直被推进、快进不了的连续次数上限，超过就按「等待」退避
  notFfWaitMs: 3000,
  errorTries: 3,              // 升号阶段出错（git 失败、出包工作树坏了）连续几次就判失败
  errorBaseMs: 5000,
  maxRequeues: 3,             // 执行者升号途中被杀、请求放回队列的次数上限
  batchesPerRound: 20,        // 一次拿锁最多处理几版
  failBackoffMs: 10000,       // 一版失败后，处理下一版前先歇一会
  maxRounds: 6,               // 放锁后又来新请求、重新拿锁的轮数上限
  lifetimeMs: 6 * 3600e3,     // 执行者寿命：到了就不再开新的一版，放锁退出（下一条请求会再拉起执行者）
};

const short = (sha) => String(sha || '').slice(0, 8);
const lastLines = (s, n = 6) => String(s || '').split(/\r?\n/).filter((l) => l.trim()).slice(-n).join(' | ');
const backoff = (n, base, max) => Math.min(max, base * 2 ** Math.max(0, n - 1));

function note(ctx, batch, msg) {
  ctx.store.log(msg, batch?.id);
  if (batch) {
    batch.history = [...(batch.history || []), { at: ctx.env.now().toISOString(), msg }].slice(-60);
    ctx.store.saveBatch(batch);
  }
}

function setTickets(ctx, batch, state, extra = {}) {
  for (const id of batch.tickets) {
    const t = ctx.store.getTicket(id);
    if (!t) continue;
    Object.assign(t, { state, batchId: batch.id, updatedAt: ctx.env.now().toISOString() }, extra);
    ctx.store.saveTicket(t);
  }
}

const ticketsOf = (ctx, batch) => batch.tickets.map((id) => ctx.store.getTicket(id)).filter(Boolean);

export function commitMessage(batch, tickets) {
  const lines = [`v${batch.name} / ${batch.code}：${batch.title}`, '', `发版队列 ${batch.id} 合并 ${tickets.length} 条请求：`];
  for (const t of tickets) lines.push(`- ${t.id} ${short(t.commit)} ${t.title}`);
  return lines.join('\n') + '\n';
}

function applyMerge(ctx, batch, tickets) {
  const m = mergeTickets(tickets);
  Object.assign(batch, {
    tickets: tickets.map((t) => t.id), commits: tickets.map((t) => t.commit),
    title: m.title, notes: m.notes, titleEn: m.titleEn, notesEn: m.notesEn,
    noRestart: !!ctx.cfg?.noRestart || tickets.every((t) => t.noRestart),
  });
  return m.warnings;
}

// 主目录里各包的号，外加同号那包是不是就是这一版出的（续跑时上次已经拷过）
async function guardFacts(ctx, batch) {
  const apks = ctx.env.mainApks();
  const same = apks.find((a) => a.code === batch.code);
  const sameCodeIsOurs = !!(same && batch.apk?.sha256 && (await ctx.env.sha256(same.file)) === batch.apk.sha256);
  return { mainCodes: apks.map((a) => a.code), sameCodeIsOurs };
}

async function guard(ctx, batch) {
  return copyGuard({ code: batch.code, ...(await guardFacts(ctx, batch)) });
}

// 认定「已被 by 号带上」之前先核实那一包真的含本版的提交；核实不了就落成需要人看的失败，不拷、不排重启
function superseded(ctx, batch, by, reason) {
  const c = ctx.env.carrierContains(by, batch.commits);
  if (!c.ok) {
    throw new StepError('deploy', `${reason}，但${c.ok === false ? `那一包（提交 ${c.via}）不含本版的提交` : '查不到那一包是从哪个提交出的'}：没拷、没排重启，需要人看`, { final: true });
  }
  batch.status = 'superseded';
  batch.supersededBy = { code: by, reason, via: c.via };
  setTickets(ctx, batch, 'carried', { carriedBy: by });
  note(ctx, batch, `${batch.code} 号不再拷贝、不另排重启：${reason}（${by} 号的提交 ${short(c.via)} 已含本版提交）`);
  try { ctx.env.noteRestart(batch.code, `${batch.code} 号由 ${by} 号带上（发版队列 ${batch.id}）`); } catch {}
}

function fail(ctx, batch, e) {
  const phase = e instanceof StepError ? e.phase : 'internal';
  batch.status = 'failed';
  delete batch.waiting;
  // 升号提交没进 main 就失败的，号没占上：别让状态里显示成「某号没出成」
  if (batch.phase === 'merging') { delete batch.code; delete batch.name; delete batch.bumpCommit; }
  batch.error = { phase, message: e.message, log: e.log || ctx.store.batchLog(batch.id), tail: e.log ? tail(e.log, 25) : '', at: ctx.env.now().toISOString() };
  if (phase === 'internal') batch.error.stack = String(e.stack || '');
  if (e.final) batch.gaveUp = true;
  setTickets(ctx, batch, 'failed');
  note(ctx, batch, `失败（${STEP_TEXT[phase] || phase}）：${e.message}`);
}

// 记下正在跑的子进程：执行者被杀后，下一个执行者先按 PID + 创建时间把它收掉，免得两包在同一棵树里同时出
function trackChild(ctx, batch, step) {
  return (pid) => {
    const pidStart = ctx.env.startTime(pid);
    batch.child = { step, pid, pidStart };
    if (!pidStart) note(ctx, batch, `取不到${step}进程 ${pid} 的创建时间：执行者中断后不会去结束它`);
    ctx.store.saveBatch(batch);
  };
}

// 升号之前新来的请求并进这一版（号还没占，合进来不多花一次出包）
function absorbQueued(ctx, batch) {
  const q = ctx.store.queued();
  if (!q.length) return;
  const all = [...ticketsOf(ctx, batch), ...q];
  for (const w of applyMerge(ctx, batch, all)) note(ctx, batch, w);
  setTickets(ctx, batch, 'batched');
  note(ctx, batch, `升号前又来 ${q.length} 条请求，并进这一版：标题「${batch.title}」`);
}

// 升号并快进 main。三类状况分开处理：
// · 等别人：主目录没签出 main、主目录有没提交的升号、快进被挡路的文件或 index.lock 拦下——等别人提交就会消失，
//   请求留在这一版里长时间退避重试（waitTotalMs），status 里写明在等什么；
// · main 被推进：按新的 main 重新升号，连续太多次就按「等别人」退避；
// · 出错：git 失败、出包工作树坏了等，连续 errorTries 次判失败（这一版没占号，请求标失败）。
async function stepBump(ctx, batch) {
  const { env, limits } = ctx;
  const t0 = env.now().getTime();
  let waits = 0, errors = 0, notFf = 0;
  for (;;) {
    absorbQueued(ctx, batch);
    let wait = null;
    try {
      if (!env.mainBranchCheckedOut()) wait = { reason: '主目录现在签出的不是 main 分支', files: [] };
      else {
        const tip = env.mainTip();
        const missing = batch.commits.filter((c) => !env.isAncestor(c, tip));
        if (missing.length) throw new StepError('bump', `请求的提交不在 main 里：${missing.map(short).join('、')}`);
        const { head, disk } = env.mainCodes(tip);
        if (disk !== head) wait = { reason: `主目录的 versions.mjs 是 ${disk}、main 是 ${head}：有会话手工升了号还没提交`, files: ['src/config/versions.mjs'] };
        else {
          env.prepareWorktree(tip);
          const r = env.bump({ expect: head, title: batch.title, notes: batch.notes, titleEn: batch.titleEn, notesEn: batch.notesEn, batchId: batch.id });
          if (!r.ok && !r.mismatch) throw new StepError('bump', `bump-version.mjs 没成功：${lastLines(r.out)}`);
          if (r.ok) {
            Object.assign(batch, { code: r.code, name: r.name, baseCommit: tip });
            const c = env.commitBump({ message: commitMessage(batch, ticketsOf(ctx, batch)), batchId: batch.id });
            if (!c.ok) throw new StepError('bump', `提交升号失败：${lastLines(c.out)}`);
            batch.bumpCommit = c.sha;
            ctx.store.saveBatch(batch);
            const f = env.ffMain(c.sha);
            if (f.ok) {
              batch.phase = 'bumped';
              delete batch.waiting;
              note(ctx, batch, `升到 ${r.code} 号（${r.name}），提交 ${short(c.sha)}（${c.files.join('、')}）已快进进 main`);
              return;
            }
            delete batch.code; delete batch.name; delete batch.bumpCommit;
            ctx.store.saveBatch(batch);
            if (f.reason === 'dirty' || f.reason === 'locked') wait = { reason: `快进 main 被主目录里没提交的文件挡住`, files: f.files };
            else if (f.reason !== 'not-ff') throw new Error(`快进 main 失败：${lastLines(f.out)}`);
          }
          if (!wait) {
            // 升号断言没过或快进不了：main 刚被别人推进，按新的 main 重来
            notFf++;
            note(ctx, batch, `main 刚被别人推进（第 ${notFf} 次），按新的 main 重新升号`);
            if (notFf <= limits.notFfTries) { await env.sleep(limits.notFfWaitMs); continue; }
            wait = { reason: 'main 一直在被推进，快进追不上', files: [] };
          }
        }
      }
      errors = 0;
    } catch (e) {
      if (e instanceof StepError) throw e;
      errors++;
      note(ctx, batch, `升号出错（第 ${errors} 次）：${e.message}`);
      if (errors >= limits.errorTries) throw new StepError('bump', `升号连续 ${errors} 次出错，最后一次：${e.message}`);
      await env.sleep(backoff(errors, limits.errorBaseMs, limits.waitMaxMs));
      continue;
    }
    waits++;
    const waited = env.now().getTime() - t0;
    if (waited >= limits.waitTotalMs) throw new StepError('bump', `等了 ${Math.round(waited / 60000)} 分钟仍是：${wait.reason}${wait.files.length ? `（${wait.files.join('、')}）` : ''}`);
    const ms = backoff(waits, limits.waitBaseMs, limits.waitMaxMs);
    const changed = batch.waiting?.reason !== wait.reason || String(batch.waiting?.files) !== String(wait.files);
    batch.waiting = { ...wait, since: batch.waiting && !changed ? batch.waiting.since : env.now().toISOString(), next: new Date(env.now().getTime() + ms).toISOString() };
    if (changed) note(ctx, batch, `等待：${wait.reason}${wait.files.length ? `（${wait.files.join('、')}）` : ''}；退避重试，总时限 ${Math.round(limits.waitTotalMs / 60000)} 分钟`);
    else ctx.store.saveBatch(batch);
    await env.sleep(ms);
  }
}

// 出包和构建网页端都在出包工作树里做：前后各看一眼 reflog 和 HEAD，中途被动过就作废
async function inWorktree(ctx, batch, step, run) {
  const { env } = ctx;
  const before = env.snapshot();
  if (before.head !== batch.bumpCommit) throw new StepError('tamper', `出包工作树的 HEAD 是 ${short(before.head)}，不是升号提交 ${short(batch.bumpCommit)}`);
  const r = await run();
  batch.child = null;
  const after = env.snapshot();
  if (after.reflog !== before.reflog || after.head !== batch.bumpCommit || after.dirty) {
    throw new StepError('tamper', `${step}期间出包工作树被动过（之前：${before.reflog}；之后：${after.reflog}${after.dirty ? '；还有未提交改动' : ''}），这一包作废`);
  }
  return r;
}

const guardReason = (g, prefix = '') => (g.reason === 'higher' ? `${prefix}主目录已有更高的 ${g.by} 号包` : `${prefix}主目录已有别的会话出的 ${g.by} 号包`);

async function stepBuild(ctx, batch) {
  const { env, store } = ctx;
  const g = await guard(ctx, batch);
  if (!g.ok) return superseded(ctx, batch, g.by, guardReason(g));
  const n = (batch.attempts.build || 0) + 1;
  batch.attempts.build = n;
  const log = store.stepLog(batch.id, `build-apk-${n}`);
  try { env.prepareWorktree(batch.bumpCommit); } catch (e) { throw new StepError('build', `签出出包工作树失败：${e.message}`); }
  const startedAt = env.now().toISOString();
  batch.build = { startedAt, log };
  note(ctx, batch, `开始出 ${batch.code} 号包（第 ${n} 次），日志 ${log}`);
  const r = await inWorktree(ctx, batch, '出包', async () => {
    const res = await env.buildApk({ code: batch.code, logFile: log, onSpawn: trackChild(ctx, batch, '出包') });
    const reaped = await env.reapGradle(startedAt);
    if (reaped.length) note(ctx, batch, `收这次出包留下的 Gradle 守护进程：${reaped.join('、')}`);
    return res;
  }).catch((e) => { if (e instanceof StepError) e.log = e.log || log; throw e; });
  if (!r.ok) throw new StepError('build', r.why, { log });
  batch.apk = { path: r.apk, sha256: r.sha256 };
  batch.phase = 'built';
  note(ctx, batch, `${batch.code} 号包出好了：${r.apk}（sha256 ${r.sha256.slice(0, 12)}…）`);
}

async function stepWeb(ctx, batch) {
  const { env, store } = ctx;
  const n = (batch.attempts.web || 0) + 1;
  batch.attempts.web = n;
  const log = store.stepLog(batch.id, `web-${n}`);
  note(ctx, batch, `在出包工作树里构建网页端（第 ${n} 次），日志 ${log}`);
  const r = await inWorktree(ctx, batch, '构建网页端', () => env.buildWeb({ logFile: log, onSpawn: trackChild(ctx, batch, '构建网页端') }))
    .catch((e) => { if (e instanceof StepError) e.log = e.log || log; throw e; });
  if (!r.ok) throw new StepError('web', r.why, { log });
  batch.phase = 'web-built';
  note(ctx, batch, '网页端构建好了');
}

async function stepDeploy(ctx, batch) {
  const { env } = ctx;
  batch.attempts.deploy = (batch.attempts.deploy || 0) + 1;
  // 每拷一样之前都重看一次：出包要几分钟，这期间别的会话可能已经放进了更高号
  const check = async () => {
    const g = await guard(ctx, batch);
    if (!g.ok) superseded(ctx, batch, g.by, guardReason(g, '拷贝前发现'));
    return g.ok;
  };
  if (!(await check())) return;
  try {
    env.copyApkVersioned(batch.code, batch.apk.path);
    if (!(await check())) return;
    env.copyApkGeneric(batch.apk.path);
  } catch (e) { throw new StepError('deploy', `拷 apk 失败：${e.message}`); }
  if (!(await check())) return;
  const w = env.copyWeb();
  if (!w.ok) throw new StepError('deploy', `网页端拷进主目录失败（robocopy ${w.code}）：${lastLines(w.out)}`);
  batch.phase = 'deployed';
  if (w.skipped) { batch.webSkipped = w.skipped; note(ctx, batch, `${batch.code} 号 apk 已拷进主目录；网页端没拷：${w.skipped}`); return; }
  const summary = String(w.out || '').split(/\r?\n/).filter((l) => /^\s*(文件|Files)\s*:/.test(l)).join(' ').replace(/\s+/g, ' ').trim();
  note(ctx, batch, `${batch.code} 号 apk 与网页端已拷进主目录${summary ? `（robocopy ${summary}）` : ''}`);
}

function finish(ctx, batch, restart, msg) {
  batch.restart = { ...restart, at: ctx.env.now().toISOString() };
  batch.phase = 'done';
  batch.status = 'done';
  batch.finishedAt = ctx.env.now().toISOString();
  setTickets(ctx, batch, 'shipped', { code: batch.code });
  note(ctx, batch, msg);
}

async function stepRestart(ctx, batch) {
  const { env } = ctx;
  batch.attempts.restart = (batch.attempts.restart || 0) + 1;
  const g = await guard(ctx, batch);
  if (!g.ok && g.reason === 'higher') return superseded(ctx, batch, g.by, `主目录已有更高的 ${g.by} 号包，由它排重启`);
  if (batch.noRestart) return finish(ctx, batch, { skipped: '登记时要求不排重启' }, `${batch.code} 号这一版完成（登记时要求不排重启，需要时手动排）`);
  const r = env.scheduleRestart(batch.code);
  if (r.skipped) return finish(ctx, batch, { skipped: r.skipped }, `${batch.code} 号这一版完成（${r.skipped}）`);
  if (!r.ok) throw new StepError('restart', `idle-restart.ps1 -Schedule 没成功：${lastLines(r.out)}`);
  if (r.waiting) env.noteRestart(batch.code, `${batch.code} 号搭 ${r.waiting} 上线（发版队列 ${batch.id}）`);
  finish(ctx, batch, { scheduled: r.scheduled, waiting: r.waiting },
    r.scheduled ? `已排空闲重启 ${r.scheduled}，${batch.code} 号这一版完成` : `已有 ${r.waiting} 在等，${batch.code} 号搭它上线，这一版完成`);
}

async function advance(ctx, batch) {
  const steps = { bumped: stepBuild, built: stepWeb, 'web-built': stepDeploy, deployed: stepRestart };
  while (batch.status === 'running') {
    const step = steps[batch.phase];
    if (!step) throw new StepError('internal', `不认识的阶段 ${batch.phase}`);
    await step(ctx, batch);
    ctx.store.saveBatch(batch);
  }
}

async function runBatch(ctx, tickets) {
  const { env, store } = ctx;
  const batch = { id: store.newId('b'), createdAt: env.now().toISOString(), status: 'running', phase: 'merging', tickets: [], commits: [],
    attempts: { bump: 0, build: 0, web: 0, deploy: 0, restart: 0 }, history: [] };
  const warnings = applyMerge(ctx, batch, tickets);
  store.saveBatch(batch);
  setTickets(ctx, batch, 'batched');
  note(ctx, batch, `合并 ${tickets.length} 条请求（${batch.tickets.join('、')}）：标题「${batch.title}」`);
  for (const w of warnings) note(ctx, batch, w);
  try {
    await stepBump(ctx, batch);
    await advance(ctx, batch);
  } catch (e) { fail(ctx, batch, e); }
  return batch;
}

// 没做完、可能还要接着做的：在跑（执行者被杀）或升了号之后某一步失败。升号前就失败的没占号，不再碰
const unfinished = (b) => !b.gaveUp && (b.status === 'running' || (b.status === 'failed' && b.phase !== 'merging'));

// 处理上次没做完的版本：接着做、并进下一版、放回队列或认定已被更高号带上
async function settle(ctx, { allowContinue }) {
  const { env, store, limits } = ctx;
  const open = store.listBatches().filter(unfinished);
  if (!open.length) return 'none';
  const last = open[open.length - 1];
  for (const b of open.slice(0, -1)) {
    b.status = 'superseded';
    b.supersededBy = { code: last.code, reason: '后面已有更新的一版', folded: true };
    setTickets(ctx, b, 'failed');
    note(ctx, b, '后面已有更新的一版，这一版不再续出');
  }
  if (last.child?.pid) {
    const k = await env.killIfSame(last.child.pid, last.child.pidStart);
    note(ctx, last, `上个执行者留下的${last.child.step}进程 ${last.child.pid}：${k}${k === 'no-start-time' ? '（没记下创建时间，不敢结束，留给人看）' : ''}`);
    last.child = null;
  }
  const facts = {
    bumpInMain: !!last.bumpCommit && env.isAncestor(last.bumpCommit, env.mainTip()),
    ...(last.code ? await guardFacts(ctx, last) : { mainCodes: [], sameCodeIsOurs: false }),
    hasQueued: store.queued().length > 0,
    allowContinue,
  };
  const plan = planResume(last, facts);
  if (plan.action === 'none') return plan.action;
  note(ctx, last, `上次没做完的一版（${last.code ? last.code + ' 号' : '未升号'}，${last.status}）：${plan.reason}`);
  try {
    if (plan.action === 'requeue') {
      last.status = 'abandoned';
      // 一次次在升号途中被杀的请求不再无限放回去
      for (const t of ticketsOf(ctx, last)) {
        const n = (t.requeues || 0) + 1;
        Object.assign(t, { requeues: n, state: n > limits.maxRequeues ? 'failed' : 'queued', updatedAt: env.now().toISOString() });
        if (n > limits.maxRequeues) t.failReason = `执行者在升号途中中断了 ${n} 次`;
        store.saveTicket(t);
      }
    } else if (plan.action === 'superseded') {
      superseded(ctx, last, plan.by, plan.reason);
    } else if (plan.action === 'fold') {
      last.status = 'superseded';
      last.supersededBy = { folded: true, reason: plan.reason };
      setTickets(ctx, last, 'queued', { foldedFrom: last.id });
    } else if (plan.action === 'give-up') {
      last.gaveUp = true;
      last.status = 'failed';
      const step = { bumped: 'build', built: 'web', 'web-built': 'deploy', deployed: 'restart' }[last.phase] || 'internal';
      last.error = last.error || { phase: step, message: '执行者在这一步中断', at: env.now().toISOString() };
      last.error.message = `${last.error.message}；${plan.reason}，不再自动重做`;
      setTickets(ctx, last, 'failed');
    } else if (plan.action === 'continue') {
      if (plan.setPhase) last.phase = plan.setPhase;
      last.status = 'running';
      delete last.error;
      setTickets(ctx, last, 'batched');
      store.saveBatch(last);
      await advance(ctx, last);
    }
  } catch (e) { fail(ctx, last, e); }
  store.saveBatch(last);
  return plan.action;
}

export async function runExecutor({ env, store, lock, cfg = {}, limits = {}, allowContinue = true }) {
  const ctx = { env, store, cfg, limits: { ...DEFAULT_LIMITS, ...limits } };
  const born = env.now().getTime();
  const old = () => env.now().getTime() - born >= ctx.limits.lifetimeMs;
  let batches = 0, resumed = 0;
  for (let round = 0; round < ctx.limits.maxRounds; round++) {
    const got = lock.acquire();
    if (!got.ok) {
      store.log(`已有执行者在跑（PID ${got.holder?.pid ?? '?'}），这次不接手`);
      return { held: true, batches, resumed };
    }
    try {
      store.log(`执行者拿到锁（PID ${process.pid}）`);
      if ((await settle(ctx, { allowContinue: allowContinue && round === 0 })) === 'continue') resumed++;
      for (let n = 0; n < ctx.limits.batchesPerRound; n++) {
        if (n > 0) await settle(ctx, { allowContinue: false });
        const q = store.queued();
        if (!q.length) break;
        if (old()) { store.log('执行者到了寿命上限，不再开新的一版'); break; }
        const b = await runBatch(ctx, q);
        batches++;
        if (b.status === 'failed') await env.sleep(ctx.limits.failBackoffMs);
      }
    } catch (e) {
      store.log(`执行者出错：${e.stack || e}`);
      await env.sleep(backoff(round + 1, ctx.limits.errorBaseMs, ctx.limits.waitMaxMs));
    } finally { lock.release(); }
    // 放锁之后再看一眼：放锁前一刻登记的请求，登记方当时看到锁还在，不会另拉执行者
    if (!store.queued().length) { store.log('队列空了，执行者退出'); return { held: false, batches, resumed }; }
    if (old()) break;
    store.log('放锁后发现新请求，重新拿锁接着做');
  }
  store.log('执行者到了轮数或寿命上限，退出；队列里剩下的请求等下一条登记时再拉起执行者处理（或手动 run）');
  return { held: false, batches, resumed };
}
