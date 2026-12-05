// 会话操作（方案第六节）：全部路由到会话所属号的进程，先校验调用者拥有这个会话（台账，ownership.mjs）。
// 要线程在进程里加载着的方法：没加载就用和发消息同一份参数载进来（agents/codex/thread-setup.mjs）——
// 不带参数地 resume 一次，之后发消息那次带参数的 resume 会被 Codex 当成重新加入、参数全丢。
// 会让 Codex 开跑的操作（排队、压缩、审查、目标）走和发消息同一道闸：号的准入、额度、成员并发；开跑前登记线程主人，
// 那一轮由认领者（agents/codex/adopt.mjs）接住。

import { randomUUID } from 'node:crypto';
import * as codexHist from '../codex-history.mjs';
import * as codexProjects from '../codex-projects.mjs';
import * as pool from '../pool/index.mjs';
import { poolSettings, listAccounts } from '../pool/accounts.mjs';
import { reachable } from '../pool/router.mjs';
import { migrateThread } from '../pool/migrate.mjs';
import { messageOf } from '../runtime/client.mjs';
import { ownsThread, threadAccount, claimThread, setThreadAccount } from '../ownership.mjs';
import { threadSetup, threadPolicy } from '../agents/codex/thread-setup.mjs';
import { rememberOwner, installAdopter, reserveRun, reservedRuns } from '../agents/codex/adopt.mjs';
import { codexGenKey, runLimits } from '../agents/codex/gen.mjs';
import { getLiveGens } from '@bridge/core/runtime/gen.mjs';
import { billingUser, quotaBlock } from '@bridge/core/runtime/quota.mjs';
import { noteTurnStart } from '@bridge/core/users.mjs';

const err = (status, message, code) => Object.assign(new Error(message), { status, code });
const clampInt = (v, lo, hi, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const isNotLoaded = (e) => /not loaded|no such thread|thread .*not found|unknown thread/i.test(messageOf(e, ''));

// 会话的项目目录（这一轮的 cwd）：sidecar 记的项目，再过一遍这个身份的路径授权；不可用就退回身份的工作目录
function projectOf(ctx, conv) {
  const project = conv?.projectId ? codexProjects.getProject(ctx.codexProjects, conv.projectId) : null;
  if (!project) return { project: null, cwd: ctx.cwd };
  try { return { project, cwd: codexProjects.authorizeProjectPath(ctx, project.path) }; }
  catch { return { project, cwd: ctx.cwd }; }
}

/**
 * 调用者拥有的会话 → { sessionId, accountId, server, home, meta, project, cwd }。
 * use：这次操作会让 Codex 开跑——号要可用（同发消息的准入），否则抛错。
 */
export function threadOf(ctx, sessionId, { use = false } = {}) {
  const id = String(sessionId || '');
  if (!id || !ownsThread(ctx, id)) throw err(404, '没有这个会话');
  const meta = codexHist.readThreadMeta(id, ctx.codexHist) || {};
  const accountId = threadAccount(id) || pool.LOCAL_ID;
  const route = use ? pool.useThreadServer(ctx, { accountId }) : pool.serverForThread(ctx, { accountId });
  if (!route?.server) throw err(409, '这个会话所属的 Codex 账号已不可用，可以迁到别的号继续', 'account-gone');
  const conv = codexHist.loadConversation(id, ctx.codexHist, { home: null });
  return { sessionId: id, ...route, meta, ...projectOf(ctx, conv) };
}

// 用和发消息同一份参数载线程（已加载就不动）
async function ensureLoaded(ctx, t) {
  const s = t.server;
  if (s.loadedThreads.has(t.sessionId) || s.turns.has(t.sessionId)) return;
  const policy = threadPolicy(ctx, t.meta);
  const setup = await threadSetup(ctx, { cwd: t.cwd, server: s, tooling: t.meta.tooling || null, resume: true });
  await s.loadThread(t.sessionId, { cwd: t.cwd, sandbox: policy.sandbox, approvalPolicy: policy.approvalPolicy, model: t.meta.model || null, thread: setup });
}

// 会让 Codex 开跑的操作：额度（同发消息那道闸）、成员并发、登记线程主人（认领那一轮要它）
function admitRun(ctx, t) {
  const billTo = billingUser(ctx);
  if (billTo) {
    const block = quotaBlock(billTo);
    if (block) throw err(429, block.message || block.title || '额度用完了', 'quota');
  }
  // 这个会话正在跑时排进去的，是接在它后面跑，不多占并发
  const limit = runLimits(ctx, poolSettings()).maxPerKey;
  const here = !!t.server.activeTurnId(t.sessionId);
  if (limit && !here && getLiveGens(codexGenKey(ctx.key)).length + reservedRuns(ctx.key, t.sessionId) >= limit) throw err(409, '同时进行的 Codex 任务已达上限，请等其中一个完成', 'per-key');
  // 这个会话空着：这一下就会开跑，先占名额（认领开出 gen 时还回来）
  if (!here) reserveRun(ctx.key, t.sessionId);
  if (billTo) { try { noteTurnStart(billTo); } catch {} }
  const policy = threadPolicy(ctx, t.meta);
  installAdopter(t.server);
  rememberOwner(t.sessionId, { ctx, histDir: ctx.codexHist, project: t.project, cwd: t.cwd, approvalPolicy: policy.approvalPolicy, sandbox: policy.sandbox, accountId: t.accountId, home: t.home });
}

// 先直接调；报「线程没加载」就载进来再调一次
async function call(ctx, t, method, params, timeoutMs = 30_000) {
  try { return await t.server.request(method, params, timeoutMs); }
  catch (e) {
    if (!isNotLoaded(e)) throw e;
    await ensureLoaded(ctx, t);
    return t.server.request(method, params, timeoutMs);
  }
}

const running = (t) => t.server.activeTurnId(t.sessionId);
const idle = (t, what) => { if (running(t)) throw err(409, `这个会话还在跑，先停下再${what}`); };

/** 真实历史分页（来自 Codex，含工具 item）。cursor 原样回传。 */
export async function listTurns(ctx, { session, cursor = null, limit = 20, sort = 'desc' } = {}) {
  const t = threadOf(ctx, session);
  const r = await call(ctx, t, 'thread/turns/list', {
    threadId: t.sessionId, limit: clampInt(limit, 1, 50, 20), itemsView: 'full',
    sortDirection: sort === 'asc' ? 'asc' : 'desc', ...(cursor ? { cursor: String(cursor) } : {}),
  });
  return { turns: r?.data || [], nextCursor: r?.nextCursor || null, backwardsCursor: r?.backwardsCursor || null };
}

export async function listItems(ctx, { session, turnId = null, cursor = null, limit = 50 } = {}) {
  const t = threadOf(ctx, session);
  const r = await call(ctx, t, 'thread/items/list', {
    threadId: t.sessionId, limit: clampInt(limit, 1, 200, 50), ...(turnId ? { turnId: String(turnId) } : {}), ...(cursor ? { cursor } : {}),
  });
  return { items: r?.data || [], nextCursor: r?.nextCursor || null };
}

/** 分叉：同号、同项目的新会话；turnId 给了就只带到那一轮（含）。sidecar 记 parentId。 */
export async function fork(ctx, { session, turnId = null } = {}) {
  const t = threadOf(ctx, session);
  // 分叉出来的线程直接加载在进程里：参数与发消息同一份（动态工具随源线程继承，不重给），否则之后带参数的 resume 被忽略
  const policy = threadPolicy(ctx, t.meta);
  const setup = await threadSetup(ctx, { cwd: t.cwd, server: t.server, tooling: t.meta.tooling || null, resume: true });
  const { dynamicTools: _frozen, ...forkParams } = setup.params;
  let r;
  try {
    r = await call(ctx, t, 'thread/fork', {
      threadId: t.sessionId, excludeTurns: true, cwd: t.cwd, sandbox: policy.sandbox, approvalPolicy: policy.approvalPolicy,
      ...forkParams, ...(turnId ? { lastTurnId: String(turnId) } : {}),
    }, 60_000);
  } catch (e) { setup.onFailed(); throw e; }
  const id = r?.thread?.id;
  if (!id) { setup.onFailed(); throw err(502, 'Codex 没有返回新会话的 id'); }
  setup.onBound(id);
  t.server.loadedThreads.add(id);
  // 分叉出来的线程也记下它实际的沙箱档：不记的话之后换档不会在 turn/start 上覆盖
  t.server.noteThreadSandbox?.(id, policy.sandbox, r?.sandbox);
  claimThread(ctx, id, t.accountId);
  const parent = codexHist.loadConversation(t.sessionId, ctx.codexHist);
  codexHist.ensureConversation(id, ctx.codexHist, {
    projectId: parent?.projectId, projectName: parent?.projectName,
    titleHint: '分叉：' + (codexHist.listConversations(ctx.codexHist).find((c) => c.id === t.sessionId)?.title || ''),
    accountId: t.accountId, tooling: t.meta.tooling, parentId: t.sessionId, forkedFromTurnId: turnId || null,
  });
  // 整段分叉时把会话列表里的那几轮也带过去（只带到某一轮时历史以 thread/turns 为准）
  if (!turnId && parent?.messages?.length) codexHist.copyTurns(t.sessionId, id, ctx.codexHist);
  codexHist.updateThreadMeta(id, ctx.codexHist, { model: t.meta.model, effort: t.meta.effort, serviceTier: t.meta.serviceTier, sandbox: policy.sandbox, approvalPolicy: policy.approvalPolicy });
  return { sessionId: id, parentId: t.sessionId };
}

/** 回退到某一轮之前（不撤销文件改动）。sidecar 里的轮次按位置截掉。 */
export async function revert(ctx, { session, beforeTurnId } = {}) {
  const t = threadOf(ctx, session);
  if (!beforeTurnId) throw err(400, '缺少 beforeTurnId');
  idle(t, '回退');
  // sidecar 里只有带用户消息的轮（压缩、审查这类没有）：数这一轮之前有几个带用户消息的轮，截到那里
  let index = -1;
  let cursor = null;
  for (let seen = 0, page = 0; page < 20 && index < 0; page++) {
    const r = await call(ctx, t, 'thread/turns/list', { threadId: t.sessionId, limit: 50, sortDirection: 'asc', itemsView: 'full', ...(cursor ? { cursor } : {}) });
    for (const turn of r?.data || []) {
      if (turn?.id === beforeTurnId) { index = seen; break; }
      if ((turn?.items || []).some((it) => it?.type === 'userMessage')) seen += 1;
    }
    cursor = r?.nextCursor || null;
    if (!cursor) break;
  }
  if (index < 0) throw err(404, '这个会话里没有这一轮');
  await call(ctx, t, 'thread/revert', { threadId: t.sessionId, beforeTurnId: String(beforeTurnId) }, 60_000);
  codexHist.truncateTurns(t.sessionId, ctx.codexHist, index);
  return { ok: true, keptTurns: index, filesReverted: false };
}

/** 压缩上下文（耗一次模型调用）。 */
export async function compact(ctx, { session } = {}) {
  const t = threadOf(ctx, session, { use: true });
  idle(t, '压缩');
  admitRun(ctx, t);
  await ensureLoaded(ctx, t);
  await t.server.request('thread/compact/start', { threadId: t.sessionId }, 30_000);
  return { ok: true };
}

/** 插话：只在有在跑的轮时；内容并进当前轮。 */
export async function steer(ctx, { session, text } = {}) {
  const t = threadOf(ctx, session);
  const turnId = running(t);
  if (!turnId) throw err(409, '这个会话没有在跑的轮，直接发消息就行', 'not-running');
  const body = String(text || '').trim();
  if (!body) throw err(400, '插话内容是空的');
  const r = await t.server.request('turn/steer', { threadId: t.sessionId, expectedTurnId: turnId, input: [{ type: 'text', text: body.slice(0, 100_000) }] }, 30_000);
  return { ok: true, turnId: r?.turnId || turnId };
}

export async function rename(ctx, { session, name } = {}) {
  const t = threadOf(ctx, session);
  const title = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!title) throw err(400, '名字是空的');
  try { await call(ctx, t, 'thread/name/set', { threadId: t.sessionId, name: title }); } catch {}
  codexHist.setTitle(t.sessionId, ctx.codexHist, title);
  return { ok: true, title };
}

export async function archive(ctx, { session, archived = true } = {}) {
  const t = threadOf(ctx, session);
  if (archived) idle(t, '归档');
  try { await call(ctx, t, archived ? 'thread/archive' : 'thread/unarchive', { threadId: t.sessionId }); } catch (e) { if (!isNotLoaded(e)) throw e; }
  if (archived) t.server.loadedThreads.delete(t.sessionId);
  codexHist.setArchived(t.sessionId, ctx.codexHist, archived);
  return { ok: true, archived };
}

// ── 排队消息（Codex 在当前轮结束后自动接着跑；那一轮由 adopt.mjs 认领）─────────────────
const textInput = (text) => [{ type: 'text', text: String(text || '').slice(0, 100_000) }];

export async function queueList(ctx, { session } = {}) {
  const t = threadOf(ctx, session);
  const r = await call(ctx, t, 'thread/queue/list', { threadId: t.sessionId, limit: 50 });
  return { queue: r?.data || [] };
}
export async function queueAdd(ctx, { session, text } = {}) {
  const t = threadOf(ctx, session, { use: true });
  if (!String(text || '').trim()) throw err(400, '排队内容是空的');
  // 在跑的时候排进去，是这一轮结束后接着跑：同样算一轮，过同一道闸
  admitRun(ctx, t);
  await ensureLoaded(ctx, t);
  const r = await t.server.request('thread/queue/add', { threadId: t.sessionId, clientUserMessageId: randomUUID(), input: textInput(text) }, 30_000);
  // 线程空着的时候排进去也不会自己开跑：直接开始
  if (!running(t)) { try { await t.server.request('thread/queue/start', { threadId: t.sessionId }, 30_000); } catch {} }
  return { ok: true, result: r || null };
}
export async function queueUpdate(ctx, { session, id, text } = {}) {
  const t = threadOf(ctx, session);
  await call(ctx, t, 'thread/queue/update', { threadId: t.sessionId, queuedSubmissionId: String(id || ''), input: textInput(text) });
  return { ok: true };
}
export async function queueDelete(ctx, { session, id } = {}) {
  const t = threadOf(ctx, session);
  await call(ctx, t, 'thread/queue/delete', { threadId: t.sessionId, queuedSubmissionId: String(id || '') });
  return { ok: true };
}
export async function queueReorder(ctx, { session, ids } = {}) {
  const t = threadOf(ctx, session);
  await call(ctx, t, 'thread/queue/reorder', { threadId: t.sessionId, queuedSubmissionIds: (Array.isArray(ids) ? ids : []).map(String) });
  return { ok: true };
}

// ── 目标：无人时 Codex 会自己续跑、耗额度——只给管理员，且设置里打开才行 ─────────────────
function goalsAllowed(ctx) {
  if (ctx?.kind !== 'admin') throw err(403, '只有管理员能设目标');
  if (!poolSettings().goalsEnabled) throw err(403, '目标功能没开（设置 › Codex › 目标）', 'goals-off');
}
export async function goalSet(ctx, { session, objective, tokenBudget = null } = {}) {
  goalsAllowed(ctx);
  const t = threadOf(ctx, session, { use: true });
  admitRun(ctx, t);
  const r = await call(ctx, t, 'thread/goal/set', {
    threadId: t.sessionId, objective: String(objective || '').slice(0, 4000), origin: 'user',
    ...(tokenBudget != null ? { tokenBudget: clampInt(tokenBudget, 1000, 50_000_000, null) } : {}),
  });
  return { ok: true, goal: r?.goal || null };
}
export async function goalClear(ctx, { session } = {}) {
  const t = threadOf(ctx, session);
  await call(ctx, t, 'thread/goal/clear', { threadId: t.sessionId });
  return { ok: true };
}

/** 代码审查（inline）：跑完一轮审查再回结果（审查是一轮完整的模型调用，可能要几分钟）。 */
export async function review(ctx, { session, target = { type: 'uncommittedChanges' } } = {}) {
  const t = threadOf(ctx, session, { use: true });
  idle(t, '审查');
  const allowed = ['uncommittedChanges', 'baseBranch', 'commit', 'custom'];
  if (!target || !allowed.includes(target.type)) throw err(400, '审查目标不对');
  admitRun(ctx, t);
  await ensureLoaded(ctx, t);
  const done = new Promise((resolve) => {
    let review = null;
    const off = t.server.subscribeThread(t.sessionId, (method, params) => {
      const item = params?.item;
      if (method === 'item/completed' && item?.type === 'exitedReviewMode') review = item.review ?? item;
      if (method === 'turn/completed') { off(); clearTimeout(timer); resolve({ review, status: params?.turn?.status || 'completed' }); }
    });
    const timer = setTimeout(() => { off(); resolve({ review, status: 'timeout' }); }, 15 * 60_000);
    timer.unref?.();
  });
  await t.server.request('review/start', { threadId: t.sessionId, target, delivery: 'inline' }, 30_000);
  return done;
}

/** 在线程的环境里跑一条 shell 命令（只给管理员；Windows 上是 PowerShell）。 */
export async function shell(ctx, { session, command, timeoutMs = 60_000 } = {}) {
  if (ctx?.kind !== 'admin') throw err(403, '只有管理员能在 Codex 线程里直接跑命令');
  const t = threadOf(ctx, session, { use: true });
  const cmd = String(command || '').trim();
  if (!cmd) throw err(400, '命令是空的');
  await ensureLoaded(ctx, t);
  const ms = clampInt(timeoutMs, 1000, 600_000, 60_000);
  return t.server.request('thread/shellCommand', { threadId: t.sessionId, command: cmd, timeoutMs: ms }, ms + 15_000);
}

/**
 * 把自己的会话迁到另一个号（所属号撞线 / 停用 / 被删 / 取消共享时「换号继续」）。成员只能迁到他够得着的号；
 * 源号够不着也照迁（记录从源 home 或 orphans 里取），这正是要迁走的情形。模型中心的会话不能换到 ChatGPT 号上。
 */
export async function migrate(ctx, { session, toAccount } = {}) {
  const id = String(session || '');
  if (!id || !ownsThread(ctx, id)) throw err(404, '没有这个会话');
  const fromId = threadAccount(id) || pool.LOCAL_ID;
  const toId = String(toAccount || '');
  if (fromId === 'hub' || toId === 'hub') throw err(400, '模型中心的会话和 ChatGPT 号之间不能互迁');
  if (ctx?.kind !== 'admin' && !reachable(ctx, listAccounts()).some((a) => a.id === toId)) throw err(403, '这个 Codex 账号没有共享给你', 'not-shared');
  return migrateThread({ threadId: id, fromId, toId, onCopied: () => setThreadAccount(ctx, id, toId) });
}
