import { interruptFor, waitForStep, withQueueItem } from './queue-delivery.mjs';
// 会话操作（方案第六节）：全部路由到会话所属号的进程，先校验调用者拥有这个会话（台账，ownership.mjs）。
// 要线程在进程里加载着的方法：没加载就用和发消息同一份参数载进来（agents/codex/thread-setup.mjs）——
// 不带参数地 resume 一次，之后发消息那次带参数的 resume 会被 Codex 当成重新加入、参数全丢。
// 会让 Codex 开跑的操作（排队、压缩、审查、目标）走和发消息同一道闸：号的准入、额度、成员并发；开跑前登记线程主人，
// 那一轮由认领者（agents/codex/adopt.mjs）接住。

import { markAgentCalls } from '../ext-agents/ledger.mjs';
import { filterAttachmentPaths } from '@bridge/core/runtime/attachment-guard.mjs';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { followupContent, imageAttachments, inputText, unpackQueued } from '../agents/codex/followup.mjs';
import { joinsPrevious } from '../agents/codex/continue-text.mjs';
import { randomUUID } from 'node:crypto';
import * as codexHist from '../codex-history.mjs';
import { chatWorkspace, PROJECTLESS } from '../projectless.mjs';
import * as codexProjects from '../codex-projects.mjs';
import * as pool from '../pool/index.mjs';
import { poolSettings, listAccounts } from '../pool/accounts.mjs';
import { reachable } from '../pool/router.mjs';
import { migrateThread, migrationSettled } from '../pool/migrate.mjs';
import { messageOf } from '../runtime/client.mjs';
import { ownsThread, threadAccount, claimThread, setThreadAccount } from '../ownership.mjs';
import { threadSetup, threadPolicy } from '../agents/codex/thread-setup.mjs';
import { paysSelfAt, placeTurn, reachWhy, refuseSeat, settleHub, staysPut, turnSeat } from '../member/place.mjs';
import { seatOf, seatServer } from '../member/seats.mjs';
import { HUB_ID, hubServices, serviceTag, resolveHubModel } from '../hub/provider.mjs';
import { codexEfforts } from '../hub/catalog.mjs';
import { cachedModels, clampTurn } from '../models/catalog.mjs';
import { normSpeed } from '../models/speed.mjs';
import { CODEX_MODEL_DEFAULT } from '@bridge/core/config/capabilities.mjs';
import { moveTo, relocation } from '../agents/codex/switch.mjs';
import {
  rememberOwner, installAdopter, notePass, dropPass, reserveRun, reservedRuns, noteUserQueued, hasUserQueued, forgetUserQueuedById, forgetUserQueued,
} from '../agents/codex/adopt.mjs';
import { codexGenKey, runLimits } from '../agents/codex/gen.mjs';
import { getLiveGens, findGenBySession, genEmit } from '@bridge/core/runtime/gen.mjs';
import { billingUser, quotaBlock } from '@bridge/core/runtime/quota.mjs';
import { noteTurnStart } from '@bridge/core/users.mjs';
import { busPublish } from '@bridge/core/runtime/bus.mjs';

const err = (status, message, code) => Object.assign(new Error(message), { status, code });
const clampInt = (v, lo, hi, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const isNotLoaded = (e) => /not loaded|no such thread|thread .*not found|unknown thread/i.test(messageOf(e, ''));

// 会话的项目目录（这一轮的 cwd）：sidecar 记的项目，再过一遍这个身份的路径授权；不可用就退回身份的工作目录
function projectOf(ctx, conv) {
  if (conv?.projectId === PROJECTLESS) {
    const project = chatWorkspace(ctx, conv);
    return { project, cwd: project.path };
  }
  const project = conv?.projectId ? codexProjects.getProject(ctx.codexProjects, conv.projectId) : null;
  if (conv?.projectId === 'desktop-missing') throw err(409, '原工作空间不可用，请恢复原目录后重新同步');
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

/** 会让 Codex 开跑的操作：同发消息一样，先把会话放到此刻该用的那个号上（正在跑的不动）。 */
async function readyThread(ctx, session) {
  const id = String(session || '');
  if (!boxed(ctx) && ownsThread(ctx, id)) {
    await migrationSettled(id);
    const fromId = threadAccount(id) || pool.LOCAL_ID, meta = codexHist.readThreadMeta(id, ctx.codexHist) || {}, gen = findGenBySession(codexGenKey(ctx.key), id);
    const server = pool.serverForThread(ctx, { accountId: fromId })?.server, busy = (gen && !gen.done) || server?.activeTurnId(id) || server?.holds?.has(id);
    const go = busy ? null : relocation(ctx, { threadId: id, fromId, model: meta.model || null, desktop: meta.desktop });
    if (go && await moveTo(ctx, { threadId: id, fromId, toId: go.to })) busPublish(ctx.key, { type: 'codex.config', sessionId: id, accountId: go.to });
  }
  if (boxed(ctx) && ownsThread(ctx, id)) {
    const fromId = threadAccount(id) || pool.LOCAL_ID, seat = seatOf(ctx, fromId);
    if (fromId === HUB_ID) await settleHub(ctx, id);
    else if (!(seat && (seatServer(seat).activeTurnId(id) || seatServer(seat).holds?.has(id)))) await placeTurn(ctx, { threadId: id, fromId, model: codexHist.readThreadMeta(id, ctx.codexHist)?.model || null });
  }
  return threadOf(ctx, id, { use: true });
}

// 用和发消息同一份参数载线程（已加载就不动）
async function ensureLoaded(ctx, t) {
  const s = t.server;
  if (s.loadedThreads.has(t.sessionId) || s.turns.has(t.sessionId)) return;
  const policy = threadPolicy(ctx, t.meta);
  const setup = await threadSetup(ctx, { projectId: t.project?.id, threadId: t.sessionId, cwd: t.cwd, server: s, tooling: t.meta.tooling || null, resume: true, viaHub: t.accountId === HUB_ID, model: t.meta.model || null });
  await s.loadThread(t.sessionId, { cwd: t.cwd, sandbox: policy.sandbox, approvalPolicy: policy.approvalPolicy, model: t.meta.model || null, thread: setup });
}

/**
 * 预热：打开老会话时就按发消息同一份参数把线程载进进程（Codex 借此做完插件同步、连 WebSocket、startup_prewarm），
 * 发消息时首字不用再等这一串。已加载 / 在跑 / 号冻结或删了什么都不做（发消息时会先迁走，载了也白载）。
 */
export async function preloadThread(ctx, { session } = {}) {
  // 浏览导入记录不应抢占桌面端的写入锁。
  if (ownsThread(ctx, session) && codexHist.readThreadMeta(session, ctx.codexHist)?.desktop) return { skipped: 'desktop' };
  // 发消息时会先换号的不预热：载在旧号上也是白载
  if (boxed(ctx) && ownsThread(ctx, session) && threadAccount(session) !== HUB_ID && !staysPut(ctx, session)) return { skipped: 'moving' };
  if (!boxed(ctx) && ownsThread(ctx, session)) {
    const fromId = threadAccount(session) || pool.LOCAL_ID, leave = pool.mustLeave(fromId);
    if (leave) return { skipped: leave };
    if (relocation(ctx, { threadId: String(session), fromId, peek: true })) return { skipped: 'moving' };
  }
  // use：进程没起就起（同发消息的准入），载线程要它在跑
  const t = threadOf(ctx, session, { use: true });
  if (t.server.loadedThreads.has(t.sessionId) || t.server.turns.has(t.sessionId)) return { loaded: true, already: true };
  await ensureLoaded(ctx, t);
  return { loaded: true };
}

// 会让 Codex 开跑的操作：额度（同发消息那道闸）、成员并发、登记线程主人（认领那一轮要它）
function admitRun(ctx, t) {
  // 花他自己账号的不占服主给的额度。正在跑时排进去的接在后面，账号和型号都不换：看这一轮实际在用的座位（侧车里的型号要等收尾才更新）
  const here = !!running(t) || held(t);
  const seat = (here && findGenBySession(codexGenKey(ctx.key), t.sessionId)?.codexLane?.seat) || turnSeat(ctx, t.seat, t.meta.model);
  const billTo = (here && seat ? seat.own : paysSelfAt(ctx, t.sessionId)) ? '' : billingUser(ctx);
  if (billTo) {
    const block = quotaBlock(billTo);
    if (block) throw err(429, block.message || block.title || '额度用完了', 'quota');
  }
  // 这个会话正在跑时排进去的，是接在它后面跑，不多占并发
  const limit = runLimits(ctx, poolSettings()).maxPerKey;
  if (limit && !here && getLiveGens(codexGenKey(ctx.key)).length + reservedRuns(ctx.key, t.sessionId) >= limit) throw err(409, '同时进行的 Codex 任务已达上限，请等其中一个完成', 'per-key');
  // 这个会话空着：这一下就会开跑，先占名额（认领开出 gen 时还回来）
  if (!here) reserveRun(ctx.key, t.sessionId);
  if (billTo) { try { noteTurnStart(billTo); } catch {} notePass(t.sessionId); }
  const policy = threadPolicy(ctx, t.meta);
  installAdopter(t.server);
  rememberOwner(t.sessionId, { ctx, histDir: ctx.codexHist, project: t.project, cwd: t.cwd, approvalPolicy: policy.approvalPolicy, sandbox: policy.sandbox, accountId: t.accountId, home: t.home, seat });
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
// 停下来等用户答提问：Codex 那边没有在跑的轮，但这一轮还没完，答完要接着跑
const held = (t) => !!t.server.holds?.has(t.sessionId);
const answered = (t) => {
  // 提问卡要等 Codex 停稳了才弹：还在收工的那一会儿没有卡可答
  if (held(t)) throw err(409, running(t) ? '这个会话正在收尾一次提问，请稍后再试' : 'Codex 正在等待提问的答复，请先作答', 'asking');
};
const idle = (t, what) => { if (running(t) || held(t)) throw err(409, `这个会话还在跑，先停下再${what}`); };

/** 真实历史分页（来自 Codex，含工具 item）。cursor 原样回传。 */
export async function listTurns(ctx, { session, cursor = null, limit = 20, sort = 'desc' } = {}) {
  const t = threadOf(ctx, session);
  const r = await call(ctx, t, 'thread/turns/list', {
    threadId: t.sessionId, limit: clampInt(limit, 1, 50, 20), itemsView: 'full',
    sortDirection: sort === 'asc' ? 'asc' : 'desc', ...(cursor ? { cursor: String(cursor) } : {}),
  });
  markAgentCalls(ctx, (r?.data || []).flatMap((turn) => turn.items || []));
  for (const turn of r?.data || []) {
    for (const item of turn.items || []) {
      if (item.type === 'userMessage' && item.content?.some(c => c.type === 'image')) item.content = unpackQueued(item.content);
    }
    // 停在提问上的那一轮，Codex 记的是「已中断」；对用户来说它还在跑，前端据此就地接上而不是另挂一轮
    if (held(t) && turn.id === findGenBySession(codexGenKey(ctx.key), t.sessionId)?.turnId) turn.status = 'inProgress';
  }
  return { turns: r?.data || [], nextCursor: r?.nextCursor || null, backwardsCursor: r?.backwardsCursor || null };
}

export async function listItems(ctx, { session, turnId = null, cursor = null, limit = 50 } = {}) {
  const t = threadOf(ctx, session);
  const r = await call(ctx, t, 'thread/items/list', {
    threadId: t.sessionId, limit: clampInt(limit, 1, 200, 50), ...(turnId ? { turnId: String(turnId) } : {}), ...(cursor ? { cursor } : {}),
  });
  return { items: r?.data || [], nextCursor: r?.nextCursor || null };
}

// 带用户消息、又不是接在前一轮后面的（提问的答复、没跑成接着跑的：和前一轮是同一轮，侧车里也只有一条）
const firstUser = (turn) => (turn?.items || []).find((it) => it?.type === 'userMessage');
const isTailTurn = (turn) => joinsPrevious(inputText(firstUser(turn)?.content));
const opensTurn = (turn) => !!firstUser(turn) && !isTailTurn(turn);

/**
 * 从最新往回数第 back 个带用户消息的轮（0 = 最新那一轮）：{ id, count }；不够数回 { id: null, count = 一共几轮 }。
 * 只数带用户消息的轮，同 revert 截侧车的口径（压缩、审查这类轮不算）。
 */
export async function userTurnBack(ctx, { session, back = 0 } = {}) {
  const t = threadOf(ctx, session);
  const want = Math.max(0, Math.floor(Number(back) || 0));
  let cursor = null, seen = 0;
  for (let page = 0; page < 20; page++) {
    const r = await call(ctx, t, 'thread/turns/list', { threadId: t.sessionId, limit: 50, sortDirection: 'desc', itemsView: 'full', ...(cursor ? { cursor } : {}) });
    for (const turn of r?.data || []) {
      if (!opensTurn(turn)) continue;
      if (seen === want) return { id: String(turn.id), count: seen + 1 };
      seen += 1;
    }
    cursor = r?.nextCursor || null;
    if (!cursor) break;
  }
  return { id: null, count: seen };
}

// 停下来提问过、没跑成又接着跑的一轮在 Codex 里是几段：给的是其中一段，就顺延到它最后那段，分叉才不会把后面那几段切掉
async function lastPartOf(ctx, t, turnId) {
  let cursor = null, tail = null;
  for (let page = 0; page < 20; page++) {
    const r = await call(ctx, t, 'thread/turns/list', { threadId: t.sessionId, limit: 50, sortDirection: 'desc', itemsView: 'full', ...(cursor ? { cursor } : {}) });
    for (const turn of r?.data || []) {
      if (turn.id === turnId) return tail || turnId;
      tail = isTailTurn(turn) ? tail || turn.id : null;
    }
    cursor = r?.nextCursor || null;
    if (!cursor) break;
  }
  return turnId;
}

/** 分叉：同号、同项目的新会话；turnId 给了就只带到那一轮（含）。sidecar 记 parentId。 */
export async function fork(ctx, { session, turnId = null } = {}) {
  const t = threadOf(ctx, session);
  // 分叉出来的线程直接加载在进程里：参数与发消息同一份（动态工具随源线程继承，不重给），否则之后带参数的 resume 被忽略
  const policy = threadPolicy(ctx, t.meta), sandbox = t.server.sandboxFor?.(policy.sandbox) || policy.sandbox;
  const setup = await threadSetup(ctx, { projectId: t.project?.id, forkOf: t.sessionId, cwd: t.cwd, server: t.server, tooling: t.meta.tooling || null, resume: true, viaHub: t.accountId === HUB_ID, model: t.meta.model || null });
  const { dynamicTools: _frozen, ...forkParams } = setup.params;
  let r;
  try {
    r = await call(ctx, t, 'thread/fork', {
      threadId: t.sessionId, excludeTurns: true, cwd: t.cwd, sandbox, approvalPolicy: policy.approvalPolicy,
      ...forkParams, ...(turnId ? { lastTurnId: await lastPartOf(ctx, t, String(turnId)) } : {}),
    }, 60_000);
  } catch (e) { setup.onFailed(); throw e; }
  const id = r?.thread?.id;
  if (!id || (t.server.vouch && !await t.server.vouch(id))) { setup.onFailed(); throw err(502, 'Codex 没有返回新会话的 id'); }
  setup.onBound(id);
  t.server.loadedThreads.add(id);
  t.server.threadBody?.set(id, setup.preset?.key ?? null);
  t.server.threadCompact?.set(id, setup.compactLimit ?? null);
  // 分叉出来的线程也记下它实际的沙箱档：不记的话之后换档不会在 turn/start 上覆盖
  t.server.noteThreadSandbox?.(id, sandbox, r?.sandbox);
  claimThread(ctx, id, t.accountId);
  const parent = codexHist.loadConversation(t.sessionId, ctx.codexHist);
  codexHist.ensureConversation(id, ctx.codexHist, {
    projectId: parent?.projectId, projectName: parent?.projectName, workspacePath: parent?.workspacePath,
    titleHint: '分叉：' + (codexHist.listConversations(ctx.codexHist).find((c) => c.id === t.sessionId)?.title || ''),
    accountId: t.accountId, tooling: t.meta.tooling, parentId: t.sessionId, forkedFromTurnId: turnId || null,
    promptPreset: setup.preset?.record, promptBody: setup.preset?.body,
  });
  // 整段分叉时把会话列表里的那几轮也带过去（只带到某一轮时历史以 thread/turns 为准）
  if (!turnId && parent?.messages?.length) codexHist.copyTurns(t.sessionId, id, ctx.codexHist);
  codexHist.updateThreadMeta(id, ctx.codexHist, { model: t.meta.model, effort: t.meta.effort, ultra: t.meta.ultra === true, serviceTier: t.meta.serviceTier, sandbox: policy.sandbox, approvalPolicy: policy.approvalPolicy, ...saidDispatch(t) });
  return { sessionId: id, parentId: t.sessionId };
}

// 历史停在哪一轮不知道有没有带着子智能体调用策略的要求：说过的一律当成还在，策略已关的话下一轮会再撤回一次
const saidDispatch = (t) => (t.meta.dispatch != null ? { dispatch: true } : {});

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
      if (opensTurn(turn)) seen += 1;
    }
    cursor = r?.nextCursor || null;
    if (!cursor) break;
  }
  if (index < 0) throw err(404, '这个会话里没有这一轮');
  await call(ctx, t, 'thread/revert', { threadId: t.sessionId, beforeTurnId: String(beforeTurnId) }, 60_000);
  codexHist.truncateTurns(t.sessionId, ctx.codexHist, index);
  codexHist.updateThreadMeta(t.sessionId, ctx.codexHist, saidDispatch(t));
  return { ok: true, keptTurns: index, filesReverted: false };
}

/** 算过一轮之后去开跑；没开成的把那一次退掉，不留给 Codex 之后自己续跑的轮用（agents/codex/adopt.mjs notePass）。 */
async function started(t, go) { try { return await go(); } catch (e) { dropPass(t.sessionId); throw e; } }

/** 压缩上下文（耗一次模型调用）。 */
export async function compact(ctx, { session } = {}) {
  const t = await readyThread(ctx, session);
  idle(t, '压缩');
  admitRun(ctx, t);
  await started(t, async () => { await ensureLoaded(ctx, t); return t.server.request('thread/compact/start', { threadId: t.sessionId }, 30_000); });
  return { ok: true };
}

// 插话和排队绕过 /api/chat，必须在这里按当前身份和线程项目核验整批附件。
function followupInput(ctx, t, text, attachments = [], queue = false) {
  const paths = filterAttachmentPaths(attachments, {
    allowAnywhere: ctx.kind === 'admin', roots: [ctx.uploads, ctx.cwd, t.cwd], exactRoots: [ctx.cwd],
  });
  if (!Array.isArray(attachments) || paths.length !== attachments.length) throw err(400, '附件不存在或无权访问');
  return followupContent(text, paths, queue);
}

/**
 * 插话：只在有在跑的轮时；内容并进当前轮。
 * human：用户本人插的（路由认出不是 agent 操作经内部请求代插的）——会话协作据此知道「用户插手过这一轮」（gen.userTouched）。
 */
export async function steer(ctx, { session, text, clientId, attachments, expectedTurnId } = {}, { human = false } = {}) {
  const t = threadOf(ctx, session, { use: !!boxed(ctx) });   // 插话也是在花这个号
  const turnId = running(t);
  if (expectedTurnId && expectedTurnId !== turnId) throw err(409, '当前轮次已结束');
  if (!turnId) answered(t);
  if (!turnId) throw err(409, '这个会话没有在跑的轮，直接发消息就行', 'not-running');
  const body = String(text || '').trim();
  const input = followupInput(ctx, t, body, attachments);
  if (!input.length) throw err(400, '插话内容是空的');
  const cid = typeof clientId === 'string' && clientId.trim() ? clientId.trim().slice(0, 120) : `steer:${randomUUID()}`;
  // 回执没到就收尾的，先记着：被拒的由调用方处理（重排或报错），收下了的才由这里放回队列，不然会发两遍
  let accepted = false, lost = null;
  const giveBack = (status) => returnSteer(ctx, t, { cid, body, attachments, status, human });
  const untrack = t.server.trackSteer?.(t.sessionId, cid, (status) => { if (accepted) giveBack(status); else lost = status; });
  let r;
  try {
    r = await t.server.request('turn/steer', {
      threadId: t.sessionId, expectedTurnId: turnId, clientUserMessageId: cid,
      input,
    }, 30_000);
  } catch (e) { untrack?.(); throw e; }
  accepted = true;
  const activeId = r?.turnId || turnId;
  try { t.server.noteSteer?.(t.sessionId, cid); } catch {}
  try {
    const g = findGenBySession(codexGenKey(ctx.key), t.sessionId);
    if (g && !g.done) {
      if (human) g.userTouched = true;
      genEmit(g, { type: 'steer', sessionId: t.sessionId, turnId: activeId, id: cid, text: inputText(input), attachments: imageAttachments(input) });
    }
  } catch {}
  if (lost) giveBack(lost);
  return { ok: true, turnId: activeId, id: cid };
}

/**
 * 收下了却没进这一轮的插话放回 Codex 的队列。用户停下的一轮之后队列是停着的：留在输入框上方，由用户决定发、改还是撤回；
 * 停在提问上的，答完那一轮跑完自己接着发。正常跑完或出错的，这里替它开跑。
 */
async function returnSteer(ctx, t, { cid, body, attachments, status, human }) {
  const g = findGenBySession(codexGenKey(ctx.key), t.sessionId);
  // 气泡要赶在这一轮的终态之前撤掉，所以先发事件再入队
  if (g && !g.done) genEmit(g, { type: 'steer-returned', sessionId: t.sessionId, id: cid });
  try {
    // 进程没了（崩溃、停用成员、移除账号）就别再发请求：请求会把它重新拉起来，而它可能已经不归号池管了
    if (!t.server.proc) throw err(409, 'Codex 进程已退出');
    const input = followupInput(ctx, t, body, attachments, true);
    // 放回去的会另开一轮，照排队的规矩算次数；进沙箱的成员开跑时自己会查
    const billTo = boxed(ctx) ? '' : billingUser(ctx);
    const block = billTo && quotaBlock(billTo);
    if (block) throw err(429, block.message || block.title || '额度用完了', 'quota');
    const r = await call(ctx, t, 'thread/queue/add', { threadId: t.sessionId, clientUserMessageId: cid, input });
    if (billTo) { try { noteTurnStart(billTo); } catch {} notePass(t.sessionId); }
    if (human) noteUserQueued(t.sessionId, inputText(input), submissionId(r?.queuedSubmission));
    // 按停止的那台设备当场就断开了这一轮的流，收不到 steer-returned：总线上再带一次 id
    busPublish(ctx.key, { type: 'codex.queue', sessionId: t.sessionId, steerId: cid });
    if (status !== 'interrupted' && !running(t) && !held(t)) await t.server.request('thread/queue/start', { threadId: t.sessionId }, 30_000).catch(() => {});
  } catch (e) {
    console.warn('[codex] 没送到的插话放回队列失败', messageOf(e, ''));
    busPublish(ctx.key, { type: 'codex.queue', sessionId: t.sessionId, steerId: cid, error: '有一条插话未送达，请重新发送', text: body });
  }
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

// 排队项的 id 与正文。依据 app-server v2 协议类型（codex-cli 0.173.0-alpha.4.1 的 `app-server generate-ts --experimental` 核实）：
//   QueuedSubmission = { id: string, input: Array<UserInput>, clientUserMessageId, responsesapiClientMetadata }
//   ThreadQueueAddResponse / ThreadQueueUpdateResponse = { queuedSubmission: QueuedSubmission }
//   ThreadQueueListResponse = { data: Array<QueuedSubmission>, nextCursor }
// 只按这个形状取；认不出回 ''（调用方退到查队列 / 记录留着）。
const submissionId = (s) => (s && typeof s.id === 'string' ? s.id : '');
// D9 的排队记录（agents/codex/adopt.mjs）：改写 / 删除一条排队项时把它的旧记录清掉。按 id 记过的直接清；
// 没记过 id、这个线程又有记录时，改删之前先查一次队列拿旧正文。查不到（请求失败、条目里认不出）就照常改删、记录留着（24 小时过期）。
// 返回改删成功之后要调的清理函数。
async function queuedForget(ctx, t, id) {
  const sid = t.sessionId;
  if (!id || !hasUserQueued(sid)) return () => {};
  if (hasUserQueued(sid, id)) return () => { try { forgetUserQueuedById(sid, id); } catch {} };
  let old = '';
  try {
    const r = await call(ctx, t, 'thread/queue/list', { threadId: sid, limit: 50 }, 5_000);
    const hit = (Array.isArray(r?.data) ? r.data : []).find((x) => submissionId(x) === id);
    old = hit ? inputText(hit.input) : '';
  } catch { old = ''; }
  return () => { if (old) { try { forgetUserQueued(sid, old); } catch {} } };
}

export async function queueList(ctx, { session } = {}) {
  const t = threadOf(ctx, session);
  const r = await call(ctx, t, 'thread/queue/list', { threadId: t.sessionId, limit: 50 });
  const pending = t.server.turns?.get(t.sessionId)?.stepMessages;
  return { queue: (r?.data || []).map(q => ({ ...q, input: unpackQueued(q.input), ...(pending?.has(q.id) ? { delivery: 'step' } : {}) })) };
}
// human：用户本人排的（路由认出不是内部请求）——这条开出来的轮由认领者按真人发话处理（D9，agents/codex/adopt.mjs）
export async function queueAdd(ctx, { session, text, attachments, delivery, expectedTurnId } = {}, { human = false } = {}) {
  const t = await readyThread(ctx, session);
  const turnId = running(t);
  if ((delivery === 'interrupt' || delivery === 'step') && expectedTurnId && turnId && expectedTurnId !== turnId) throw err(409, '当前轮次已结束');
  const turn = t.server.turns?.get(t.sessionId);
  const input = followupInput(ctx, t, text, attachments, true);
  if (!input.length) throw err(400, '排队内容是空的');
  // 在跑的时候排进去，是这一轮结束后接着跑：同样算一轮，过同一道闸
  admitRun(ctx, t);
  const r = await started(t, async () => { await ensureLoaded(ctx, t); return t.server.request('thread/queue/add', { threadId: t.sessionId, clientUserMessageId: randomUUID(), input }, 30_000); });
  if (human) { try { noteUserQueued(t.sessionId, inputText(input), submissionId(r?.queuedSubmission)); } catch {} }
  const id = submissionId(r?.queuedSubmission);
  if (id && delivery === 'step' && turnId && turnId === running(t)) {
    waitForStep(turn, id, () => deliverQueued(ctx, { session, id, delivery: 'steer', expectedTurnId: turnId }, { human }));
  }
  if (id && delivery === 'interrupt' && turnId) {
    try { await interruptFor(t, id, turnId); }
    catch (e) { return { ok: true, warning: messageOf(e, '未能中断，消息已排队') }; }
    return { ok: true };
  }
  // 线程空着的时候排进去也不会自己开跑：直接开始。停在提问上的不算空着，答完那一轮跑完 Codex 自己接着发
  if (!running(t) && !held(t)) { try { await t.server.request('thread/queue/start', { threadId: t.sessionId }, 30_000); } catch {} }
  if (r?.queuedSubmission) r.queuedSubmission.input = unpackQueued(r.queuedSubmission.input);
  return { ok: true, result: r || null };
}
export async function queueUpdate(ctx, args = {}, opts = {}) {
  const t = threadOf(ctx, args.session);
  return withQueueItem(t, args.id, () => updateItem(ctx, t, args, opts));
}
async function updateItem(ctx, t, { id, text, attachments }, { human = false }) {
  const input = followupInput(ctx, t, text, attachments, true);
  if (!input.length) throw err(400, '排队内容是空的');
  const qid = String(id || '');
  const forget = await queuedForget(ctx, t, qid);
  await call(ctx, t, 'thread/queue/update', { threadId: t.sessionId, queuedSubmissionId: qid, input });
  // 旧正文的记录清掉；用户改过的那条算用户本人的（D9），agent 代改的不算
  forget();
  if (human) { try { noteUserQueued(t.sessionId, inputText(input), qid); } catch {} }
  return { ok: true };
}
export async function queueDelete(ctx, { session, id, recall } = {}) {
  const t = threadOf(ctx, session);
  return withQueueItem(t, id, async () => {
    if (!recall) return deleteItem(ctx, t, String(id || ''));
    // 另一台设备可能刚改完正文，取回以服务端出队前的内容为准。
    const q = (await queueList(ctx, { session })).queue.find(item => item.id === id);
    if (!q) throw err(409, '该消息已发送或已撤回');
    const text = inputText(q.input);
    const attachments = imageAttachments(q.input);
    if (!text && !attachments.length) throw err(400, '无法读取排队消息');
    await deleteItem(ctx, t, id);
    return { ok: true, recalled: { text, attachments, delivery: q.delivery } };
  });
}
async function deleteItem(ctx, t, qid) {
  const forget = await queuedForget(ctx, t, qid);
  const r = await call(ctx, t, 'thread/queue/delete', { threadId: t.sessionId, queuedSubmissionId: qid });
  t.server.turns?.get(t.sessionId)?.stepMessages?.delete(qid);
  forget();
  if (r?.deleted === false) throw err(409, '该消息已发送或已撤回');
  dropPass(t.sessionId);
  return { ok: true };
}

export async function deliverQueued(ctx, { session, id, delivery, expectedTurnId } = {}, { human = false } = {}) {
  const t = threadOf(ctx, session);
  return withQueueItem(t, id, async () => {
    const turnId = running(t);
    if (!turnId || (expectedTurnId && turnId !== expectedTurnId)) throw err(409, '当前轮次已结束');
    const queued = (await queueList(ctx, { session })).queue.find(q => q.id === id);
    if (!queued) throw err(409, '该消息已发送或已撤回');
    if (delivery === 'interrupt') {
      t.server.turns?.get(session)?.stepMessages?.delete(id);
      await interruptFor(t, id, turnId);
      return { ok: true };
    }
    const text = inputText(queued.input);
    const attachments = imageAttachments(queued.input).map(a => a.path);
    if (!text && !attachments.length) throw err(400, '无法读取排队消息');
    followupInput(ctx, t, text, attachments);
    if (running(t) !== turnId) throw err(409, '当前轮次已结束');
    await deleteItem(ctx, t, id);
    try {
      return await steer(ctx, { session, text, attachments, expectedTurnId: turnId, clientId: queued.clientUserMessageId }, { human });
    } catch (e) {
      // 末步与出队同时完成时，插话已无目标，交还原生队列接续。
      await queueAdd(ctx, { session, text, attachments }, { human });
      return { ok: true, queued: true };
    }
  });
}
export async function queueReorder(ctx, { session, ids } = {}) {
  const t = threadOf(ctx, session);
  const order = (Array.isArray(ids) ? ids : []).map(String);
  await call(ctx, t, 'thread/queue/reorder', { threadId: t.sessionId, queuedSubmissionIds: order });
  const pending = t.server.turns?.get(t.sessionId)?.stepMessages;
  if (pending?.size) {
    for (const id of order) {
      const promote = pending.get(id);
      if (promote) { pending.delete(id); pending.set(id, promote); }
    }
  }
  return { ok: true };
}

// ── 目标：无人时 Codex 会自己续跑、耗额度——只给管理员，且设置里打开才行 ─────────────────
function goalsAllowed(ctx) {
  if (ctx?.kind !== 'admin') throw err(403, '只有管理员能设目标');
  if (!poolSettings().goalsEnabled) throw err(403, '目标功能没开（设置 › Codex › 对话 › 目标）', 'goals-off');
}
export async function goalSet(ctx, { session, objective, tokenBudget = null } = {}) {
  goalsAllowed(ctx);
  const t = threadOf(ctx, session, { use: true });
  answered(t);   // 设目标、跑命令都会让 Codex 当场另开一轮，把正等着的提问顶掉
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
  const t = await readyThread(ctx, session);
  idle(t, '审查');
  const allowed = ['uncommittedChanges', 'baseBranch', 'commit', 'custom'];
  if (!target || !allowed.includes(target.type)) throw err(400, '审查目标不对');
  admitRun(ctx, t);
  await started(t, () => ensureLoaded(ctx, t));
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
  await started(t, () => t.server.request('review/start', { threadId: t.sessionId, target, delivery: 'inline' }, 30_000));
  return done;
}

/** 在线程的环境里跑一条 shell 命令（只给管理员；Windows 上是 PowerShell）。 */
export async function shell(ctx, { session, command, timeoutMs = 60_000 } = {}) {
  if (ctx?.kind !== 'admin') throw err(403, '只有管理员能在 Codex 线程里直接跑命令');
  const t = threadOf(ctx, session, { use: true });
  const cmd = String(command || '').trim();
  if (!cmd) throw err(400, '命令是空的');
  answered(t);
  await ensureLoaded(ctx, t);
  const ms = clampInt(timeoutMs, 1000, 600_000, 60_000);
  return t.server.request('thread/shellCommand', { threadId: t.sessionId, command: cmd, timeoutMs: ms }, ms + 15_000);
}

// 第一个能用的模型中心模型（<服务>/<模型>）与它的规格；这个身份没有模型中心服务回 null
function firstHubModel(ctx) {
  for (const s of hubServices(ctx)) {
    const id = s.defaultModel || s.models?.[0]?.id;
    if (!id) continue;
    const spec = s.models.find((m) => m.id === id) || null;
    return { name: `${serviceTag(s)}/${id}`, spec };
  }
  return null;
}

/**
 * 换了一边（号池 ⇄ 模型中心）之后侧车里的模型要换成那一边认的：号池的模型名到模型中心不认（hubRoute 会拒掉
 * 这一轮），模型中心的「<服务>/<模型>」到号池也不认。返回要写进侧车的 { model, effort, serviceTier? } 与说明；
 * 同一边（号池里换号）不动——每轮开跑按目标号的目录夹紧。
 */
export function sideModel(ctx, meta, fromId, toId) {
  const toHub = toId === HUB_ID;
  if (toHub === (fromId === HUB_ID)) return null;
  if (toHub) {
    const cur = meta.model ? resolveHubModel(meta.model, ctx) : null;
    if (cur) return null;
    const first = firstHubModel(ctx);
    if (!first) return null;
    const efforts = codexEfforts(first.spec?.efforts);
    const effort = !efforts.length || efforts.includes(meta.effort) ? (meta.effort || null) : (efforts.includes('medium') ? 'medium' : efforts[0]);
    return { patch: { model: first.name, effort }, note: `模型换成模型中心的 ${first.name}` };
  }
  const list = cachedModels(toId) || [];
  const def = list.find((m) => m.isDefault)?.model || CODEX_MODEL_DEFAULT;
  const c = clampTurn(toId, { model: def, effort: meta.effort || undefined, serviceTier: null });
  // 号池只有 Fast：Ultrafast 记成 Fast，开跑时再按型号夹
  const tier = normSpeed(meta.serviceTier) ? 'fast' : null;
  return { patch: { model: c.model, effort: c.effort || null, serviceTier: tier }, note: `模型换成这个号的默认模型 ${c.model}` };
}

/**
 * 把自己的会话迁到另一个号（所属号撞线 / 停用 / 被删 / 取消共享时「换号继续」），或在号池与模型中心之间互迁。
 * 成员只能迁到他够得着的号；去模型中心要这个身份有能用的模型中心服务（同模型中心会话的路由）。
 * 源号够不着也照迁（记录从源 home 或 orphans 里取），这正是要迁走的情形。
 * 进沙箱的成员：迁到他点名的号以后就留在那儿，不再跟着「使用的账号」走（侧车 pinAccount，member/place.mjs），直到那个号用不了。
 *   follow：只是跟着所选的模型换边，没有点名留在哪个号上，不记 pinAccount。
 * 换边时侧车的模型一并换成那一边认的（sideModel），结果里带 model / effort / note。
 */
export async function migrate(ctx, { session, toAccount, follow = false } = {}) {
  const id = String(session || '');
  if (!id || !ownsThread(ctx, id)) throw err(404, '没有这个会话');
  await migrationSettled(id);
  // 占到了 gen、还没登记进进程的那几秒（拉目录、载线程）migrateThread 看不出它在跑：这时迁走，这一轮写在旧号上，记录就分成两份
  const gen = findGenBySession(codexGenKey(ctx.key), id);
  if (gen && !gen.done) throw err(409, '这个会话还在跑，先停下再换号');
  const fromId = threadAccount(id) || pool.LOCAL_ID;
  const toId = String(toAccount || '');
  if (toId && toId === fromId) return { ok: true, from: fromId, to: toId };   // 别的设备刚迁过去
  if (toId === HUB_ID) {
    if (!hubServices(ctx).length) throw err(403, ctx?.kind === 'admin' ? '模型中心里没有给 Codex 用的模型（模型中心 › 服务 › 去向勾上 Codex）' : '模型中心没有共享给你的 Codex 模型', 'no-hub-model');
  } else if (boxed(ctx)) {
    const why = reachWhy(ctx, seatOf(ctx, toId));
    if (why) throw refuseSeat(why);
  } else if (ctx?.kind !== 'admin' && !reachable(ctx, listAccounts()).some((a) => a.id === toId)) {
    throw err(403, '此 Codex 账号未共享给你', 'not-shared');
  }
  const meta = codexHist.readThreadMeta(id, ctx.codexHist) || {};
  const side = sideModel(ctx, meta, fromId, toId);
  const r = await migrateThread({
    ctx, threadId: id, fromId, toId,
    onCopied: () => {
      setThreadAccount(ctx, id, toId);
      if (side) codexHist.updateThreadMeta(id, ctx.codexHist, side.patch);
    },
  });
  if (boxed(ctx)) codexHist.updateThreadMeta(id, ctx.codexHist, { pinAccount: toId === HUB_ID || follow === true ? null : toId });
  return { ...r, ...(side ? { model: side.patch.model, effort: side.patch.effort, note: side.note } : {}) };
}
