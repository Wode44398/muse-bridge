// chat.send 从某个会话里调（协作第 3 期 S6；落地方案 2.6）：这次往来也记成一次「调用」（src/collab/calls.mjs），
// 消息带来源信封，对方这一轮收尾时给发起方回执——和会话工具（mcp__sessions__send_message 等）同一个语义。
//
// 什么时候走这里（chat.mjs 判）：env.sessionId 非空（进程内 mcp__bridge__call 带这一轮的会话；agy / Codex 的工具中枢复用同一套工具时
// 带 env.instance；dimensio 走 HTTP、由 http.mjs 只对同机实例凭据认 X-Bridge-Session 头），而且目标不是调用者自己。
// 外部 HTTP 调用（没有会话）一切照旧，不进这个文件。
//
//   · 带 sessionId 的发消息 → 内核 sendFor(direct, receipt)：whenBusy steer → 插进对方这一轮；queue → 在跑时不插话、
//     等这一轮收尾再送（按各家驱动的 ifBusy）；replace → 先停（驱动的 stop）再发，停不下来就不发。
//     别家目标先过驱动的 exists（填错的 agent 不能把别家的会话记进台账，G-核 K1）；消息超过会话间上限直接报错（K3）。
//   · 不带 sessionId 的新开会话 → 照原路开（参数、返回不变），消息套上信封，记一条 kind:'open' 的调用（不挂父子关系、侧栏不缩进）；
//     拿到会话 id 后把调用号挂到那一轮的 gen.familyCalls 上，收尾时内核结案、发回执。
//   · wait > 0 且时限内拿到了最终结果：调用标成 collected，不再发回执（sendFor 的 collecting 选项 + 等的期间 setCollecting 告诉内核
//     「有人在等」）；对方只是本体说完、后台还在跑（'background'）时不标 collected，最终结果靠后续回执（K5）。
//   · 返回形状不变，多一个 callId。

import { randomBytes } from 'node:crypto';
import { OpError } from '../registry.mjs';
import { findGenBySession, genEmit } from '../../runtime/gen.mjs';
import { busPublish } from '../../runtime/bus.mjs';
import { waitForAnswer, sessionQuestions, pendingFor } from '../../runtime/questions.mjs';
import { takeToolApproval } from '../../runtime/tool-approvals.mjs';
import { collabPolicy, turnCwd } from '../../collab/spaces.mjs';
import * as FAMILY from '../../runtime/session-family.mjs';
import { sendFor, reportOf, sessionTitleOf, familyLink, sessionFileOf } from '../../runtime/session-family.mjs';
import { messageBlock, envelopeNonce, crossAgent } from '../../runtime/session-family/envelopes.mjs';
import { newCall, updateCall, callById, setCollecting } from '../../collab/calls.mjs';
import { getDriver, labelOf } from '../../collab/drivers.mjs';
import '../../collab/claude-driver.mjs';   // 登记 Claude 驱动（replace 要它的 stop / state）
import { calledFromSession, genOf } from '../caller-origin.mjs';

const SID_RE = /^[A-Za-z0-9_-]{8,100}$/;
const TERMINAL = new Set(['done', 'error', 'stopped']);
const sleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

// gen 表的键与「这次调用来自哪个会话」挪到 caller-origin.mjs（第 4 期 G3：collab.board_set 也要认调用方），这里转导出
export { sessionCaller } from '../caller-origin.mjs';

/** 目标是不是调用者自己（自己给自己发：照旧走原路，排队 / 插话）。 */
export const isSelf = (caller, agent, sid) => !!caller && caller.agent === (agent || 'claude') && caller.sid === sid;

const attachLines = (list) => (Array.isArray(list) && list.length ? '\n\n附件（服务器上的路径）：\n' + list.slice(0, 20).map((p) => '- ' + String(p)).join('\n') : '');

// 会话之间一条消息的上限（内核的 FAMILY_MAX_MSG；内核那一半合进来之前没有这个导出，按 20000）。超了直接报错，不悄悄截断（G-核 K3）
export const sessionMsgMax = () => { const n = Number(FAMILY.FAMILY_MAX_MSG); return Number.isFinite(n) && n > 0 ? n : 20_000; };
function checkLen(text, withAttach) {
  const max = sessionMsgMax();
  if (text.length > max) {
    throw new OpError('bad_args', `消息太长：现在 ${text.length} 字${withAttach ? '（含附件那几行）' : ''}，会话之间一条最多 ${max} 字。`, {
      hint: '长内容先用 files.write 写进文件，再在消息里给出路径，让对方自己去读。',
    });
  }
  return text;
}
/** 从会话里调 chat.send 给已有会话发消息：消息连附件那几行（附件以路径拼进正文）的长度检查，超了抛 bad_args。返回拼好的正文。 */
export function sessionMessageText(args) {
  const extra = attachLines(args.attachments);
  return checkLen(String(args.message ?? '') + extra, !!extra);
}

// 别家目标在不在（驱动的 exists，约定 ①）：true = 有、属于这个身份；false = 没有；
// undefined = 这次没结论（dimensio 实例没起时回这个，投递自己会把实例拉起来）→ 照常往下走；
// 抛错 / 5 秒没回 = 确认不了 → null（不发）。驱动没有 exists 的也当没结论。
const EXISTS_TIMEOUT_MS = 5_000;
async function existsVia(d, ctx, sid) {
  if (!d || typeof d.exists !== 'function') return undefined;
  let timer = null;
  try {
    const r = await Promise.race([
      Promise.resolve().then(() => d.exists(ctx, sid)),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('超时')), EXISTS_TIMEOUT_MS); if (timer.unref) timer.unref(); }),
    ]);
    return r === true ? true : r === false ? false : undefined;
  } catch { return null; } finally { clearTimeout(timer); }
}
const ignoredNote = (args, keys) => {
  const hit = keys.filter((k) => args[k] !== undefined && args[k] !== false && args[k] !== '');
  return hit.length ? `会话之间发消息时 ${hit.join(' / ')} 不适用，已忽略（对方用它自己的设置）` : '';
};

/**
 * 带 sessionId：经内核发给那个会话。deps = { turnResult, pendingOf, stopFallback(agent, sid) }（chat.mjs 给）。
 */
export async function sendFromSession(ctx, args, env, caller, deps) {
  const agent = args.agent || 'claude';
  const sid = String(args.sessionId || '');
  if (!SID_RE.test(sid)) throw new OpError('bad_args', 'sessionId 格式不对', { hint: '会话 id 来自 sessions.list / chat.send 的返回' });
  const text = sessionMessageText(args);
  const d = getDriver(agent);
  if (agent === 'claude') {
    if (!findGenBySession(ctx.key, sid) && !sessionFileOf(ctx, sid)) throw new OpError('not_found', '没有这个会话', { hint: '会话 id 来自 sessions.list' });
  } else {
    if (!d) throw new OpError('unavailable', `「${agent}」没装或没开`);
    // 先确认这一家真有这个会话（G-核 K1）：会话 id 都是 UUID，格式拦不住填错的 agent；不确认就发，台账会把别家的会话记成这一家的
    const ex = await existsVia(d, ctx, sid);
    if (ex === false) throw new OpError('not_found', `${agent} 那边没有这个会话`, { hint: `会话 id 来自 sessions.list（agent:"${agent}"）；是不是 agent 填错了` });
    if (ex === null) throw new OpError('unavailable', '暂时确认不了这个会话在不在，没发', { hint: '过一会儿再试；或者先用 sessions.list 核对会话 id 和 agent' });
    // ex === undefined（这次没结论）：照常往下走，投递那一步自己会处理（比如把 dimensio 实例拉起来）
  }
  if (args.whenBusy === 'replace') await stopFirst(ctx, agent, sid, d, deps, env.signal);
  if (env.signal?.aborted) throw new OpError('failed', '你这一轮被停下了，消息没发');
  const waiting = args.wait > 0;
  // collecting：内核在记这条调用时就标上「发起方在等结果」（投递之前），对方秒完也不会多发回执。内核那一半合进来之前这个选项不认，
  // 由 waitCall 里的 setCollecting 兜着；合进来之后以这个选项为准
  const r = await sendFor(ctx, { agent: caller.agent, sid: caller.sid, cwd: caller.cwd, gen: caller.gen }, {
    // existsChecked：上面已经问过 exists（Claude 目标查过 gen 表 / 会话文件），内核不再问一遍（内核那边同时在加这个选项，之前多带无害）
    to: `${agent}:${sid}`, text, ifBusy: args.whenBusy === 'queue' ? 'queue' : 'steer', direct: true, receipt: true, existsChecked: true, ...(waiting ? { collecting: true } : {}),
  });
  if (r && r.callId && waiting && (!r.ok || r.how === 'held')) setCollecting(ctx, r.callId, false);   // 没发出 / 扣着、不等：撤掉「有人在等」
  if (!r || !r.ok) {
    const reason = (r && r.reason) || '没送到';
    throw new OpError(/找不到会话/.test(reason) ? 'not_found' : /Desktop|终端/.test(reason) ? 'conflict' : 'failed', reason);
  }
  const callId = r.callId;
  const note = ignoredNote(args, ['model', 'effort', 'ultracode', 'permissionMode', 'worktree', 'project']);
  const base = { sessionId: sid, ...(callId ? { callId } : {}) };
  const receiptNote = '对方这一轮收尾时会给你回执（不用一直等）';
  if (r.how === 'held') {
    return { ...base, status: 'queued', held: true, note: '对方连续自动续的轮数到上限了，消息先扣着，等用户在那个会话里发话后一起送' + (note ? '；' + note : ''), next: '不用等；用户接手后它才会处理' };
  }
  if (waiting && callId) {
    const got = await waitCall(ctx, { agent, sid, callId, how: r.how, seconds: args.wait, signal: env.signal }, deps);
    if (got) return { ...got, callId, ...(note && !got.note ? { note } : {}) };
  }
  const how = r.how;
  if (how === 'inserted') return { ...base, status: 'steered', note: '已插进正在跑的这一轮；' + receiptNote + (note ? '；' + note : ''), next: 'chat.wait 等这一轮结束，或等回执' };
  if (how === 'queued') return { ...base, status: 'queued', note: '对方这一轮结束后送进去；' + receiptNote + (note ? '；' + note : ''), next: '等回执，或之后 chat.wait' };
  const running = agent === 'claude' ? partialOf(ctx, sid, deps) : null;
  return { ...base, status: 'running', ...(running || {}), note: receiptNote + (note ? '；' + note : ''), next: 'chat.wait 等结果，或等回执' };
}

function partialOf(ctx, sid, deps) {
  try {
    const g = findGenBySession(ctx.key, sid);
    if (!g || g.done) return null;
    const t = deps.turnResult(ctx, sid, g);
    return t && t.partial ? { partial: t.partial } : null;
  } catch { return null; }
}

// replace：先停掉对方这一轮（驱动的 stop；没有就走那一家的 chat.stop），最多等 10 秒它真停下
async function stopFirst(ctx, agent, sid, d, deps, signal) {
  let working = false;
  try { working = d?.state?.(ctx, sid) === 'working'; } catch {}
  if (!working) return;
  try {
    if (d && typeof d.stop === 'function') await d.stop(ctx, sid);
    else if (deps.stopFallback) await deps.stopFallback(agent, sid);
  } catch (e) { throw new OpError('failed', '停不下对方这一轮：' + ((e && e.message) || e)); }
  const until = Date.now() + STOP_WAIT_MS;
  while (Date.now() < until && !signal?.aborted) {
    let w = false;
    try { w = d?.state?.(ctx, sid) === 'working'; } catch {}
    if (!w) return;
    await sleep(200, signal);
  }
  // 调用方自己被停了：不发，直接结束
  if (signal?.aborted) throw new OpError('failed', '你这一轮被停下了，消息没发（已经请求对方停下）');
  // 到点还在跑：不发（发出去会插进 / 排在一轮停不下来的对话后面，和「replace」的意思不符）
  throw new OpError('conflict', `已经请求对方停下，它 ${Math.round(STOP_WAIT_MS / 1000)} 秒内还没停，可能稍后才停；这条新消息没有发`, { hint: '稍后再试，或改用 whenBusy:"queue" 等它这一轮结束' });
}
let STOP_WAIT_MS = 10_000;
/** 测试用：换掉 replace 等对方停下的时限（null = 复原 10 秒）。 */
export function _setStopWait(ms) { STOP_WAIT_MS = ms == null ? 10_000 : ms; }

// 等这条调用结案（对方处理它的那一轮收尾）：拿到了就标 collected、回最终结果；Claude 目标这一轮在等人回答就先回 needs_input；
// 到点 / 调用方被停返回 null（之后收尾照常回执）。等的期间 setCollecting：内核结案时不发回执。
async function waitCall(ctx, { agent, sid, callId, how, seconds, signal }, deps) {
  const deadline = Date.now() + Math.max(0, seconds) * 1000;
  setCollecting(ctx, callId, true);
  try {
    for (;;) {
      const c = callById(ctx, callId);
      if (!c) return null;
      if (c.endedAt) {
        // 对方本体这一轮说完了、后台还在跑（驱动 state 回 'background'）：等到的只是阶段结果。不标 collected——
        // 后台跑完自动续的那一轮收尾时内核补一条后续回执，最终结果靠它（G-核 K5）
        let bg = false;
        try { bg = getDriver(agent)?.state?.(ctx, sid) === 'background'; } catch {}
        const fin = await finalOf(ctx, { agent, sid, callId, c }, deps);
        if (bg) return { ...fin, background: true, note: '对方本体这一轮说完了，后台还在跑；这是阶段结果，最终结果会以回执送到（不用一直等）' };
        updateCall(ctx, callId, { state: 'collected' });
        return fin;
      }
      if (agent === 'claude' && (how === 'inserted' || how === 'woke')) {
        const g = findGenBySession(ctx.key, sid);
        if (g && !g.done) {
          const t = deps.turnResult(ctx, sid, g);
          if (t && t.status === 'needs_input') return t;
        }
      }
      if (Date.now() >= deadline || signal?.aborted) return null;
      await sleep(Math.min(400, Math.max(50, deadline - Date.now())), signal);
    }
  } finally { setCollecting(ctx, callId, false); }
}

const STATUS_OF = { done: 'done', failed: 'error', stopped: 'stopped', refused: 'error' };
async function finalOf(ctx, { agent, sid, callId, c }, deps) {
  if (agent === 'claude') {
    const g = findGenBySession(ctx.key, sid);
    const mine = g && g.done && ((g.family && Array.isArray(g.family.calls) && g.family.calls.includes(callId)) || (g.familyCalls && g.familyCalls.has(callId)));
    if (mine) { try { return deps.turnResult(ctx, sid, g); } catch {} }
  }
  let reply = '';
  try { reply = String((await reportOf(ctx, sid, 20_000, agent)) || ''); } catch {}   // 显式带上目标那一家（集成修补 E2）
  const status = STATUS_OF[c.state] || 'done';
  return { sessionId: sid, status, reply: reply || c.result || '', ...(status === 'error' ? { error: c.result || '这一轮出错了' } : {}) };
}

// —— 不带 sessionId：新开会话，记成 kind:'open' 的调用 ——

/**
 * 开新会话之前：记调用、套信封。返回 { callId, message, wait, attached } 或 null（没有数据目录 / 记不下：按原样开，不套信封）。
 */
export async function beginOpen(ctx, caller, agent, args) {
  let title = '';
  // 发起方的标题按它自报的那一家问（没往来过的别家会话，内核的标题链会被当成 Claude 去翻 transcript；集成修补 E2）
  try { title = String((await sessionTitleOf(ctx, caller.sid, caller.agent)) || ''); } catch {}
  const name = familyLink(ctx, caller.sid)?.name || '';
  checkLen(String(args.message ?? ''), false);   // 长度检查只算消息本身（新开会话时附件不拼进正文；超了抛错，什么都不记）
  const msg = String(args.message);
  const firstLine = msg.split(/\r?\n/).find((l) => l.trim()) || '';
  const call = newCall(ctx, {
    kind: 'open', from: { agent: caller.agent, sid: caller.sid, title, name }, to: { agent, sid: null, title: '', name: '' },
    brief: { title: firstLine.trim().slice(0, 60), text: msg }, ws: caller.cwd || '', receipt: true, state: 'starting',
  });
  if (!call) return null;
  const nonce = envelopeNonce();
  let message = messageBlock({ from: caller.sid, fromAgent: caller.agent, fromName: name, fromTitle: title, relation: 'linked', text: msg, call: call.id }, nonce, agent);
  // 别家（agy / Codex）的首条消息套上那一家的转来前缀与措辞改写（驱动的 relayText；前端据此认出是转来的，集成修补 E5）
  try { const d = agent !== 'claude' ? getDriver(agent) : null; if (d && typeof d.relayText === 'function') message = String(d.relayText(message)); } catch {}
  if (crossAgent(caller.agent, agent)) updateCall(ctx, call.id, { nonces: [nonce] });
  const wait = Number(args.wait) > 0;
  if (wait) setCollecting(ctx, call.id, true);
  return { callId: call.id, message, wait, attached: false };
}

/** 拿到新会话的 id：补上调用的 to、挂到那一轮的 gen.familyCalls（收尾时内核据此结案、发回执）。这一轮已经收尾了就不挂。 */
export function attachOpen(ctx, open, agent, sid) {
  if (!open || !sid) return;
  try {
    const c = callById(ctx, open.callId);
    updateCall(ctx, open.callId, { to: { sid }, ...(c && c.state === 'starting' ? { state: 'running' } : {}) });
    const g = genOf(ctx, agent, sid);
    if (g && !g.done) { (g.familyCalls ||= new Set()).add(open.callId); open.attached = true; }
  } catch {}
}

/**
 * 开完（拿到了返回）：最终结果已在手（done / error / stopped）就标 collected（这一轮在挂上调用号之前就收尾的，顺手结案）；返回多带 callId。
 * 挂调用号时那一轮已经收尾、返回里却还是「在跑」（agy / Codex 的 send 先回、那一轮随后秒完；Claude 的 gen 被挤出了 gen 表）：
 * 这条调用不会再有人结案，当场结案——把那一轮的最终回答直接放进这次的返回（等同回执的内容），标 collected（G-核）。
 */
export async function finishOpen(ctx, open, agent, res) {
  if (!open) return res;
  try {
    if (res && res.sessionId && !open.attached) attachOpen(ctx, open, agent, res.sessionId);
    const ended = res && res.sessionId && !open.attached && !TERMINAL.has(res.status) && res.status !== 'needs_input' ? turnEnded(ctx, agent, res.sessionId) : null;
    if (ended) {
      // 结局按那一轮真实的写（出错 / 被停 / 做完）：gen 表里有它就看它的事件；没有（别家 / 被挤出表）只拿得到最后一条回答，按做完算
      let reply = '';
      try { reply = String((await reportOf(ctx, res.sessionId, 20_000, agent)) || ''); } catch {}
      const o = ended.gen ? outcomeOfGen(ended.gen) : { status: 'done', text: '' };
      const NOTE = { done: '新会话这一轮已经做完了', error: '新会话这一轮出错了', stopped: '新会话这一轮被停下了' };
      res = { ...res, status: o.status, reply: reply || o.text, ...(o.status === 'error' ? { error: o.text || reply || '这一轮出错了' } : {}), note: NOTE[o.status] + '，结果就在这里（不会再有回执）' };
      delete res.partial; delete res.next; delete res.startedAt;
    }
    if (res && TERMINAL.has(res.status)) {
      const c = callById(ctx, open.callId);
      updateCall(ctx, open.callId, {
        state: 'collected',
        ...(c && !c.endedAt ? { endedAt: Date.now(), turns: (c.turns || 0) + 1, result: String(res.reply || res.error || '') } : {}),
        ...(res.sessionId && c && !c.to.sid ? { to: { sid: res.sessionId } } : {}),
      });
    }
  } catch {} finally { setCollecting(ctx, open.callId, false); }
  return { ...res, callId: open.callId };
}

// 新开会话那一轮是不是已经收尾：gen 表里有它就看 done（回 { gen }，结局从它的事件取）；没有（别家 gen 不在 bridge 的表里 /
// Claude 的 gen 被挤出了表）就问驱动，明确空闲才算（回 { gen: null }）。没收尾回 null
function turnEnded(ctx, agent, sid) {
  const g = genOf(ctx, agent, sid);
  if (g) return g.done ? { gen: g } : null;
  try { return getDriver(agent)?.state?.(ctx, sid) === 'idle' ? { gen: null } : null; } catch { return null; }
}
// 一轮的结局（从 gen 的事件末尾往前找终止事件，口径同 runtime/notices.mjs turnOutcome）：{ status: done|error|stopped, text }
function outcomeOfGen(g) {
  const evs = Array.isArray(g && g.events) ? g.events : [];
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i];
    if (!e || typeof e !== 'object') continue;
    if (e.type === 'interrupted') return { status: 'stopped', text: '' };
    if (e.type === 'done') return { status: e.isError ? 'error' : 'done', text: String(e.result || '') };
    if (e.type === 'error') return { status: 'error', text: [e.title, e.message].filter(Boolean).join('：') };
  }
  return { status: g && g.done ? 'stopped' : 'done', text: '' };
}

/** 没开成：调用记失败。 */
export function failOpen(ctx, open, err) {
  if (!open) return;
  try { updateCall(ctx, open.callId, { state: 'failed', result: String((err && err.message) || err || '') }); } catch {}
  setCollecting(ctx, open.callId, false);
}

// —— 「先问我」的兜底确认（Claude 会话里的 mcp__bridge__call → chat.send；mcp/bridge-tools.mjs 在调操作之前问）——
// 主闸是权限审批卡（runtime/permissions.mjs 的 collabAsk，S5d）：命中时逐次弹卡、批准按 tool_use_id 记进 tool-approvals.mjs。
// 自动 / 绕过权限模式下 CLI 不为 MCP 工具调 canUseTool，审批卡不出现，所以这里再认一次：审批卡批过这一次就放行，
// 否则弹一张问答卡（同 pr-tools 的 confirmByUser；5 分钟没人答、点「不允许」都按不发）。
// 只在这次 chat.send 会走内核（目标不是自己）、发起方的工作目录落在开着 askFirst 的协作空间里时问；协作空间外一切不变。
// 判断只做常数级的事（collabPolicy 有按文件修改时间失效的缓存）；出错按不拦处理、记日志。
export const BRIDGE_CALL_TOOL = 'mcp__bridge__call';
const ALLOW = '允许';
const ASK_REFUSED = '没发：这个文件夹的协作空间开着「先问我」，用户没有同意这条消息（或没人回答）。在回复里用一句话说明想发给谁、发什么，等用户决定。';

/** 要不要问：会话里调的 chat.send、目标不是自己、发起方所在协作空间开着「先问我」。判断本身出错按要问（同 session-tools 的 confirmCollab 口径）。 */
export function chatSendNeedsAsk(ctx, gen, args = {}) {
  if (!ctx || !gen || !gen.sessionId) return false;
  const a = args && typeof args === 'object' ? args : {};
  if (a.sessionId && (a.agent || 'claude') === 'claude' && String(a.sessionId) === gen.sessionId) return false;   // 发给自己
  try {
    const cwd = turnCwd(ctx, gen);   // 同权限闸与会话工具（集成修补 E6）
    if (!cwd) return false;
    const p = collabPolicy(ctx, cwd, 'claude');
    return !!(p && p.on && p.askFirst);
  } catch (e) {
    console.warn('[agent-api] 判 chat.send 的「先问我」出错，按要问处理：', (e && e.message) || e);
    return true;
  }
}

/**
 * bridge-tools 调：返回 null = 放行；字符串 = 不发（给模型的说明）。
 * ctx = 这一轮的 ctx；gen = 这一轮；args = chat.send 的参数；toolUseId = 这次工具调用的 id（extra._meta['claudecode/toolUseId']）。
 */
export async function askFirstForChatSend(ctx, gen, args, toolUseId) {
  if (!chatSendNeedsAsk(ctx, gen, args)) return null;
  try {
    if (takeToolApproval(toolUseId, BRIDGE_CALL_TOOL, ctx.key)) return null;   // 审批卡上已经允许过这一次
    if (gen.done) return ASK_REFUSED;
    const a = args || {};
    // 问句与选项说明只给用户看（卡片、在跑表的 need.text、通知横幅）：措辞中性，同 mcp/session-tools.mjs 的派发确认卡；选项名「允许」「不允许」是判定依据，别改
    const fam = a.agent && a.agent !== 'claude' ? labelOf(a.agent) + ' ' : '';   // 家名用显示名（Antigravity / Codex），不把内部 id 放上卡
    const question = a.sessionId ? `Claude 请求向${fam ? ' ' + fam : ''}会话「${String(a.sessionId).slice(0, 8)}」发送一条消息，是否允许？` : `Claude 请求新开${fam ? ' ' + fam : ''}会话并交代任务，是否允许？`;
    // 「允许」那一项的说明：固定前缀 + 正文开头（正文是模型写的，开头可以写成误导的话；四家一个样）
    const body = String(a.message || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const detail = body ? (a.sessionId ? '发送内容：' : '交代内容：') + body : '';
    const qid = 'cfq-' + randomBytes(6).toString('hex');
    const questions = [{ header: '派发确认', question, multiSelect: false, options: [{ label: ALLOW, description: detail }, { label: '不允许', description: '跳过这一步' }] }];
    const sid = gen.sessionId;
    genEmit(gen, { type: 'question', qid, questions });
    sessionQuestions.set(sid, { qid, kind: 'question', ownerKey: ctx.key, questions, ts: Date.now() });
    busPublish(ctx.key, { type: 'question', sessionId: sid, pending: true });
    let ans = null;
    try { ans = await waitForAnswer(qid, gen.abort && gen.abort.signal, ASK_WAIT_MS, ctx.key); } catch {}
    sessionQuestions.delete(sid, qid);
    busPublish(ctx.key, { type: 'question', sessionId: sid, pending: pendingFor(sid, ctx.key) });
    const answers = ans && !ans.cancelled && Array.isArray(ans.answers) ? ans.answers : null;
    genEmit(gen, { type: 'answer', qid, answers, cancelled: !answers });
    const sel = answers && answers[0] && Array.isArray(answers[0].selected) ? answers[0].selected : [];
    return sel.includes(ALLOW) ? null : ASK_REFUSED;
  } catch (e) {
    // 已经判定要问了：问的过程出错按不发（同 confirmCollab，抛错即不做）
    console.warn('[agent-api] chat.send 的「先问我」确认出错，按不发处理：', (e && e.message) || e);
    return ASK_REFUSED;
  }
}

// —— chat.answer：从会话里调时，不能替用户答「先问我」协作空间里的卡（G-核 K2 的同类旁门）——
export const ANSWER_FROM_SESSION = '没答：这个文件夹开着「先问我」，这张卡要用户本人点。用一句话告诉用户有卡在等他，不要换别的路子替他答。';
/**
 * 返回 null = 放行；字符串 = 拒绝的说明。只在从会话里调时判（caller-origin.mjs）；外部调用照旧。
 * 卡属于哪个会话、那个会话的工作目录 → collabPolicy（那一家）开着 askFirst 就拒。
 *   · Claude 的卡：按卡 id 在待回答台账（sessionQuestions）里找会话，目录取这一轮的（turnCwd）；
 *   · 别家的卡：deps.foreignPending(agent) = 那一家 chat.pending 的列表（条目带 id、sessionId），目录问驱动的 sessionCwd。
 * 找不到卡 / 拿不到目录：不拦（让原来的路径照常报「没有这张卡」等）；判断出错也不拦、记日志。
 */
export async function answerBlockedFromSession(ctx, args, env, deps = {}) {
  if (!calledFromSession(env)) return null;
  try {
    const agent = args.agent || 'claude';
    const id = String(args.id || '');
    let sid = '', cwd = '';
    if (agent === 'claude') {
      for (const s of sessionQuestions.keysFor(ctx.key)) {
        if (sessionQuestions.list(s).some((e) => e && e.qid === id)) { sid = s; break; }
      }
      if (!sid) return null;
      const g = findGenBySession(ctx.key, sid);
      cwd = g ? turnCwd(ctx, g) : '';
    } else {
      if (typeof deps.foreignPending !== 'function') return null;
      const list = await deps.foreignPending(agent);
      const rid = id.split(':').pop();
      const it = (Array.isArray(list) ? list : []).find((p) => p && (String(p.id) === id || String(p.id) === rid));
      if (!it || !it.sessionId) return null;
      sid = String(it.sessionId);
      try { cwd = String(getDriver(agent)?.sessionCwd?.(ctx, sid) || '') || String(genOf(ctx, agent, sid)?.cwd || ''); } catch { cwd = ''; }
    }
    if (!cwd) return null;
    const p = collabPolicy(ctx, cwd, agent);
    return p && p.on && p.askFirst ? ANSWER_FROM_SESSION : null;
  } catch (e) {
    console.warn('[agent-api] 判 chat.answer 能不能从会话里答出错，按不拦处理：', (e && e.message) || e);
    return null;
  }
}
let ASK_WAIT_MS = 300_000;
/** 测试用：换掉问答卡的等待时长（null = 复原 5 分钟）。 */
export function _setAskWait(ms) { ASK_WAIT_MS = ms == null ? 300_000 : ms; }
