// 发消息、在跑的轮、按帧放字、停止、插话、稍后发送、审批作答、重连。
//
// 一条线程同时只有一轮在跑；不同线程可以同时跑（后端每个会话一个 gen）。每轮的 SSE 事件归进它自己线程的那一份，
// 和你正在看哪条线程无关。新线程在 session 事件给出真 id 之前挂在 NEW 那份上。
//
// 呈现：网络 SSE 和屏幕上出字是解耦的——宿主按积压量匀速放字（72–320 字/秒，收尾时 0.55 秒内放完），
// 终态等显示缓冲排空再收口，所以小球和光标会领着最后几个字走完再收起。

import { clearAsks, dropAsk, pushAsk } from './asks.js';
import { startChat, resumeActive } from '../../sse.js';
import { noteFsChange } from '../../fsSync.svelte.js';
import { noteCodexAgentBrowser } from '../../dock.svelte.js';
import { busOn } from '../../bus.js';
import { t, tr } from '../../i18n.js';
import { codexApi } from '../api.js';
import { api } from '../../api.js';
import { newTurn, applyEvent, keepAsked, userImages, liveHead, replayed, sameAsLastMid } from '../turns.js';
import { haptic, processHaptic, resetProcessHaptic, chime } from '../feedback.js';
import { reduced } from '../motion.js';
import { ui } from '../../state.svelte.js';
import { codex, NEW, threadOf, blankThread, lastTurn } from './state.svelte.js';
import { draftContext } from '../context.svelte.js';
import { PERMS, permOf, loadPool, loadUsage, loadModels, speedOf, powerOf, restoreSelection, modelGroups, findModel } from './catalog.svelte.js';
import { refreshSessions, ctxOf, errText, loadThread } from './sessions.svelte.js';
import { prewarmUsed } from './warm.js';
import { noteRunEvent, requestSync, resync, syncRuns } from './sync.js';
import { pickAccount } from '../thread/words.js';
import { codexPresets } from '../promptPresets.svelte.js';

/** 正在跑的：线程对象 -> { handle, turn, pending, budget, lastAt } */
const runs = new Map();
let frame = 0;

// viewing：这条线程是 Codex 页当前打开的那条（侧栏不记未读、额度跟着刷）。
// watching：你此刻真看着它——Codex 页在前台（不是切到了别的分页、没被设置盖住）且开着的就是这条。
// 吐字震动、过程轻震、完成震动只认 watching：Codex 在后台接着跑时，别的分页里不该跟着震；提示音反过来，看不见时才响。
const viewing = (th) => codex.view === 'threads' && (codex.sessionId || '') === (th.id || '') && typeof document !== 'undefined' && !document.hidden;
const watching = (th) => viewing(th) && ui.screen === 'chatgpt' && !ui.settingsOpen;

const hidden = () => typeof document !== 'undefined' && document.hidden;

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
    if (turn.shown < turn.answer.length) { more = true; if (r.pending) armFinish(th, r); continue; }
    r.lastAt = 0;
    r.budget = 0;
    if (r.pending) settle(th, r);
  }
  if (more) schedule();
}

function schedule() {
  if (!frame && typeof requestAnimationFrame !== 'undefined') frame = requestAnimationFrame(tick);
}

// 收口不能只靠画面帧：页面在后台、窗口最小化时帧不来，这一轮就一直占着这条线程，别的设备接着开的轮会被当成
//「已经在跟」而错过。看不见就当场收；看得见的，隔这么久没有一帧就直接收（帧还在来时 tick 会往后续，尾字照常放完）
const NO_FRAME_MS = 1500;
function finish(th, r) {
  if (hidden()) return finishNow(th, r);
  armFinish(th, r);
  schedule();
}
function armFinish(th, r) {
  clearTimeout(r.tail);
  r.tail = setTimeout(() => finishNow(th, r), NO_FRAME_MS);
}
function finishNow(th, r) {
  if (runs.get(th) !== r || !r.pending) return;
  r.turn.shown = r.turn.answer.length;
  settle(th, r);
}

/* ---------------- 事件 ---------------- */

function moveNewThread(th, sid) {
  if (th.id || !sid) return;
  th.id = sid;
  th.ctx ||= draftContext();   // 第一次用量报回来之前，接着显示发送前的预计占用
  codex.threads[sid] = th;
  if (codex.threads[NEW] === th) codex.threads[NEW] = blankThread('');
  if (!codex.sessionId && codex._pendingNew === th) {
    codexPresets.adoptPresetDraft(sid);   // 选的提示词预设转记成这条线程的，菜单不闪回默认
    codexPresets.resetPresetDraft();
    codex.sessionId = sid;
  }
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
    finish(th, r);
    return;
  }
  if (ev?.type === 'queued-user') {
    r.turn.user = { text: ev.text || '', attachments: ev.attachments || [] };
    loadQueue(th);
    return;
  }
  if (r.turn.joining && ev?.type !== 'session') r.turn.joining = false;
  const hadAnswer = !!r.turn.answer;
  const out = applyEvent(r.turn, ev);
  if (ev?.type === 'turn' || ev?.type === 'steer') {
    const old = th.turns.filter((x) => replayed(r.turn, x));
    // 接回来的轮只有文字：附件从拿掉的那一份带过来
    const same = old.find((x) => x.id === r.turn.id && x.user?.attachments?.length);
    if (same && !r.turn.user?.attachments?.length) r.turn.user = same.user;
    if (old.length) th.turns = th.turns.filter((x) => !old.includes(x));
  }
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
    pushAsk(th, { ...out.ask, kind: out.ask.type === 'perm_request' ? 'perm' : 'question' });
    if (watching(th)) haptic('tick');
  }
  if (out.askClosed) {
    dropAsk(th, out.askClosed.qid);
    if (th.ask && r.turn.live) r.turn.status = 'ask';   // 后面还有等着的
  }
  if (out.rateLimits?.limits && (!codex.usageAccount || codex.usageAccount === out.rateLimits.accountId)) {
    codex.usage = { ...out.rateLimits.limits, accountId: out.rateLimits.accountId };
    codex.usageAccount = out.rateLimits.accountId || codex.usageAccount;
  }
  if (out.ctx) th.ctx = ctxOf(out.ctx);
  if (out.queue && th.id) loadQueue(th);
  if (out.fs) noteFsChange(out.fs);
  if (out.accountSwitch) { th.accountId = out.accountSwitch.to || th.accountId; loadPool(); }
  if (ev.type === 'text') {
    if (hidden()) r.turn.shown = r.turn.answer.length;   // 看不见时不攒着：回到前台再从头放，要落后好一阵
    else schedule();
  }
}

const TERMINAL = new Set(['done', 'interrupted', 'error']);

function settle(th, r) {
  const ev = r.pending;
  r.pending = null;
  clearTimeout(r.tail);
  applyEvent(r.turn, ev);
  // lost：连接断了，这一轮真正的结局不知道，之后对账时以服务端为准（sync.js）
  Object.assign(r.turn, ev.lost ? { lost: true } : { settled: true });
  runs.delete(th);
  th.running = false;
  if (th.queue?.length) loadQueue(th);
  if (ev.type !== 'done') clearAsks(th);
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
  // 收口之前别的设备可能已经开了下一轮，那一下总线事件没有接
  requestSync();
}

function handlersFor(th, r) {
  return {
    onEvent: (ev) => onEvent(th, r, ev),
    onError: (e) => onEvent(th, r, { type: 'error', message: errText(e, t('连接失败，请重试')), status: e?.status || '', limit: e?.limit || null, ...(e?.code === 'RECONNECT_TIMEOUT' ? { lost: true } : {}) }),
    onReconnecting: () => {},
    onClose: () => {
      // 连接断了又没收到终态（服务端重启这类）：按停止收口，别让小球一直转
      if (runs.get(th) === r && !r.pending) onEvent(th, r, { type: 'interrupted', lost: true });
    },
  };
}

/* ---------------- 发送 ---------------- */

/**
 * 会话钉在 ChatGPT 账号或模型中心的一边，只发消息换不了边：服务端照会话所在的那边跑，选了另一边的模型也不作数。
 * 所以在这条线程上亲手选了另一边的模型时，先把会话迁过去再发。返回要迁到的号（'hub' = 模型中心），不用迁是 ''。
 */
function crossing(th, sel) {
  const m = th.id && sel?.picked && sel.picked === sel.model ? findModel(sel.model) : null;
  if (!m || m.hub === (th.accountId === 'hub')) return '';
  return m.hub ? 'hub' : pickAccount(codex.pool, 'hub')?.id || '';
}
async function cross(th, r, to) {
  const from = th.accountId || '';
  await codexApi.op('migrate', th.id, { toAccount: to, follow: true });
  th.accountId = to;
  if (runs.get(th) === r) applyEvent(r.turn, { type: 'account-switch', from, to, reason: 'picked' });
}

/**
 * 服务端说所选的模型不在会话所在的那一边（code 'model-side'）：这台设备记着的账号可能是旧的（别的设备迁过），账号池也可能
 * 没读到，crossing 就判成不用迁。按服务端给的账号更正，是亲手选的模型就迁过去重发一次；还是迁不了就把原因报出来。
 */
function sided(th, r, go) {
  const h = handlersFor(th, r), alive = () => runs.get(th) === r && !r.pending;
  let held = false;   // 被拒的那条连接报完错马上会 onClose：这一轮还没完，不能让它按「已停止」收掉
  return { ...h, onClose: () => { if (!held) h.onClose(); }, onError: (e) => {
    if (e?.code !== 'model-side' || !e.accountId || r.sided || !alive()) return h.onError(e);
    r.sided = held = true;
    (async () => {
      th.accountId = e.accountId;
      await loadPool();
      const to = crossing(th, r.sentSelection);
      if (!alive()) return;
      if (!to) return h.onError(e);
      try { await cross(th, r, to); } catch (x) { if (alive()) h.onError(x); return; }
      if (alive()) go();
    })();
  } };
}

/**
 * 在正在看的线程上开一轮：你的话先上屏、占住这条线程，请求参数按此刻的选择定好（模型、强度、权限档在开跑那一刻就定，
 * 之后再改选择器不影响这一轮）。返回 { th, r, params(attachments), ready() }；开不了（已经在跑）返回 null。
 * ready()：发请求之前要等的（提示词预设认下、会话迁到所选模型那一边），没有要等的返回 null。
 * continues：接着跑没跑成的那一轮（它的编号），没有你的话。
 */
function openTurn(msg, attachments, continues = '') {
  const isNew = !codex.sessionId;
  const th = threadOf(codex.sessionId);
  if (runs.has(th)) return null;
  th.error = '';
  if (isNew) { th.projectId = codex.projectId || 'projectless'; codex._pendingNew = th; prewarmUsed(); }
  const turn = newTurn({ text: msg, attachments, live: true });
  th.turns.push(turn);
  const live = th.turns[th.turns.length - 1];     // 推进数组后拿回代理过的那份，之后改它界面才跟着动
  th.running = true;
  clearAsks(th);
  resetProcessHaptic();
  haptic('click');
  const perm = PERMS[permOf()] || PERMS.auto;
  const power = powerOf();
  // 旧线程的设置还没读到时，沿用服务端的选择，避免发送上一条线程的档位。
  const inherit = !isNew && !th.pendingSelection &&
    (th.last?.model ? th.last.model !== codex.model : !th.loaded);
  const base = {
    agent: 'codex',
    // 接着跑：原话已经在 Codex 的历史里，不重发；这句只给还不认识 codexContinue 的服务端当消息用
    message: continues ? t('请从中断的地方继续。') : msg,
    codexContinue: continues || undefined,
    sessionId: codex.sessionId || undefined,
    codexModel: inherit ? undefined : codex.model || undefined,
    codexEffort: inherit ? undefined : power.effort || undefined,
    codexUltra: inherit ? undefined : power.checked,
    // 生效的速度档（'standard' / 'fast' / 'ultrafast'）：服务端按号池（fast → priority）/ 模型中心（型号名后缀）各自落地
    codexServiceTier: inherit ? undefined : speedOf(),
    codexProjectId: isNew ? th.projectId : undefined,
    codexPromptPreset: (isNew && codexPresets.draftPreset()) || undefined,
    codexApproval: perm.approval,
    codexSandbox: perm.sandbox,
    ...(isNew && th.memoryDraft ? { codexMemory: { ...th.memoryDraft } } : {}),
    ...(codex.plan ? { codexMode: 'plan' } : {}),
  };
  const r = { handle: null, turn: live, pending: null, budget: 0, lastAt: 0, sentSelection: th.pendingSelection };
  runs.set(th, r);
  const settled = codexPresets.presetSettled(codex.sessionId), to = crossing(th, r.sentSelection);
  const ready = () => (settled || to ? (async () => { await settled; if (to && runs.get(th) === r && !r.pending) await cross(th, r, to); })() : null);
  codexPresets.notePresetSent(codex.sessionId);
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
  return { th, r, params, ready };
}

/**
 * 发一句话。返回 false = 没发出去（原因写在 th.error / 线程里）。
 * attachments：[{ path, name, kind, mime, size }]（已上传好的）
 */
export function send(text, { attachments = [] } = {}) {
  const msg = String(text || '');
  if (!msg.trim() && !attachments.length) return false;
  return begin(openTurn(msg, attachments), attachments);
}

/** 没跑成的那一轮（正开着的线程的最后一轮）接着跑，不重发你的话。它还没真正开跑过的（没有编号）返回 false，由调用方照原话再发。 */
export function continueTurn(turn) {
  const id = turn?.root || turn?.id;
  return !!id && !!codex.sessionId && begin(openTurn('', [], id), []);
}

function begin(o, attachments) {
  if (!o) return false;
  const { th, r } = o, go = () => { r.handle = startChat(o.params(attachments), sided(th, r, go), { scope: 'codex' }); };
  const alive = () => runs.get(th) === r && !r.pending;
  // 等的时候按了停就不发
  const wait = o.ready();
  if (wait) wait.then(() => { if (alive()) go(); }, (e) => { if (alive()) onEvent(th, r, { type: 'error', message: errText(e, t('切换失败，请重试')), status: e?.status || '' }); });
  else go();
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
      await o.ready();
      if (!alive()) return;
      const go = () => { r.handle = startChat(o.params([att]), sided(th, r, go), { scope: 'codex' }); };
      go();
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
  let lost = false;   // 停止没送到：那边可能还在跑，之后对账时接回来
  try { await codexApi.stop(th.id || undefined); } catch { lost = true; }
  r.handle?.stop?.();
  if (runs.get(th) === r && !r.pending) onEvent(th, r, { type: 'interrupted', lost });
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
    dropAsk(th, ask.qid);
    return '';
  } catch (e) {
    if (e?.status === 404) { dropAsk(th, ask.qid); return ''; }
    return errText(e, t('发送失败，请重试'));
  }
}

/* ---------------- 重连 / 别处发起的轮 ---------------- */

// relaySource：总线 codex.run 在会话协作转来的消息开的轮上带的结构化来源。这种轮没有用户气泡，开头是「来自 …」那一行
//（liveHead；认出转发前缀、没有来源时写「来自其他会话的消息」），历史载入后换成完整的
export async function attach(sessionId, userText = '', startedAt = 0, relaySource = null) {
  if (!sessionId) return;
  const th = threadOf(sessionId);
  if (runs.has(th)) return;
  let turn = lastTurn(th);
  // 历史里读到的「还在跑」那一轮（Codex 报 inProgress）：就地接上，别在后面再挂一轮——attach 事件会把它从头重放
  // 发出去、还没拿到编号连接就断了的也是：按编号认不出，另挂一轮的话你的话会出现两遍
  const reused = !!turn && !turn.live && (turn.status === 'exec'
    || (turn.lost && !turn.id && !!turn.user?.text && turn.user.text.slice(0, 200) === liveHead(userText, relaySource).text.slice(0, 200)));
  const before = reused ? { live: false, shown: -1, status: turn.status, endedAt: turn.endedAt, error: turn.error, lost: turn.lost, joining: false } : null;
  // joining：还没重放到它在做什么，前沿先不写字
  if (reused) Object.assign(turn, { live: true, shown: 0, status: 'think', endedAt: null, error: null, lost: false, joining: !turn.rows.length });
  if (!turn?.live) {
    const head = liveHead(userText, relaySource);
    const fresh = newTurn({ text: head.text, live: true });
    if (head.relay) fresh.relay = head.relay;
    fresh.joining = true;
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
      const l = { ...codex.liveRuns }; delete l[sessionId]; codex.liveRuns = l;
      // 正开着的、接的是历史里那一轮的：当场重读，别少一轮，也别停在更早的一轮上
      if (reused || codex.sessionId === sessionId) loadThread(sessionId, { follow: false });
      requestSync();   // 也可能只是那一下没问到，其实还在跑
    }
  } catch {
    if (runs.get(th) === r) {
      runs.delete(th);
      th.running = false;
      if (reused) Object.assign(turn, before);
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
export const resumeAll = () => syncRuns({ all: true });

let offBus = null;
const onVisible = () => { if (!document.hidden) requestSync(0); };
export function watchBus() {
  offBus?.();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  offBus = busOn((ev) => {
    // 每次连上总线都有这一条：断着的那段时间开跑、跑完的轮不会补推
    if (ev?.type === 'hello') { resync(); return; }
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
    noteRunEvent();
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
