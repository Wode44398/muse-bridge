// 认领 Codex 自己开的轮：排队消息在上一轮结束后自动续跑、目标（goal）无人时自己续跑——这些轮不是经 /api/chat 发起的，
// 没人接的话事件全丢、sidecar 也不落。按线程的主人（最近一次在这个线程上跑轮的身份）接成一个普通的 bridge 轮：
// 进 gen 表（设备经 /api/codex/attach 接上）、推 codex.run、审批与工具照常、收尾落 sidecar。
// 主人只记在内存里：每轮发消息、以及会让 Codex 开跑的会话操作（排队、压缩、审查、目标，threads/ops.mjs）开跑前都会登记。
// bridge 重启后、还没人碰过这个线程之前，目标自己续跑的轮不认领（事件照旧丢，Codex 那边照常跑完）。

import { openCodexGen, codexGenKey, runLimits } from './gen.mjs';
import { findGenBySession } from '@bridge/core/runtime/gen.mjs';
import { busPublish } from '@bridge/core/runtime/bus.mjs';
import { poolSettings } from '../../pool/accounts.mjs';
import { streamCallbacks } from './stream.mjs';
import { artifactCollector } from './artifacts.mjs';
import { finishTurn } from './finish.mjs';
import * as tools from '../../tools/index.mjs';
import * as approvals from '../../approvals/index.mjs';

const MAX_OWNERS = 500;
const owners = new Map();   // threadId -> { ctx, histDir, project, cwd, approvalPolicy, sandbox, accountId, home }
const installed = new WeakSet();

/** 记下线程的主人（每轮跑起来时调）。 */
export function rememberOwner(threadId, owner) {
  if (!threadId || !owner?.ctx) return;
  owners.delete(threadId);
  owners.set(threadId, owner);
  if (owners.size > MAX_OWNERS) owners.delete(owners.keys().next().value);
}
export function ownerOf(threadId) { return owners.get(threadId) || null; }
export function forgetOwner(threadId) { owners.delete(threadId); }

const textOf = (content) => (Array.isArray(content) ? content : [])
  .map((c) => (c?.type === 'text' ? String(c.text || '') : '')).filter(Boolean).join('\n').trim();

/** 给一个 app-server 进程装上认领者（每个进程一次）。 */
export function installAdopter(server) {
  if (!server || installed.has(server)) return;
  installed.add(server);
  server.onUnsolicitedTurn = (threadId, turn) => adopt(server, threadId, turn);
}

// 会话操作让 Codex 开跑（排队、压缩…）到认领者开出 gen 之间有个空档：并发只数在跑的 gen 的话，成员同时在两个空闲会话上
// 排队都会放行，第二个认领时才占不到槽、被停掉（那条排队消息已出队，等于无声丢了）。所以开跑前先占一个名额，认领时还回来
const RESERVE_MS = 30_000;
const reservations = new Map();   // ctxKey -> Map(threadId -> 过期时间)
export function reserveRun(key, threadId) {
  let m = reservations.get(key);
  if (!m) reservations.set(key, (m = new Map()));
  m.set(threadId, Date.now() + RESERVE_MS);
}
function releaseRun(key, threadId) {
  const m = reservations.get(key);
  if (m) { m.delete(threadId); if (!m.size) reservations.delete(key); }
}
/** 这个身份眼下占着、还没开出 gen 的名额（不含 exceptThread）。 */
export function reservedRuns(key, exceptThread = null) {
  const m = reservations.get(key);
  if (!m) return 0;
  const now = Date.now();
  let n = 0;
  for (const [tid, until] of m) { if (until <= now) m.delete(tid); else if (tid !== exceptThread) n++; }
  return n;
}

const CALLBACKS = ['onText', 'onCommentary', 'onThinking', 'onTool', 'onUsage', 'onNotification'];

// 接一轮：先同步登记到客户端（后面的通知才映射得上），gen 稍后再开——上一轮的 turn/completed 与这一轮的 turn/started
// 常在同一批里读到，那时上一轮的 gen 还没收尾，同会话占不到槽。开 gen 之前来的回调先攒着、服务端请求先等着。
function adopt(server, threadId, turn) {
  const owner = owners.get(threadId);
  if (!owner) return;
  const { ctx, histDir, project, cwd, approvalPolicy, sandbox, accountId, home } = owner;
  const abort = new AbortController();
  const early = [];
  let live = null;            // { callbacks, approve, tools } 开好 gen 之后
  let markReady;
  const ready = new Promise((r) => { markReady = r; });
  const relay = Object.fromEntries(CALLBACKS.map((name) => [name, (...args) => { if (live) live.callbacks[name](...args); else early.push([name, args]); }]));
  const waitThen = (pick) => async (req, client) => { if (!(await ready)) return undefined; return pick()(req, client); };
  const result = server.adoptTurn(threadId, turn?.id || null, {
    ...relay,
    onServerRequest: [waitThen(() => live.tools), waitThen(() => live.approve)],
    signal: abort.signal,
  });
  if (!result) return;

  (async () => {
    const prev = findGenBySession(codexGenKey(ctx.key), threadId);
    if (prev && !prev.done) await Promise.race([prev.settled, new Promise((r) => setTimeout(r, 5000).unref?.())]);
    releaseRun(ctx.key, threadId);
    const run = openCodexGen(null, null, ctx, {
      sessionId: threadId, projectId: project?.id || null, userText: '', accountId, source: 'codex',
      limits: runLimits(ctx, poolSettings()),
    });
    if (!run) {
      // 占不到槽（成员并发已满、同会话还有一轮没收）：停掉 Codex 这一轮，别让它在没人看得见的地方跑；告诉这个人一声
      abort.abort();
      markReady(false);
      busPublish(ctx.key, { type: 'codex.run', sessionId: threadId, live: false, source: 'codex', error: '这个会话里 Codex 要接着跑的一条没能开始：同时进行的 Codex 任务已达上限' });
      return;
    }
    const { gen, send } = run;
    gen.abort.signal.addEventListener('abort', () => abort.abort(), { once: true });
    // 没有发起请求的人在等：卡片 30 分钟没人答就拒掉并停下这一轮（目标续跑时尤其如此）
    Object.assign(gen, { cwd, home, approvalPolicy, sandbox, ctxKey: ctx.key, turnOrigin: null, unattended: true });
    const artifacts = artifactCollector({ cwd, home, uploads: ctx.uploads, threadId });
    const { callbacks, state } = streamCallbacks({ send, gen, cwd, artifacts, meta: { accountId, adopted: true }, onThread: () => {} });
    const approve = approvals.approvalHandler(ctx, { getGen: () => gen, send, signal: gen.abort.signal, unattended: true });
    let userText = '';
    live = {
      approve,
      tools: tools.toolCallHandler(ctx, () => gen),
      callbacks: {
        ...callbacks,
        onUsage: (u) => { state.contextUsage = u; callbacks.onUsage(u); },
        onNotification: (method, params) => {
          const item = params?.item;
          if (!userText && item?.type === 'userMessage' && (method === 'item/started' || method === 'item/completed')) {
            userText = textOf(item.content);
            gen.userText = userText;
          }
          approve.onNotification(method, params);
          callbacks.onNotification(method, params);
        },
      },
    };
    callbacks.onSession(threadId);
    if (turn?.id) callbacks.onTurnStarted(turn.id);
    for (const [name, args] of early.splice(0)) { try { live.callbacks[name](...args); } catch {} }
    markReady(true);
    try {
      let r = await result;
      // Plan 模式只给计划（plan item）、正文为空：同发消息那条路，算正常完成
      if (r.status === 'completed' && !String(r.text || '').trim() && state.planText) r = { ...r, text: state.planText, isError: false, errorMsg: '' };
      const attachments = artifacts.collect(threadId, r.text);
      // 压缩、审查这类轮没有用户消息也没有正文：不是「一问一答」，不落 sidecar、不按失败报
      if (!userText && !String(r.text || '').trim() && r.status === 'completed') {
        send({ type: 'done', result: '', status: 'completed', isError: false, cost: 0, sessionId: threadId, usage: r.usage || undefined, attachments, adopted: true });
        return;
      }
      finishTurn({
        send, histDir, convId: threadId, message: userText || '（Codex 自动续跑）', result: r, attachments,
        meta: { contextUsage: r.contextUsage || state.contextUsage, projectId: project?.id, projectName: project?.name, userAttachments: [], assistantAttachments: attachments },
      });
    } catch (e) {
      try { send({ type: 'error', message: 'Codex 调用失败：' + String(e?.message || e) }); } catch {}
    } finally {
      run.close();
    }
  })().catch(() => {});
}

/** 某个身份不能再用 Codex 了（账号停用、删除、降档）：忘掉它名下的线程主人，它的线程之后自己续跑的轮不再替它认领。 */
export function forgetOwnersOf(key) {
  for (const [id, o] of owners) if (o?.ctx?.key === key) owners.delete(id);
}
