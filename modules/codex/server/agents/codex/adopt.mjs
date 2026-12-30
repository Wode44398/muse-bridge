import { turnRecord } from '../../journal/record.mjs';
import { imageAttachments, unpackQueued } from './followup.mjs';
// 认领 Codex 自己开的轮：排队消息在上一轮结束后自动续跑、目标（goal）无人时自己续跑——这些轮不是经 /api/chat 发起的，
// 没人接的话事件全丢、sidecar 也不落。按线程的主人（最近一次在这个线程上跑轮的身份）接成一个普通的 bridge 轮：
// 进 gen 表（设备经 /api/codex/attach 接上）、推 codex.run、审批与工具照常、收尾落 sidecar。
// 主人只记在内存里：每轮发消息、以及会让 Codex 开跑的会话操作（排队、压缩、审查、目标，threads/ops.mjs）开跑前都会登记。
// bridge 重启后、还没人碰过这个线程之前，目标自己续跑的轮不认领（事件照旧丢，Codex 那边照常跑完）。

import { openCodexGen, codexGenKey, runLimits, stopGen } from './gen.mjs';
import { findGenBySession } from '@bridge/core/runtime/gen.mjs';
import { busPublish } from '@bridge/core/runtime/bus.mjs';
import { poolSettings } from '../../pool/accounts.mjs';
import { streamCallbacks } from './stream.mjs';
import { askWait } from './ask-wait.mjs';
import { behaviorSettings } from '../../settings.mjs';
import * as codexHist from '../../codex-history.mjs';
import { HUB_ID } from '../../hub/provider.mjs';
import { messageOf } from '../../runtime/client.mjs';
import { threadPolicy, threadSetup } from './thread-setup.mjs';
import { codexMemoryRoots } from '../../collab-memory.mjs';
import { PROJECTLESS } from '../../projectless.mjs';
import { artifactCollector } from './artifacts.mjs';
import { finishTurn, recordQueued } from './finish.mjs';
import { noticeCodexEnd } from './notices.mjs';
import { familyEnded } from '../../tools/groups/sessions.mjs';
import { nextFor, stuck, switchCause, takeQueued, withStuck } from './switch.mjs';
import { noteHealthy } from '../../pool/limits.mjs';
import * as tools from '../../tools/index.mjs';
import * as approvals from '../../approvals/index.mjs';
import { openLane, switchEvent } from '../../member/lane.mjs';
import { takeMove } from '../../member/place.mjs';

const MAX_OWNERS = 500;
const owners = new Map();   // threadId -> { ctx, histDir, project, cwd, approvalPolicy, sandbox, accountId, home, seat? }
const installed = new WeakSet();

/** 记下线程的主人（每轮跑起来时调）。 */
export function rememberOwner(threadId, owner) {
  if (!threadId || !owner?.ctx) return;
  owners.delete(threadId);
  owners.set(threadId, owner);
  if (owners.size > MAX_OWNERS) owners.delete(owners.keys().next().value);
}
// 过了额度闸、记了一轮、还没开跑的有几次（排队、压缩…）。Codex 自己接着跑的轮没有这一笔，开跑时再过闸（member/lane.mjs）
const passes = new Map();
export function notePass(threadId) { passes.set(threadId, (passes.get(threadId) || 0) + 1); if (passes.size > MAX_OWNERS) passes.delete(passes.keys().next().value); }
/** 用掉一次；没有可用的回 false。排队的那条被删掉、没开成的也从这里减。 */
export function dropPass(threadId) { const n = passes.get(threadId) || 0; if (n > 1) passes.set(threadId, n - 1); else passes.delete(threadId); return n > 0; }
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

// —— 用户在 Codex 里排队的消息（D9）——
// 认领的轮一律先按「不是真人发话」开工（目标续跑、agent 经 chat.send 排的都不算）。用户本人在 Codex 分页里排进去的那条
//（threads/ops.mjs 的 queueAdd，路由认出不是内部请求）记在这里；认领的轮读到用户消息、正文对得上其中一条时，
// 这一轮改算真人发话：去掉 auto 标记，开工前认出就按真人开工，开工后才认出就补一次 tools.userTurn。
// 排队的那条被改写 / 删掉时同步清掉旧记录（forgetUserQueued*，threads/ops.mjs 调），免得之后正文相同的自动续跑轮被当成真人发话。
// 已知限制：用户在 Codex 桌面版里直接排队（不经 bridge）的消息不在这里，认不出。
const USER_QUEUED_TTL_MS = 24 * 60 * 60_000;
const USER_QUEUED_PER_THREAD = 20;
const USER_QUEUED_THREADS = 500;
const userQueued = new Map();   // threadId -> [{ text, at, id? }]（id = Codex 的 queuedSubmissionId，拿得到才有）
const queuedKey = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 500);
/** 用户本人在 Codex 里排了一条（不是 agent / bridge 代排的）。id = 这条排队项的 id（拿得到就给，改写 / 删除时据此清记录）。 */
export function noteUserQueued(threadId, text, id = '') {
  const k = queuedKey(text);
  if (!threadId || !k) return;
  const now = Date.now();
  const list = (userQueued.get(threadId) || []).filter((x) => now - x.at < USER_QUEUED_TTL_MS);
  list.push({ text: k, at: now, ...(id ? { id: String(id) } : {}) });
  while (list.length > USER_QUEUED_PER_THREAD) list.shift();
  userQueued.delete(threadId);
  userQueued.set(threadId, list);
  while (userQueued.size > USER_QUEUED_THREADS) userQueued.delete(userQueued.keys().next().value);
}
/** 这条用户消息是不是用户本人排的（对上了就消掉那一条）。 */
export function takeUserQueued(threadId, text) {
  const list = userQueued.get(threadId);
  const k = queuedKey(text);
  if (!list || !k) return false;
  const now = Date.now();
  const i = list.findIndex((x) => x.text === k && now - x.at < USER_QUEUED_TTL_MS);
  if (i < 0) return false;
  list.splice(i, 1);
  if (!list.length) userQueued.delete(threadId);
  return true;
}
/** 这个线程眼下有没有用户排队的记录（给了 id 就看有没有按这个 id 记的）：没有就不必为清记录去查 Codex 的队列。 */
export function hasUserQueued(threadId, id = '') {
  const list = userQueued.get(threadId);
  return !!list?.length && (!id || list.some((x) => x.id === String(id)));
}
/** 按排队项 id 清记录（改写 / 删除时）；清掉了回 true，这个 id 没记过回 false。 */
export function forgetUserQueuedById(threadId, id) {
  const list = userQueued.get(threadId);
  if (!list || !id) return false;
  const before = list.length;
  const left = list.filter((x) => x.id !== String(id));
  if (left.length === before) return false;
  if (left.length) userQueued.set(threadId, left); else userQueued.delete(threadId);
  return true;
}
/** 按旧正文清一条记录（id 没记过时，先查出那条排队项的旧正文再清）；清掉了回 true。 */
export function forgetUserQueued(threadId, text) {
  const list = userQueued.get(threadId);
  const k = queuedKey(text);
  if (!list || !k) return false;
  const i = list.findIndex((x) => x.text === k);
  if (i < 0) return false;
  list.splice(i, 1);
  if (!list.length) userQueued.delete(threadId);
  return true;
}
export function _resetUserQueuedForTest() { userQueued.clear(); }

const CALLBACKS = ['onText', 'onCommentary', 'onMidMessage', 'onThinking', 'onTool', 'onSteer', 'onUsage', 'onNotification'];

// 认领的轮答完提问要由 bridge 自己续一轮，参数得和它正在用的一致。权限档以侧车为准：owner 里的是排队那一刻记的，
// 那时上一轮多半还没收尾、侧车还是旧档，照它发会把线程换到用户没选过的档上。型号、强度不带，跟着线程走
async function againParams(server, threadId, { ctx, histDir, project, cwd, accountId }) {
  const meta = codexHist.readThreadMeta(threadId, histDir) || {};
  const viaHub = accountId === HUB_ID;
  const roots = project?.id === PROJECTLESS ? [] : codexMemoryRoots(ctx, cwd);
  return {
    ...threadPolicy(ctx, meta),
    // 速度档每轮都要明说，不带会落回标准
    serviceTier: !viaHub && meta.serviceTier === 'fast' ? 'priority' : null,
    // 等答复时进程可能退出过：重新载线程要带齐工具与指令
    thread: await threadSetup(ctx, { projectId: project?.id, threadId, cwd, server, tooling: meta.tooling || null, resume: true, viaHub, model: meta.model || null }),
    ...(roots.length ? { writableRoots: roots } : {}),
  };
}

/**
 * 撞限额那一刻跟着在旧号上开跑、当场也撞了的排队消息，在界面上补成这一轮里你插的话：它们不在队列里了，不补就像丢了。
 * 原话已经在会话记录里，换过去由接着跑的那句话一并交代。root：之后再接着跑，是从最后这一条接。
 */
export function showQueued(list, { send, threadId }) {
  if (!list.length) return;
  for (const m of list) send({ type: 'steer', id: 'queued:' + m.turnId, text: m.text, attachments: m.attachments });
  send({ type: 'turn', sessionId: threadId, root: list.at(-1).turnId });
  send({ type: 'queue' });
}

// 认领的轮撞了限额、有号可换：这一轮收掉以后马上无头接着跑（开跑前会先迁到能用的号）。权限档照这条线程正在用的。
// 会话协作挂在这一轮上的（派活的调用、谁发来的话）带过去，由接着跑的那一轮交代；没跑起来就在这里照失败交代，通知也补发
async function goOn({ ctx, histDir, project }, threadId, gen, continues, info) {
  let begun = false;
  const onGen = (next) => {
    begun = true;
    for (const k of ['familyCalls', 'familyTouched']) if (gen[k]) next[k] = new Set(gen[k]);
    if (gen.userTouched) next.userTouched = true;
  };
  try {
    const { runCodexChat } = await import('../codex.mjs');   // 它也引这里，只在用时取
    const policy = threadPolicy(ctx, codexHist.readThreadMeta(threadId, histDir) || {});
    await runCodexChat(null, null, {
      message: '', sessionId: threadId, continues, codexProject: project, attachments: [], attachmentMeta: [], ctx, onGen,
      codexApproval: policy.approvalPolicy, codexSandbox: policy.sandbox, ...(gen.family ? { family: gen.family } : {}),
    });
  } catch (e) { console.warn('[codex] 换号后没能接着跑：', e?.message || e); }
  if (begun) return;
  gen.goesOn = false;
  familyEnded(ctx, gen, info);
  noticeCodexEnd(ctx, gen);
}

// 接一轮：先同步登记到客户端（后面的通知才映射得上），gen 稍后再开——上一轮的 turn/completed 与这一轮的 turn/started
// 常在同一批里读到，那时上一轮的 gen 还没收尾，同会话占不到槽。开 gen 之前来的回调先攒着、服务端请求先等着。
function adopt(server, threadId, turn) {
  const owner = owners.get(threadId);
  // 成员沙箱里的进程可以报任何线程号：登记的主人得就在它这个座位上，不然等于替别人开了一轮（工具、审批都按那个人的来）
  if (!owner || (owner.seat?.key || '') !== (server.seat?.key || '')) return;
  const { ctx, histDir, project, cwd, approvalPolicy, sandbox, accountId, home } = owner;
  // 上一轮正停在提问上：这条线程已经往下走了，那个提问作废，让它收尾腾出槽位
  server.holds?.get(threadId)?.supersede();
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
    if (prev && !prev.done) {
      // 上一轮撞了限额、正等着换号（handover），这一条也当场撞了：交给它换过去一起做，不单开一轮报错
      const settled = prev.settled.then(() => null);
      const lost = await Promise.race([
        settled, result.then((r) => (prev.handover && switchCause(r) ? r : settled)),
        new Promise((r) => { setTimeout(r, 5000).unref?.(); }).then(() => (prev.tookQueue ? settled : null)),
      ]);
      if (lost) {
        const said = early.find(([name, args]) => name === 'onNotification' && args[1]?.item?.type === 'userMessage')?.[1][1].item.content;
        takeUserQueued(threadId, textOf(said));
        dropPass(threadId);
        releaseRun(ctx.key, threadId);
        const content = unpackQueued(said);
        if (said) prev.handover.push({ turnId: turn?.id || '', text: textOf(content), attachments: imageAttachments(content) });   // 目标自己续跑的没有谁的话，接着跑时自然接上
        markReady(false);
        return;
      }
    }
    releaseRun(ctx.key, threadId);
    const run = openCodexGen(null, null, ctx, {
      sessionId: threadId, projectId: project?.id || null, userText: '', accountId, source: 'codex',
      limits: runLimits(ctx, poolSettings()),
    });
    if (!run) {
      // 占不到槽（成员并发已满、同会话还有一轮没收）：停掉 Codex 这一轮，别让它在没人看得见的地方跑；告诉这个人一声
      abort.abort();
      markReady(false);
      busPublish(ctx.key, { type: 'codex.run', sessionId: threadId, live: false, source: 'codex', error: '此会话中 Codex 待继续的消息无法开始：并发 Codex 任务已达上限' });
      return;
    }
    const { gen, send } = run;
    gen.abort.signal.addEventListener('abort', () => abort.abort(), { once: true });
    const lane = owner.seat && openLane(ctx, gen, { billed: dropPass(threadId) }), moved = lane && takeMove(threadId);
    const over = lane?.take(owner.seat);
    lane?.started(threadId);
    if (moved) send(switchEvent(threadId, moved));
    if (over) stopGen(gen, `${over.title}。${over.message}`);
    // 没有发起请求的人在等：卡片 30 分钟没人答就拒掉并停下这一轮（目标续跑时尤其如此）
    // family.origin = auto：Codex 自己续跑的轮，不算「用户在聊」（开工回调按非真人发话处理，不清零连续唤醒等计数）
    Object.assign(gen, { cwd, home, approvalPolicy, sandbox, ctxKey: ctx.key, turnOrigin: null, unattended: true, family: { origin: { kind: 'auto' } } });
    const artifacts = artifactCollector({ cwd, home, uploads: ctx.uploads, threadId });
    const asking = askWait(ctx, { gen, send, enabled: () => behaviorSettings().askWait });
    const { callbacks, state, resume } = streamCallbacks({ send, gen, cwd, artifacts, ctx, quiet: asking.holds, meta: { accountId, adopted: true }, onThread: () => {} });
    const approve = approvals.approvalHandler(ctx, { getGen: () => gen, send, signal: gen.abort.signal, unattended: true });
    let userText = '', identity = '', userAttachments = [];
    // D9：用户排队的那条开出来的轮算真人发话（hooksStarted = 开工回调已经按非真人调过了）
    let human = false, hooksStarted = false;
    const checkHuman = () => {
      if (human || !identity || !takeUserQueued(threadId, identity)) return;
      human = true;
      if (gen.family?.origin?.kind === 'auto') delete gen.family;
      if (hooksStarted) { try { tools.userTurn(ctx, gen); } catch {} }
    };
    live = {
      approve,
      tools: tools.toolCallHandler(ctx, () => gen),
      callbacks: {
        ...callbacks,
        onUsage: (u) => { state.contextUsage = u; callbacks.onUsage(u); },
        onNotification: (method, params) => {
          const item = params?.item;
          if (!identity && item?.type === 'userMessage' && (method === 'item/started' || method === 'item/completed')) {
            identity = textOf(item.content);
            const content = unpackQueued(item.content);
            userAttachments = imageAttachments(content);
            userText = textOf(content);
            gen.userText = userText;
            send({ type: 'queued-user', text: userText, attachments: userAttachments });
            checkHuman();
          }
          asking.note(server, method, params);
          approve.onNotification(method, params);
          callbacks.onNotification(method, params);
        },
      },
    };
    callbacks.onSession(threadId);
    if (turn?.id) callbacks.onTurnStarted(turn.id);
    for (const [name, args] of early.splice(0)) { try { live.callbacks[name](...args); } catch {} }
    markReady(true);
    // 认领的轮同样走轮边界回调（会话协作、拉取请求、电脑连接）：开工在这里，收工在下面 finally 里，各一次
    try { tools.turnStarted(ctx, gen); } catch {}
    hooksStarted = true;
    let r, queued = [];
    try {
      r = await result;
      for (let reply; (reply = await asking.next(r));) {
        if (reply.stopped) { r = { ...r, status: 'interrupted' }; break; }
        resume();
        // 续不上（等答复时进程退出、线程载不回来）按失败收尾：这一轮的消息和已做的事照样要落侧车
        r = await (async () => server.runTurn({
          message: reply.text, threadId, cwd, signal: abort.signal, ...await againParams(server, threadId, owner),
          onServerRequest: [live.tools, live.approve], ...live.callbacks,
          onTurnStarted: (turnId) => { callbacks.onTurnStarted(turnId); asking.started(); },
        }))().catch((e) => ({ text: '', threadId, status: 'failed', isError: true, errorMsg: messageOf(e, 'Codex App Server 调用失败'), usage: null }));
      }
      if (lane) { lane.used(state.turnUsage?.totalTokens); r = lane.settle(r).r; }
      else if (accountId !== HUB_ID && r.status === 'completed' && !r.isError) noteHealthy(accountId);
      else if (switchCause(r) && !gen.stopText) {
        r = withStuck(r, stuck(ctx, accountId, switchCause(r)));
        // 有号可换：后面还排着的会接着在这个号上撞，等它们都收了，一起带过去。压缩这类没有谁的话的轮不替他接着跑
        if (identity && !gen.abort.signal.aborted && nextFor(ctx, { accountId, threadId })) {
          const q = await takeQueued(server, threadId, gen);
          queued = q.list;
          showQueued(queued, { send, threadId });
          gen.goesOn = q.go;
          if (gen.abort.signal.aborted) r = { ...r, status: 'interrupted' };   // 等的时候用户停了：按停下收尾
        }
      }
      if (gen.stopText) r = { ...r, status: 'failed', isError: true, errorMsg: gen.stopText, said: true };
      // Plan 模式只给计划（plan item）、正文为空：同发消息那条路，算正常完成
      if (r.status === 'completed' && !String(r.text || '').trim() && state.planText) r = { ...r, text: state.planText, isError: false, errorMsg: '' };
      const attachments = artifacts.collect(threadId, r.text);
      // 压缩、审查这类轮没有用户消息也没有正文：不是「一问一答」，不落 sidecar、不按失败报
      if (!identity && !String(r.text || '').trim() && r.status === 'completed') {
        send({ type: 'done', result: '', status: 'completed', isError: false, cost: 0, sessionId: threadId, usage: r.usage || undefined, attachments, adopted: true });
        return;
      }
      finishTurn({
        send, histDir, convId: threadId, message: userAttachments.length ? userText : userText || '（Codex 自动续跑）', result: r, attachments,
        meta: { record: turnRecord(gen, state), contextUsage: r.contextUsage || state.contextUsage, projectId: project?.id, projectName: project?.name, userAttachments, assistantAttachments: attachments },
      });
      recordQueued(queued, { threadId, histDir, result: r });
    } catch (e) {
      try { send({ type: 'error', message: 'Codex 调用失败：' + String(e?.message || e) }); } catch {}
    } finally {
      try { tools.turnEnded(ctx, gen, { text: r?.text || '', status: r?.status || 'failed' }); } catch {}
      lane?.close();
      run.close();
      if (gen.goesOn) goOn(owner, threadId, gen, queued.at(-1)?.turnId || gen.rootTurnId || gen.turnId, { text: r?.text || '', status: r?.status || 'failed' });
    }
  })().catch(() => {});
}

/** 某个身份不能再用 Codex 了（账号停用、删除、降档）：忘掉它名下的线程主人，它的线程之后自己续跑的轮不再替它认领。 */
export function forgetOwnersOf(key) {
  for (const [id, o] of owners) if (o?.ctx?.key === key) owners.delete(id);
}
