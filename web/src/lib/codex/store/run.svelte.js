// 发消息、在跑的轮、按帧放字、停止、插话、稍后发送、审批作答、重连。
//
// 一条线程同时只有一轮在跑；不同线程可以同时跑（后端每个会话一个 gen）。每轮的 SSE 事件归进它自己线程的那一份，
// 和你正在看哪条线程无关。新线程在 session 事件给出真 id 之前挂在 NEW 那份上。
//
// 呈现：网络 SSE 和屏幕上出字是解耦的——宿主按积压量匀速放字（72–320 字/秒，收尾时 0.55 秒内放完），
// 终态等显示缓冲排空再收口，所以小球和光标会领着最后几个字走完再收起。

import { startChat, resumeActive } from '../../sse.js';
import { noteFsChange } from '../../fsSync.svelte.js';
import { noteCodexAgentBrowser } from '../../dock.svelte.js';
import { busOn } from '../../bus.js';
import { t, tr } from '../../i18n.js';
import { codexApi } from '../api.js';
import { api } from '../../api.js';
import { newTurn, applyEvent, keepAsked, userImages, liveHead, sameAsLastMid } from '../turns.js';
import { haptic, processHaptic, resetProcessHaptic, chime } from '../feedback.js';
import { reduced } from '../motion.js';
import { ui } from '../../state.svelte.js';
import { codex, NEW, threadOf, blankThread, lastTurn } from './state.svelte.js';
import { PERMS, permOf, loadPool, loadUsage, loadModels, speedOf, powerOf, restoreSelection, modelGroups, findModel } from './catalog.svelte.js';
import { refreshSessions, ctxOf, errText, loadThread } from './sessions.svelte.js';
import { prewarmUsed } from './warm.js';

/** 正在跑的：线程对象 -> { handle, turn, pending, budget, lastAt } */
const runs = new Map();
let frame = 0;

// viewing：这条线程是 Codex 页当前打开的那条（侧栏不记未读、额度跟着刷）。
// watching：你此刻真看着它——Codex 页在前台（不是切到了别的分页、没被设置盖住）且开着的就是这条。
// 吐字震动、过程轻震、完成震动只认 watching：Codex 在后台接着跑时，别的分页里不该跟着震；提示音反过来，看不见时才响。
const viewing = (th) => codex.view === 'threads' && (codex.sessionId || '') === (th.id || '') && typeof document !== 'undefined' && !document.hidden;
const watching = (th) => viewing(th) && ui.screen === 'chatgpt' && !ui.settingsOpen;

/* ---------------- 按帧放字 ---------------- */

function safeEnd(text, wanted) {
  let end = Math.min(text.length, Math.max(0, wanted));
  if (end > 0 && end < text.length) {
    const c = text.charCodeAt(end - 1);
    if (c >= 0xd800 && c <= 0xdbff) end += 1;
  }
  return end;
}

function tick(now) {
  frame = 0;
  let more = false;
  const flushAll = typeof document !== 'undefined' && (document.visibilityState !== 'visible' || reduced());
  for (const [th, r] of runs) {
    const turn = r.turn;
    const total = turn.answer.length;
    const shown = turn.shown < 0 ? total : turn.shown;
    if (flushAll) {
      turn.shown = total;
    } else if (shown < total) {
      if (!r.lastAt) r.lastAt = now - 34;
      const elapsed = Math.min(80, now - r.lastAt);
      if (elapsed < 28) { more = true; continue; }
      r.lastAt = now;
      const backlog = total - shown;
      let cps = Math.min(320, 72 + backlog * 1.5);
      if (r.pending) cps = Math.max(cps, backlog / 0.55);
      r.budget += cps * elapsed / 1000;
      const n = Math.max(1, Math.floor(r.budget));
      r.budget = Math.max(0, r.budget - n);
      const end = safeEnd(turn.answer, shown + n);
      const piece = turn.answer.slice(shown, end);
      turn.shown = end;
      if (/\S/.test(piece) && watching(th)) haptic('text');
    }
    if (turn.shown < turn.answer.length) { more = true; continue; }
    r.lastAt = 0;
    r.budget = 0;
    if (r.pending) settle(th, r);
  }
  if (more) schedule();
}

function schedule() {
  if (!frame && typeof requestAnimationFrame !== 'undefined') frame = requestAnimationFrame(tick);
}

/* ---------------- 事件 ---------------- */

function moveNewThread(th, sid) {
  if (th.id || !sid) return;
  th.id = sid;
  codex.threads[sid] = th;
  if (codex.threads[NEW] === th) codex.threads[NEW] = blankThread('');
  if (!codex.sessionId && codex._pendingNew === th) codex.sessionId = sid;
  codex._pendingNew = null;
  // 侧栏先放一行（标题先用你的第一句），列表随后从服务端补齐
  if (!codex.sessions.some((s) => s.id === sid)) {
    const first = th.turns[0]?.user?.text || '';
    codex.sessions = [{ id: sid, title: first.slice(0, 60), mtime: Date.now(), projectId: th.projectId, workspacePath: th.workspacePath, projectName: '' }, ...codex.sessions];
  }
  if (!th.title) th.title = (th.turns[0]?.user?.text || '').slice(0, 60);
}

function onEvent(th, r, ev) {
  if (ev?.type === 'attach') {
    // 重连会把这一轮从头重放一遍：清掉已收的，保留你的话（或轮头转来卡）
    const old = r.turn;
    let user = old.user;
    let relay = old.relay;
    if (!user?.text && !user?.attachments?.length && !relay && ev.userText) {
      const head = liveHead(ev.userText);
      user = { text: head.text, attachments: [] };
      if (head.relay) relay = head.relay;
    }
    const fresh = newTurn({ text: user?.text || '', attachments: user?.attachments || [], live: true });
    fresh.key = old.key;
    fresh.startedAt = ev.startedAt || (Number.isFinite(ev.elapsedMs) ? Date.now() - ev.elapsedMs : 0) || old.startedAt;
    Object.assign(old, { ...fresh, user, ...(relay ? { relay } : {}) });
    r.budget = 0;
    r.lastAt = 0;
    resetProcessHaptic();
    return;
  }
  if (TERMINAL.has(ev?.type)) {
    // 终态先压着：等屏幕上的字放完再收口（尾巴 0.55 秒内放完），小球领着最后几个字走完再收起
    if (ev.result) {
      const res = String(ev.result);
      if (r.turn.answer) {
        if (res.length > r.turn.answer.length) r.turn.answer = res;
      } else if (!sameAsLastMid(r.turn, res)) {
        r.turn.answer = res;
      }
    }
    r.pending = ev;
    schedule();
    return;
  }
  if (ev?.type === 'queued-user') {
    r.turn.user = { text: ev.text || '', attachments: ev.attachments || [] };
    loadQueue(th);
    return;
  }
  const hadAnswer = !!r.turn.answer;
  const out = applyEvent(r.turn, ev);
  if (hadAnswer && !r.turn.answer) {
    r.budget = 0;
    r.lastAt = 0;
  }
  if (out.session) {
    const s = out.session;
    if (s.workspacePath) { th.workspacePath = s.workspacePath; th.projectId = 'projectless'; }
    moveNewThread(th, s.sessionId);
    if (s.accountId) th.accountId = s.accountId;
    // 认领的轮可能不带型号。重连还会重放同一轮，不能把之后收到的设置退回去。
    if (s.model && !r.selectionReceived) {
      r.selectionReceived = true;
      th.last = { model: s.model, effort: s.effort, ultra: s.ultra === true, serviceTier: s.serviceTier, sandbox: s.sandbox, approvalPolicy: s.approvalPolicy };
      if (th.pendingSelection === r.sentSelection) th.pendingSelection = null;
      restoreSelection(th);
    }
    if (viewing(th)) loadUsage(th.accountId);
  }
  if (out.row?.kind === 'tool' && /bridge[_-]?browser/i.test(out.row.ns) && out.row.args?.url) noteCodexAgentBrowser(out.row.args.url);
  if (ev.type === 'tool' && ev.tool?.kind === 'mcp' && /bridge[_-]browser/i.test(String(ev.tool.server || ''))) noteCodexAgentBrowser(ev.tool.url || 'about:blank');
  if (out.haptic?.startsWith('tick:')) { if (watching(th)) processHaptic(out.haptic.slice(5)); }
  if (out.ask) {
    th.ask = { ...out.ask, kind: out.ask.type === 'perm_request' ? 'perm' : 'question' };
    if (watching(th)) haptic('tick');
  }
  if (out.askClosed && th.ask?.qid === out.askClosed.qid) th.ask = null;
  if (out.rateLimits?.limits && (!codex.usageAccount || codex.usageAccount === out.rateLimits.accountId)) {
    codex.usage = { ...out.rateLimits.limits, accountId: out.rateLimits.accountId };
    codex.usageAccount = out.rateLimits.accountId || codex.usageAccount;
  }
  if (out.ctx) th.ctx = ctxOf(out.ctx);
  if (out.queue && th.id) loadQueue(th);
  if (out.fs) noteFsChange(out.fs);
  if (out.accountSwitch) { th.accountId = out.accountSwitch.to || th.accountId; loadPool(); }
  if (ev.type === 'text') schedule();
}

const TERMINAL = new Set(['done', 'interrupted', 'error']);

function settle(th, r) {
  const ev = r.pending;
  r.pending = null;
  applyEvent(r.turn, ev);
  runs.delete(th);
  th.running = false;
  if (th.queue?.length) loadQueue(th);
  if (th.ask && (ev.type !== 'done')) th.ask = null;
  r.turn.shown = -1;
  // 历史载入也会还原 done，只有实时收尾的轮可以触发预测。
  r.turn.predictable = ev.type === 'done' && !!r.turn.id && !r.nextRun && !r.turn.planText;
  const hapticKind = ev.type === 'done' ? 'done' : ev.type === 'error' ? 'error' : 'click';
  if (watching(th)) haptic(hapticKind);
  // 不在看这条线程（后台、别的线程、别的页面）时跑完：侧栏记一个蓝点，响一声
  const away = !watching(th) || (typeof document !== 'undefined' && !document.hasFocus?.());
  if (th.id && !watching(th)) codex.unread = { ...codex.unread, [th.id]: ev.type === 'error' || ev.type === 'interrupted' ? 'error' : 'done' };
  if (away && ev.type !== 'interrupted' && !r.turn.adopted) chime();
  if (th.id) { const l = { ...codex.liveRuns }; delete l[th.id]; codex.liveRuns = l; }
  refreshSessions();
  if (viewing(th)) loadUsage(th.accountId);
  // 下一轮可能在上一轮的尾字动画结束前已经开跑，总线只通知一次。
  if (r.nextRun) {
    const next = r.nextRun;
    codex.liveRuns = { ...codex.liveRuns, [th.id]: next };
    attach(th.id, next.userText || '', next.startedAt || 0, next.relaySource || null);
  }
}

function handlersFor(th, r) {
  return {
    onEvent: (ev) => onEvent(th, r, ev),
    onError: (e) => onEvent(th, r, { type: 'error', message: errText(e, t('连接失败，请重试')), status: e?.status || '' }),
    onReconnecting: () => {},
    onClose: () => {
      // 连接断了又没收到终态（服务端重启这类）：按停止收口，别让小球一直转
      if (runs.get(th) === r && !r.pending) onEvent(th, r, { type: 'interrupted' });
    },
  };
}

/* ---------------- 发送 ---------------- */

/**
 * 在正在看的线程上开一轮：你的话先上屏、占住这条线程，请求参数按此刻的选择定好（模型、强度、权限档在开跑那一刻就定，
 * 之后再改选择器不影响这一轮）。返回 { th, r, params(attachments) }；开不了（已经在跑）返回 null。
 */
function openTurn(msg, attachments) {
  const isNew = !codex.sessionId;
  const th = threadOf(codex.sessionId);
  if (runs.has(th)) return null;
  th.error = '';
  if (isNew) { th.projectId = codex.projectId || 'projectless'; codex._pendingNew = th; prewarmUsed(); }
  const turn = newTurn({ text: msg, attachments, live: true });
  th.turns.push(turn);
  const live = th.turns[th.turns.length - 1];     // 推进数组后拿回代理过的那份，之后改它界面才跟着动
  th.running = true;
  th.ask = null;
  resetProcessHaptic();
  haptic('click');
  const perm = PERMS[permOf()] || PERMS.auto;
  const power = powerOf();
  // 旧线程的设置还没读到时，沿用服务端的选择，避免发送上一条线程的档位。
  const inherit = !isNew && !th.pendingSelection &&
    (th.last?.model ? th.last.model !== codex.model : !th.loaded);
  const base = {
    agent: 'codex',
    message: msg,
    sessionId: codex.sessionId || undefined,
    codexModel: inherit ? undefined : codex.model || undefined,
    codexEffort: inherit ? undefined : power.effort || undefined,
    codexUltra: inherit ? undefined : power.checked,
    // 生效的速度档（'standard' / 'fast' / 'ultrafast'）：服务端按号池（fast → priority）/ 模型中心（型号名后缀）各自落地
    codexServiceTier: inherit ? undefined : speedOf(),
    codexProjectId: isNew ? th.projectId : undefined,
    codexApproval: perm.approval,
    codexSandbox: perm.sandbox,
    ...(isNew && th.memoryDraft ? { codexMemory: { ...th.memoryDraft } } : {}),
    ...(codex.plan ? { codexMode: 'plan' } : {}),
  };
  const r = { handle: null, turn: live, pending: null, budget: 0, lastAt: 0, sentSelection: th.pendingSelection };
  runs.set(th, r);
  const params = (list) => ({
    ...base,
    attachments: list.map((a) => a.path).filter(Boolean),
    codexAttachmentMeta: list.map((a) => ({
      path: a.path, name: a.name, kind: a.kind, mime: a.mime, size: a.size,
      ...(a.kind === 'voice' ? { ms: a.ms, peaks: a.peaks } : {}),
      // 引用的对话：侧车里记下来源，重开线程时照样画成对话卡（服务端 agents/codex/chat-entry.mjs 校验）
      ...(a.kind === 'chat' ? { quoteId: a.quoteId, quoteAgent: a.quoteAgent } : {}),
    })),
  });
  return { th, r, params };
}

/**
 * 发一句话。返回 false = 没发出去（原因写在 th.error / 线程里）。
 * attachments：[{ path, name, kind, mime, size }]（已上传好的）
 */
export function send(text, { attachments = [] } = {}) {
  const msg = String(text || '');
  if (!msg.trim() && !attachments.length) return false;
  const o = openTurn(msg, attachments);
  if (!o) return false;
  o.r.handle = startChat(o.params(attachments), handlersFor(o.th, o.r), { scope: 'codex' });
  return true;
}

/**
 * 发一条语音（录音本身交给模型听，不转文字）。clip 来自录音器的 finish()：{ name, mime, ms, peaks, blob: Promise<Blob|null> }。
 * 气泡马上上屏（时长和波形当场就有），录音在后面取到、上传，传完这一轮才真正开跑；
 * 这工夫里点了停止，传完也不再发。返回 false = 没发出去。
 */
export function sendVoice(clip) {
  if (!clip) return false;
  const voice = { path: '', name: clip.name, kind: 'voice', mime: clip.mime || 'audio/wav', size: 0, ms: clip.ms || 0, peaks: clip.peaks || [], url: '' };
  const o = openTurn('', [voice]);
  if (!o) return false;
  const { th, r } = o;
  const att = r.turn.user.attachments[0];      // 代理过的那份：改它气泡才跟着动
  const alive = () => runs.get(th) === r && !r.pending;
  (async () => {
    try {
      const blob = await clip.blob;
      if (!blob) throw new Error(t('未录制到声音'));
      att.url = URL.createObjectURL(blob);       // 刚发完就能回放，不等上传
      att.size = blob.size;
      const d = await api.uploadBlob(clip.name, blob);
      if (!d?.path) throw new Error(t('上传失败'));
      att.path = d.path;
      if (!alive()) return;
      r.handle = startChat(o.params([att]), handlersFor(th, r), { scope: 'codex' });
    } catch (e) {
      if (alive()) onEvent(th, r, { type: 'error', message: errText(e, t('语音发送失败')), status: e?.status || '' });
    }
  })();
  return true;
}

export function isRunning(th) {
  return !!th && runs.has(th);
}

export async function stop(th = threadOf(codex.sessionId)) {
  const r = runs.get(th);
  if (!r) return;
  // 屏幕上停在已经放出来的字，后面没放的不要了
  if (r.turn.shown >= 0) r.turn.answer = r.turn.answer.slice(0, r.turn.shown);
  haptic('click');
  keepAsked(r.turn, th.ask);
  try { await codexApi.stop(th.id || undefined); } catch {}
  r.handle?.stop?.();
  if (runs.get(th) === r && !r.pending) onEvent(th, r, { type: 'interrupted' });
}

/** 插话：插进正在跑的这一轮。记录里靠右一个小气泡。 */
export async function steer(text, { attachments = [] } = {}) {
  const th = threadOf(codex.sessionId);
  const r = runs.get(th);
  const msg = String(text || '').trim();
  if (!r || (!msg && !attachments.length) || !th.id) return false;
  const id = 'st:' + Date.now() + ':' + Math.random().toString(36).slice(2, 7);
  applyEvent(r.turn, { type: 'steer', id, text: msg, attachments, pending: true });
  r.budget = 0;
  r.lastAt = 0;
  const row = r.turn.rows.find((x) => x.kind === 'steer' && !x.relay && x.id === id);
  try {
    await codexApi.op('steer', th.id, { text: msg, clientId: id, attachments: attachments.map(a => a.path) });
    if (row) row.pending = false;
    haptic('tick');
    return true;
  } catch (e) {
    if (row) {
      row.pending = false;
      row.failed = errText(e, t('插话失败'));
    }
    return false;
  }
}

/* ---------------- 稍后发送（排队） ---------------- */

const queueText = (q) => (Array.isArray(q?.input) ? q.input.filter((x) => x?.type === 'text').map((x) => x.text || '').join('\n') : String(q?.text || ''));

const queueReads = new WeakMap();
export async function loadQueue(th = threadOf(codex.sessionId)) {
  if (!th?.id) return;
  try {
    const read = {};
    queueReads.set(th, read);
    const r = await codexApi.queue(th.id);
    if (queueReads.get(th) !== read) return;
    th.queue = (r?.queue || []).map((q) => ({ id: q.id, text: queueText(q), delivery: q.delivery, attachments: userImages({ content: q.input }) }));
  } catch {}
}

export async function enqueue(text, { attachments = [], delivery = 'queue' } = {}) {
  const th = threadOf(codex.sessionId);
  const msg = String(text || '').trim();
  if ((!msg && !attachments.length) || !th.id) return false;
  try {
    th.error = '';
    const result = await codexApi.op('queue/add', th.id, {
      text: msg, attachments: attachments.map(a => a.path), delivery, expectedTurnId: lastTurn(th)?.lastId || undefined,
    });
    if (result?.warning) th.error = result.warning;
    await loadQueue(th);
    haptic('tick');
    return true;
  } catch (e) {
    th.error = errText(e, t('排队失败'));
    return false;
  }
}

export async function updateQueued(id, text, attachments = []) {
  const th = threadOf(codex.sessionId);
  if (!th.id) return;
  await codexApi.op('queue/update', th.id, { id, text, attachments: attachments.map(a => a.path) });
  await loadQueue(th);
}

export async function removeQueued(id, recall = false) {
  const th = threadOf(codex.sessionId);
  if (!th.id) return;
  try {
    const r = await codexApi.op('queue/delete', th.id, { id, recall });
    th.queue = th.queue.filter(q => q.id !== id);
    return r?.recalled;
  } finally { loadQueue(th); }
}

export async function deliverQueued(id, delivery) {
  const th = threadOf(codex.sessionId);
  if (!th.id) return;
  try {
    await codexApi.op('queue/deliver', th.id, { id, delivery, expectedTurnId: lastTurn(th)?.lastId || undefined });
  } finally { loadQueue(th); }
}

export async function reorderQueue(ids) {
  const th = threadOf(codex.sessionId);
  if (!th.id) return;
  const byId = new Map(th.queue.map((q) => [q.id, q]));
  th.queue = ids.map((id) => byId.get(id)).filter(Boolean);
  try { await codexApi.op('queue/reorder', th.id, { ids }); } finally { loadQueue(th); }
}

/* ---------------- 审批 / 提问 ---------------- */

/**
 * 作答：审批 { decision:'once'|'always'|'rule'|'deny' }，提问 { answers:[{ selected:[…], custom? }] }，或 { cancelled:true }。
 * 返回 '' = 成功；否则是要显示的错误。404 = 这张卡在服务端已经没了（别的设备答过 / 这一轮结束），直接收卡。
 */
export async function answerAsk(th, payload) {
  const ask = th?.ask;
  if (!ask?.qid) return '';
  try {
    await codexApi.answer(ask.qid, payload);
    if (th.ask?.qid === ask.qid) th.ask = null;
    return '';
  } catch (e) {
    if (e?.status === 404) { if (th.ask?.qid === ask.qid) th.ask = null; return ''; }
    return errText(e, t('发送失败，请重试'));
  }
}

/* ---------------- 重连 / 别处发起的轮 ---------------- */

// relaySource：总线 codex.run 在会话协作转来的消息开的轮上带的结构化来源。这种轮没有用户气泡，开头是「来自 …」那一行
//（liveHead；认出转发前缀、没有来源时写「来自其他会话的消息」），历史载入后换成完整的
async function attach(sessionId, userText = '', startedAt = 0, relaySource = null) {
  if (!sessionId) return;
  const th = threadOf(sessionId);
  if (runs.has(th)) return;
  let turn = lastTurn(th);
  // 历史里读到的「还在跑」那一轮（Codex 报 inProgress）：就地接上，别在后面再挂一轮——attach 事件会把它从头重放
  const reused = !!turn && !turn.live && turn.status === 'exec';
  if (reused) Object.assign(turn, { live: true, shown: 0, status: 'think', endedAt: null });
  if (!turn?.live) {
    const head = liveHead(userText, relaySource);
    const fresh = newTurn({ text: head.text, live: true });
    if (head.relay) fresh.relay = head.relay;
    th.turns.push(fresh);
    turn = th.turns[th.turns.length - 1];
    if (startedAt) turn.startedAt = startedAt;
  }
  th.running = true;
  const r = { handle: null, turn, pending: null, budget: 0, lastAt: 0 };
  runs.set(th, r);
  try {
    r.handle = await resumeActive(handlersFor(th, r), { scope: 'codex', session: sessionId });
    if (!r.handle && runs.get(th) === r) {
      // 已经跑完了：收掉占位的那一轮，重读历史
      runs.delete(th);
      th.running = false;
      th.turns = th.turns.filter((x) => x !== turn);
      th.loaded = false;
      // 接的是历史里那一轮：拿掉之后重读，别让正开着的线程少一轮
      if (reused) {
        const l = { ...codex.liveRuns }; delete l[sessionId]; codex.liveRuns = l;
        loadThread(sessionId, { follow: false });
      }
    }
  } catch {
    if (runs.get(th) === r) {
      runs.delete(th);
      th.running = false;
      if (reused) Object.assign(turn, { live: false, shown: -1, status: 'exec' });
    }
  }
}

/**
 * 读完历史后：这条线程此刻在跑（总线报过、或历史里最后一轮还是 inProgress）就接上看它跑。
 * 页面开着时协作新开的线程，总线只记了 liveRuns（那时还没有这份线程，watchBus 不接）——
 * 不补这一下，点进去看到的就是打开那一刻的快照，侧栏转着、正文不动。
 */
export function attachIfLive(sessionId) {
  const th = codex.threads[sessionId];
  if (!th || runs.has(th)) return;
  const live = codex.liveRuns[sessionId];
  if (!live && lastTurn(th)?.status !== 'exec') return;
  attach(sessionId, live?.userText || '', live?.startedAt || 0);
}

/** 进页时接上所有在跑的轮（别的设备发起的、Codex 自己续跑的也算）。 */
export async function resumeAll() {
  let a = null;
  try { a = await codexApi.active(); } catch { return; }
  const list = Array.isArray(a?.runs) ? a.runs : a?.active && a.sessionId ? [{ sessionId: a.sessionId, userText: a.userText, startedAt: a.startedAt }] : [];
  for (const run of list) {
    codex.liveRuns = { ...codex.liveRuns, [run.sessionId]: { startedAt: run.startedAt || 0, userText: run.userText || '' } };
    attach(run.sessionId, run.userText || '', run.startedAt || 0);
  }
}

let offBus = null;
export function watchBus() {
  offBus?.();
  offBus = busOn((ev) => {
    if (ev?.type === 'codex.pool' && ev.pool) {
      codex.pool = ev.pool;
      // 额度卡还停在「读不到」，推来的快照里这个号已经有额度了（号刚起来）：补读一次
      const id = codex.usageAccount;
      if (id && codex.usage && !codex.usage.available && ev.pool.accounts?.some((a) => a.id === id && a.limits?.available)) loadUsage(id);
      return;
    }
    // 成员换了用谁的账号、加了或移除了自己的，或服主改了提供哪些：下一条消息用的号跟着变
    if (ev?.type === 'own.accounts') { if (ev.agent === 'codex') { loadPool(); loadModels(); } return; }
    // 某个号的模型目录到了 / 变了（号刚起来）：重拉选择器
    if (ev?.type === 'codex.models') { loadModels(); return; }
    if (ev?.type === 'codex.queue') {
      const th = codex.threads[ev.sessionId];
      if (!th) return;
      if (ev.steerId) for (const turn of th.turns.slice(-2)) applyEvent(turn, { type: 'steer-returned', id: ev.steerId });
      if (ev.error) th.error = tr(ev.error) + (ev.text ? `\n${ev.text}` : '');
      loadQueue(th);
      return;
    }
    if (ev?.type === 'codex.desktop') {
      refreshSessions();
      for (const id of ev.ids || []) {
        const th = codex.threads[id];
        if (!th || th.turns.some(x => x.live)) continue;
        if (codex.sessionId === id) loadThread(id);
        else th.loaded = false;
      }
      return;
    }
    // 别的会话不发消息改了这个线程的设置（会话工具 configure_session、bridge 操作 chat.configure）：
    // 并进线程记着的 last；正开着它的这台设备当场把选择器换过去——否则下一条消息带着旧选择发出去，又把改的盖回去。
    // 换了号（accountId，迁到号池里的别的号或模型中心）：线程挂到那个号上，额度卡跟着换。权限档是每台设备自己的选择，不跟
    if (ev?.type === 'codex.config' && ev.sessionId) {
      const th = codex.threads[ev.sessionId];
      if (th) {
        const changed = 'model' in ev || 'effort' in ev || 'serviceTier' in ev;
        const last = { ...(th.last || {}) };
        // model: null = 回到默认模型（号池里标了默认的那个，同 settleSelection 的兜底）
        if ('model' in ev) last.model = ev.model || modelGroups().flatMap((g) => g.items).find((x) => x.isDefault && !x.hub)?.id || last.model;
        if ('effort' in ev) last.effort = ev.effort || findModel(last.model)?.defEffort || undefined;   // null = 这个模型的默认档
        if ('serviceTier' in ev) last.serviceTier = ev.serviceTier || undefined;
        if (changed) {
          th.last = last;
          th.pendingSelection = null;
          const run = runs.get(th);
          if (run && last.model) run.selectionReceived = true;
          restoreSelection(th);
        }
        if (ev.accountId) { th.accountId = ev.accountId; loadPool(); }
        if (codex.sessionId === ev.sessionId && ev.accountId) loadUsage(ev.accountId);
      }
      return;
    }
    if (ev?.type !== 'codex.run' || !ev.sessionId) return;
    if (ev.live) {
      codex.liveRuns = { ...codex.liveRuns, [ev.sessionId]: { startedAt: ev.startedAt || 0, userText: ev.userText || '' } };
      // 正在看的线程或已经打开过的线程：接上看它跑
      const th = codex.threads[ev.sessionId];
      const run = th && runs.get(th);
      if (run && ev.source === 'codex' && ev.startedAt > (run.turn.startedAt || 0)) run.nextRun = ev;
      if ((th || codex.view === 'inbox') && !run) attach(ev.sessionId, ev.userText || '', ev.startedAt || 0, ev.relaySource || null);
    } else {
      const l = { ...codex.liveRuns };
      delete l[ev.sessionId];
      codex.liveRuns = l;
      if (ev.error) {
        const th = codex.threads[ev.sessionId];
        if (th) th.error = ev.error;
      }
      refreshSessions();
    }
  });
  return offBus;
}

export function stopAll() {
  for (const [, r] of runs) r.handle?.stop?.();
  runs.clear();
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
}
